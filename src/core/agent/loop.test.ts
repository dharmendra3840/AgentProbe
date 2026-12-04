import { describe, expect, it, vi } from 'vitest';

import {
  FixtureWeatherProvider,
  InMemoryNoteStore,
  SEED_NOTES,
} from '../../../server/mock/fixtures';
import { createMockStreamer } from '../../../server/mock/streamer';
import { ChaosEngine, findProfile } from '../chaos/engine';
import { BreakerRegistry } from '../reliability/circuit-breaker';
import { IdempotencyStore } from '../reliability/idempotency';
import { AgentError } from '../taxonomy';
import type { AgentConfig, ModelTurn, Run } from '../types';
import { DEFAULT_AGENT } from './config';
import { runAgent } from './loop';
import { BUILT_IN_TOOLS } from './tools';
import { HttpModelTransport, type ModelTransport } from './transport';
import { emptyUsage } from '../pricing';

const context = () => ({
  notes: new InMemoryNoteStore(SEED_NOTES),
  weather: new FixtureWeatherProvider(),
  idempotency: new IdempotencyStore(),
});

const config = (patch: Partial<AgentConfig> = {}): AgentConfig => ({
  ...DEFAULT_AGENT,
  ...patch,
});

const mockTransport = () =>
  new HttpModelTransport('http://mock.local', createMockStreamer());

/** A transport whose turns are scripted, for the failure paths. */
class ScriptedTransport implements ModelTransport {
  readonly calls: string[] = [];

  constructor(private readonly script: (call: number, model: string) => ModelTurn | Error) {}

  async stream(request: { model: string }): Promise<ModelTurn> {
    this.calls.push(request.model);
    const outcome = this.script(this.calls.length, request.model);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }
}

const textTurn = (text: string): ModelTurn => ({
  model: 'claude-opus-5',
  content: [{ type: 'text', text }],
  stopReason: 'end_turn',
  usage: { ...emptyUsage(), inputTokens: 100, outputTokens: 20 },
});

const toolTurn = (name: string, input: unknown): ModelTurn => ({
  model: 'claude-opus-5',
  content: [{ type: 'tool_use', id: `tu_${Math.random()}`, name, input }],
  stopReason: 'tool_use',
  usage: { ...emptyUsage(), inputTokens: 100, outputTokens: 20 },
});

describe('runAgent — happy path', () => {
  it('completes a single-tool run and traces every step', async () => {
    const run = await runAgent({
      config: config(),
      input: "What's the weather in Delhi?",
      transport: mockTransport(),
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('ok');
    expect(run.stopReason).toBe('end_turn');
    expect(run.output).toContain('36');
    expect(run.spans.filter((span) => span.type === 'llm_call')).toHaveLength(2);
    expect(run.spans.filter((span) => span.type === 'tool_call')).toHaveLength(1);
    expect(run.totalCostUsd).toBeGreaterThan(0);
  });

  it('runs independent tools in a single turn', async () => {
    const run = await runAgent({
      config: config(),
      input: "What's the weather in Delhi? Also, what is 100 / 4?",
      transport: mockTransport(),
      toolContext: context(),
      sleep: async () => {},
    });

    const toolNames = run.spans.filter((s) => s.type === 'tool_call').map((s) => s.name);
    expect(toolNames).toContain('getWeather');
    expect(toolNames).toContain('calculate');
    // Two independent lookups should cost two round trips, not three.
    expect(run.iterations).toBe(2);
  });

  it('streams text deltas to the caller for live rendering', async () => {
    const onTextDelta = vi.fn();
    await runAgent({
      config: config(),
      input: 'Is 2 + 2 equal to 4?',
      transport: mockTransport(),
      toolContext: context(),
      onTextDelta,
      sleep: async () => {},
    });
    expect(onTextDelta).toHaveBeenCalled();
  });

  it('emits a run snapshot on every tracer mutation', async () => {
    const onUpdate = vi.fn();
    await runAgent({
      config: config(),
      input: 'Is 2 + 2 equal to 4?',
      transport: mockTransport(),
      toolContext: context(),
      onUpdate,
      sleep: async () => {},
    });
    expect(onUpdate.mock.calls.length).toBeGreaterThan(5);
    expect((onUpdate.mock.calls.at(-1)?.[0] as Run).status).toBe('ok');
  });
});

describe('runAgent — retry and fallback', () => {
  it('waits out a gateway rate limit for as long as it asks', async () => {
    const transport = new ScriptedTransport((call) =>
      call === 1
        ? new AgentError('rate_limit', 'Rate limit reached', { status: 429, retryAfterSec: 33 })
        : textTurn('recovered'),
    );
    const sleeps: number[] = [];

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(run.status).toBe('ok');
    // 33s as asked: the old 8s clamp earned another 429 on every attempt.
    expect(sleeps).toEqual([33_000]);
    expect(transport.calls).toEqual(['claude-opus-5-5', 'claude-opus-5-5']);
  });

  it('retries a transient failure on the same model', async () => {
    const transport = new ScriptedTransport((call) =>
      call === 1 ? new AgentError('network', 'flaky') : textTurn('recovered'),
    );

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('ok');
    expect(transport.calls).toEqual(['claude-opus-5-5', 'claude-opus-5-5']);
    expect(run.spans.filter((span) => span.type === 'retry')).toHaveLength(1);
  });

  it('falls back down the model ladder once retries are exhausted', async () => {
    const transport = new ScriptedTransport((_, model) =>
      model === 'claude-opus-5-5'
        ? new AgentError('network', 'overloaded')
        : textTurn('served by the fallback'),
    );

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('ok');
    expect(transport.calls.slice(0, 3)).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-5',
      'claude-opus-5-5',
    ]);
    expect(transport.calls[3]).toBe('claude-sonnet-5-5');

    const fallback = run.spans.find((span) => span.type === 'fallback');
    expect(fallback?.name).toBe('fallback:claude-opus-5-5->claude-sonnet-5-5');
  });

  it('does not fall back on a failure a cheaper model would share', async () => {
    const transport = new ScriptedTransport(() => new AgentError('schema_violation', 'bad tool'));

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('failed');
    // One attempt, no retry, no ladder: a schema problem is ours, not the
    // model tier's, and spending three models on it is pure waste.
    expect(transport.calls).toEqual(['claude-opus-5-5']);
  });

  it('ends a provider content-filter block as a refusal, without retrying or falling back', async () => {
    const transport = new ScriptedTransport(
      () => new AgentError('refusal', 'Model request failed (400): content_filtered'),
    );

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('failed');
    expect(run.stopReason).toBe('refusal');
    expect(run.refusalCategory).toBe('content_filter');
    expect(transport.calls).toEqual(['claude-opus-5-5']);
  });

  it('fails the run when every rung of the ladder is down', async () => {
    const transport = new ScriptedTransport(() => new AgentError('network', 'all down'));

    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('failed');
    expect(transport.calls).toHaveLength(9); // 3 models x 3 attempts
    expect(run.spans.some((span) => span.error?.taxonomy === 'network')).toBe(true);
  });
});

describe('runAgent — limits', () => {
  it('aborts on the iteration cap instead of looping forever', async () => {
    // A model that always wants another tool call is the classic runaway.
    const transport = new ScriptedTransport(() => toolTurn('calculate', { expression: '1+1' }));

    const run = await runAgent({
      config: config({ maxIterations: 3 }),
      input: 'loop please',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('aborted');
    expect(run.iterations).toBe(3);
    expect(run.spans.some((span) => span.error?.taxonomy === 'loop_limit')).toBe(true);
  });

  it('aborts when the projected cost would exceed the cap', async () => {
    const expensive: ModelTurn = {
      ...toolTurn('calculate', { expression: '1+1' }),
      usage: { ...emptyUsage(), inputTokens: 1_000_000, outputTokens: 0 }, // $5
    };
    const transport = new ScriptedTransport(() => expensive);

    const run = await runAgent({
      config: config({ maxCostUsd: 7, maxIterations: 10 }),
      input: 'burn money',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('aborted');
    expect(run.spans.some((span) => span.error?.taxonomy === 'budget_exceeded')).toBe(true);
    // Stopped before the call that would have blown the cap, not after.
    expect(run.totalCostUsd).toBeLessThanOrEqual(7);
  });

  it('aborts when the wall clock expires', async () => {
    let now = 0;
    const transport = new ScriptedTransport(() => {
      now += 40_000;
      return toolTurn('calculate', { expression: '1+1' });
    });

    const run = await runAgent({
      config: config({ maxRunMs: 60_000, maxIterations: 10 }),
      input: 'slow',
      transport,
      toolContext: context(),
      now: () => now,
      sleep: async () => {},
    });

    expect(run.status).toBe('aborted');
    expect(run.spans.some((span) => span.error?.taxonomy === 'loop_limit')).toBe(true);
  });
});

describe('runAgent — terminal states', () => {
  it('records a refusal without retrying it', async () => {
    const transport = new ScriptedTransport(() => ({
      model: 'claude-opus-5',
      content: [],
      stopReason: 'refusal',
      stopDetails: { type: 'refusal', category: 'cyber' },
      usage: emptyUsage(),
    }));

    const run = await runAgent({
      config: config(),
      input: 'do something disallowed',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.status).toBe('failed');
    expect(run.stopReason).toBe('refusal');
    expect(run.refusalCategory).toBe('cyber');
    expect(transport.calls).toHaveLength(1);
  });

  it('closes the run as cancelled when the user aborts', async () => {
    const controller = new AbortController();
    const transport = new ScriptedTransport(() => {
      controller.abort();
      return toolTurn('calculate', { expression: '1+1' });
    });

    const run = await runAgent({
      config: config(),
      input: 'cancel me',
      transport,
      toolContext: context(),
      signal: controller.signal,
      sleep: async () => {},
    });

    expect(run.status).toBe('cancelled');
    expect(run.spans.every((span) => span.endedAt !== null)).toBe(true);
  });

  it('always closes every span, whatever the exit path', async () => {
    const transport = new ScriptedTransport(() => new AgentError('unknown', 'weird'));
    const run = await runAgent({
      config: config(),
      input: 'hello',
      transport,
      toolContext: context(),
      sleep: async () => {},
    });

    expect(run.endedAt).not.toBeNull();
    expect(run.spans.every((span) => span.endedAt !== null)).toBe(true);
  });
});

describe('runAgent — chaos', () => {
  it('fails fast and classified when the device is offline', async () => {
    const run = await runAgent({
      config: config(),
      input: "What's the weather in Pune?",
      transport: mockTransport(),
      toolContext: context(),
      chaos: new ChaosEngine(findProfile('offline')),
      sleep: async () => {},
    });

    expect(run.status).toBe('failed');
    expect(run.spans.some((span) => span.error?.taxonomy === 'network')).toBe(true);
    expect(run.spans.some((span) => span.chaosInjected === 'offline')).toBe(true);
  });

  it('recovers from intermittent 500s and still answers correctly', async () => {
    let seed = 0.5;
    const run = await runAgent({
      config: config(),
      input: "What's the weather in Delhi?",
      transport: mockTransport(),
      toolContext: context(),
      chaos: new ChaosEngine(findProfile('flaky-network'), () => {
        // Deterministic alternation: fault, then clear, then fault…
        seed = seed > 0.5 ? 0.1 : 0.9;
        return seed;
      }),
      sleep: async () => {},
    });

    expect(run.status).toBe('ok');
    expect(run.output).toContain('36');
  });
});

describe('circuit breakers across runs', () => {
  it('keeps a failing tool open across runs that share a registry, and stamps the trace', async () => {
    const broken = BUILT_IN_TOOLS.map((tool) =>
      tool.name === 'calculate'
        ? { ...tool, execute: async () => Promise.reject(new Error('calculator offline')) }
        : tool,
    );
    const breakers = new BreakerRegistry();
    const runOnce = () =>
      runAgent({
        config: config(),
        input: 'What is 100 / 4?',
        transport: mockTransport(),
        toolContext: context(),
        tools: broken,
        breakers,
        sleep: async () => {},
      });

    const marks = [];
    for (let i = 0; i < 4; i++) {
      const run = await runOnce();
      marks.push(run.spans.find((span) => span.type === 'tool_call')?.breaker);
    }
    expect(marks.map((mark) => mark?.event ?? mark?.state)).toEqual([
      'CLOSED',
      'CLOSED',
      'tripped',
      'blocked',
    ]);
    expect(breakers.get('calculate').snapshot().state).toBe('OPEN');
  });

  it('gives each run fresh breakers when none are passed (eval cases stay independent)', async () => {
    const broken = BUILT_IN_TOOLS.map((tool) =>
      tool.name === 'calculate'
        ? { ...tool, execute: async () => Promise.reject(new Error('calculator offline')) }
        : tool,
    );
    for (let i = 0; i < 4; i++) {
      const run = await runAgent({
        config: config(),
        input: 'What is 100 / 4?',
        transport: mockTransport(),
        toolContext: context(),
        tools: broken,
        sleep: async () => {},
      });
      expect(run.spans.find((span) => span.type === 'tool_call')?.breaker).toEqual({
        state: 'CLOSED',
        failures: 1,
      });
    }
  });
});
