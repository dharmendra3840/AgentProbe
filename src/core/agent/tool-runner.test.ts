import { describe, expect, it, vi } from 'vitest';

import { FixtureWeatherProvider, InMemoryNoteStore } from '../../../server/mock/fixtures';
import { ChaosEngine } from '../chaos/engine';
import { BreakerRegistry } from '../reliability/circuit-breaker';
import { IdempotencyStore } from '../reliability/idempotency';
import { Tracer } from '../tracer';
import type { ChaosProfile, ToolUseBlock } from '../types';
import { executeToolCall, executeToolCalls } from './tool-runner';
import { BUILT_IN_TOOLS, type ToolContext } from './tools';

const toolMap = new Map(BUILT_IN_TOOLS.map((tool) => [tool.name, tool]));

function harness(chaosProfile: ChaosProfile | null = null, random = () => 0) {
  const tracer = new Tracer({
    runId: 'run_1',
    agentId: 'default',
    agentVersion: 1,
    input: 'test',
  });
  const ctx: ToolContext = {
    notes: new InMemoryNoteStore(),
    weather: new FixtureWeatherProvider(),
    idempotency: new IdempotencyStore(),
  };
  return {
    tracer,
    ctx,
    params: {
      tools: toolMap,
      ctx,
      tracer,
      parentId: null,
      breakers: new BreakerRegistry(),
      chaos: new ChaosEngine(chaosProfile, random),
      timeoutMs: 500,
    },
  };
}

const call = (name: string, input: unknown, id = 'tu_1'): ToolUseBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
});

describe('executeToolCall', () => {
  it('executes a valid call and returns the payload', async () => {
    const { params } = harness();
    const result = await executeToolCall({
      ...params,
      block: call('getWeather', { location: 'Delhi', unit: 'c' }),
    });

    expect(result.is_error).toBeUndefined();
    expect(JSON.parse(result.content)).toMatchObject({ location: 'Delhi', temperature: 36 });
  });

  it('returns an actionable error instead of throwing on invalid arguments', async () => {
    const { params, tracer } = harness();
    const result = await executeToolCall({
      ...params,
      block: call('getWeather', { city: 'Delhi' }), // wrong field name
    });

    // The contract: bad arguments end the tool call, not the run. The model
    // reads this string and gets one chance to fix itself.
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/location/);
    expect(result.content).toMatch(/call the tool again/i);

    const validation = tracer.snapshot().spans.find((span) => span.type === 'validation');
    expect(validation?.error?.taxonomy).toBe('schema_violation');
  });

  it('reports an unknown tool with the list of real ones', async () => {
    const { params } = harness();
    const result = await executeToolCall({ ...params, block: call('doesNotExist', {}) });
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/getWeather/);
  });

  it('converts a thrown tool error into a classified tool_result', async () => {
    const { params } = harness();
    const result = await executeToolCall({
      ...params,
      block: call('calculate', { expression: '10/0' }),
    });

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/tool_error/);
    expect(result.content).toMatch(/division by zero/i);
  });

  it('times out a stalled tool rather than hanging the run', async () => {
    const profile: ChaosProfile = {
      id: 'stall',
      name: 'stall',
      injectors: [{ id: 'tool-timeout', enabled: true, probability: 1 }],
    };
    const { params } = harness(profile);

    const result = await executeToolCall({
      ...params,
      timeoutMs: 30,
      block: call('getWeather', { location: 'Delhi', unit: 'c' }),
    });

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/timeout/);
  });

  it('never runs a stalled write after reporting it as timed out', async () => {
    const profile: ChaosProfile = {
      id: 'stall',
      name: 'stall',
      injectors: [{ id: 'tool-timeout', enabled: true, probability: 1 }],
    };
    const { params, ctx } = harness(profile);

    vi.useFakeTimers();
    try {
      const pending = executeToolCall({
        ...params,
        timeoutMs: 20,
        block: call('saveNote', { title: 'Ghost', body: 'x', idempotencyKey: 'ghost-key-1' }),
      });
      await vi.advanceTimersByTimeAsync(25);
      expect((await pending).is_error).toBe(true);

      // The model has been told this write failed. If the stalled call later
      // woke up and saved anyway, the user would get a note nobody reported
      // creating — so run the clock well past any plausible stall.
      await vi.advanceTimersByTimeAsync(60_000);
      expect((ctx.notes as InMemoryNoteStore).size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a cancelled tool call at once, even if the tool ignores the signal', async () => {
    const { params, tracer } = harness();
    const controller = new AbortController();
    const deaf = {
      ...BUILT_IN_TOOLS[3],
      name: 'calculate',
      // Stands in for work that cannot observe an AbortSignal (a SQLite write).
      execute: () => new Promise<never>(() => {}),
    };

    const startedAt = Date.now();
    const pending = executeToolCall({
      ...params,
      tools: new Map([['calculate', deaf]]),
      timeoutMs: 5_000,
      signal: controller.signal,
      block: call('calculate', { expression: '1+1' }),
    });
    setTimeout(() => controller.abort(), 15);

    await expect(pending).rejects.toMatchObject({ name: 'CancelledError' });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(tracer.snapshot().spans.find((span) => span.type === 'tool_call')?.status).toBe(
      'aborted',
    );
    // Pressing Stop says nothing about the tool: it must not count toward
    // opening its breaker, which is shared across runs.
    expect(params.breakers.get('calculate').snapshot().consecutiveFailures).toBe(0);
  });

  it('fails fast once the breaker for that tool is open', async () => {
    const { params } = harness();
    for (let i = 0; i < 3; i++) params.breakers.get('calculate').recordFailure();

    const result = await executeToolCall({
      ...params,
      block: call('calculate', { expression: '1+1' }),
    });

    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/circuit open/i);
  });

  it('stamps the breaker on every call: counting, tripped, blocked, recovered', async () => {
    let now = 1_000;
    const { params, tracer } = harness();
    const breakers = new BreakerRegistry({ failureThreshold: 3, cooldownMs: 30_000, now: () => now });
    let failing = true;
    const flaky = {
      ...BUILT_IN_TOOLS[3],
      name: 'calculate',
      execute: async () => {
        if (failing) throw new Error('upstream down');
        return { data: { result: 2 }, content: '{"result":2}' };
      },
    };
    const run = (id: string) =>
      executeToolCall({
        ...params,
        breakers,
        tools: new Map([['calculate', flaky]]),
        block: call('calculate', { expression: '1+1' }, id),
      });

    for (let i = 1; i <= 4; i++) await run(`tu_${i}`); // 3 failures trip it; the 4th is blocked
    now += 30_000; // cooldown over: the next call is the probe
    failing = false;
    await run('tu_5');

    const marks = tracer
      .snapshot()
      .spans.filter((span) => span.type === 'tool_call')
      .map((span) => span.breaker);
    expect(marks).toEqual([
      { state: 'CLOSED', failures: 1 },
      { state: 'CLOSED', failures: 2 },
      { state: 'OPEN', failures: 3, event: 'tripped' },
      { state: 'OPEN', failures: 3, event: 'blocked' },
      { state: 'CLOSED', failures: 0, event: 'recovered' },
    ]);
  });

  it('marks only the parallel call that opened the breaker as tripping it', async () => {
    const { params, tracer } = harness();
    const breakers = new BreakerRegistry();
    for (let i = 0; i < 2; i++) breakers.get('calculate').recordFailure();
    const slowFail = (ms: number) => ({
      ...BUILT_IN_TOOLS[3],
      name: 'calculate',
      execute: () => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('down')), ms)),
    });
    await Promise.all([
      executeToolCall({ ...params, breakers, tools: new Map([['calculate', slowFail(5)]]), block: call('calculate', { expression: '1' }, 'a') }),
      executeToolCall({ ...params, breakers, tools: new Map([['calculate', slowFail(25)]]), block: call('calculate', { expression: '2' }, 'b') }),
    ]);
    const events = tracer
      .snapshot()
      .spans.filter((span) => span.type === 'tool_call')
      .map((span) => span.breaker?.event ?? 'none');
    expect(events).toEqual(['tripped', 'none']);
  });

  it('stamps the chaos injector that corrupted the arguments', async () => {
    const profile: ChaosProfile = {
      id: 'corrupt',
      name: 'corrupt',
      injectors: [{ id: 'malformed-tool-args', enabled: true, probability: 1 }],
    };
    const { params, tracer } = harness(profile);

    const result = await executeToolCall({
      ...params,
      block: call('getWeather', { location: 'Delhi', unit: 'c' }),
    });

    expect(result.is_error).toBe(true);
    const span = tracer.snapshot().spans.find((s) => s.type === 'tool_call');
    expect(span?.chaosInjected).toBe('malformed-tool-args');
  });

  it('records a span for every call, successful or not', async () => {
    const { params, tracer } = harness();
    await executeToolCall({ ...params, block: call('calculate', { expression: '2+2' }) });
    const spans = tracer.snapshot().spans;
    expect(spans.filter((span) => span.type === 'tool_call')).toHaveLength(1);
    expect(spans.filter((span) => span.type === 'validation')).toHaveLength(1);
  });
});

describe('executeToolCalls', () => {
  it('runs calls concurrently and returns one result per call, in order', async () => {
    const { params } = harness();
    const blocks = [
      call('getWeather', { location: 'Delhi', unit: 'c' }, 'tu_1'),
      call('calculate', { expression: '100/4' }, 'tu_2'),
    ];

    const results = await executeToolCalls(blocks, params);
    expect(results.map((r) => r.tool_use_id)).toEqual(['tu_1', 'tu_2']);
  });

  it('never drops a failed call — a dangling tool_use is rejected by the API', async () => {
    const { params } = harness();
    const blocks = [
      call('calculate', { expression: '2+2' }, 'tu_1'),
      call('calculate', { nonsense: true }, 'tu_2'),
    ];

    const results = await executeToolCalls(blocks, params);
    expect(results).toHaveLength(2);
    expect(results[1].is_error).toBe(true);
    expect(results[1].tool_use_id).toBe('tu_2');
  });
});
