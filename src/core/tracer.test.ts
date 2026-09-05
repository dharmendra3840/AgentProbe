import { describe, expect, it, vi } from 'vitest';

import { AgentError } from './taxonomy';
import { Tracer } from './tracer';

function makeTracer(startAt = 1_000) {
  let now = startAt;
  const tracer = new Tracer({
    runId: 'run_test',
    agentId: 'default',
    agentVersion: 1,
    input: 'hello',
    now: () => now,
  });
  return { tracer, advance: (ms: number) => (now += ms) };
}

describe('Tracer', () => {
  it('records span geometry from the injected clock', () => {
    const { tracer, advance } = makeTracer();
    const span = tracer.startSpan({ type: 'llm_call', name: 'messages.create' });
    advance(250);
    span.end({ status: 'ok' });

    const [recorded] = tracer.snapshot().spans;
    expect(recorded.startedAt).toBe(1_000);
    expect(recorded.endedAt).toBe(1_250);
    expect(recorded.status).toBe('ok');
  });

  it('computes cost from usage and model when a span closes', () => {
    const { tracer } = makeTracer();
    const span = tracer.startSpan({ type: 'llm_call', name: 'call', model: 'claude-opus-5' });
    span.end({
      usage: {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    });
    expect(tracer.totalCostUsd()).toBeCloseTo(5, 5);
  });

  it('classifies an error onto the span and marks it retryable', () => {
    const { tracer } = makeTracer();
    const span = tracer.startSpan({ type: 'tool_call', name: 'getWeather' });
    span.end({ error: new AgentError('network', 'boom') });

    const [recorded] = tracer.snapshot().spans;
    expect(recorded.status).toBe('error');
    expect(recorded.error).toMatchObject({ taxonomy: 'network', retryable: true });
  });

  it('nests child spans under their parent', () => {
    const { tracer } = makeTracer();
    const parent = tracer.startSpan({ type: 'tool_call', name: 'saveNote' });
    const child = parent.child({ type: 'validation', name: 'validate:saveNote' });
    child.end({ status: 'ok' });
    parent.end({ status: 'ok' });

    const spans = tracer.snapshot().spans;
    expect(spans[1].parentId).toBe(spans[0].id);
  });

  it('stamps the chaos injector that fired', () => {
    const { tracer } = makeTracer();
    const span = tracer.startSpan({ type: 'llm_call', name: 'call' });
    span.markChaos('http-500');
    span.end({ status: 'ok' });
    expect(tracer.snapshot().spans[0].chaosInjected).toBe('http-500');
  });

  it('closes spans that were still open when the run ended, as aborted', () => {
    const { tracer, advance } = makeTracer();
    tracer.startSpan({ type: 'llm_call', name: 'never finished' });
    advance(100);
    const run = tracer.finish('failed');

    // A span left open would render as an infinite bar on the timeline and
    // hide the fact that the run died mid-call.
    expect(run.spans[0].status).toBe('aborted');
    expect(run.spans[0].endedAt).toBe(1_100);
  });

  it('is idempotent when a span is ended twice', () => {
    const { tracer, advance } = makeTracer();
    const span = tracer.startSpan({ type: 'tool_call', name: 'calculate' });
    advance(10);
    span.end({ status: 'ok' });
    advance(500);
    span.end({ status: 'error' });

    const [recorded] = tracer.snapshot().spans;
    expect(recorded.status).toBe('ok');
    expect(recorded.endedAt).toBe(1_010);
  });

  it('notifies subscribers on every mutation so the timeline renders live', () => {
    const { tracer } = makeTracer();
    const listener = vi.fn();
    const unsubscribe = tracer.subscribe(listener);

    const span = tracer.startSpan({ type: 'llm_call', name: 'call' });
    span.end({ status: 'ok' });
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    tracer.startSpan({ type: 'llm_call', name: 'another' });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('accumulates output and iterations', () => {
    const { tracer } = makeTracer();
    tracer.incrementIterations();
    tracer.incrementIterations();
    tracer.appendOutput('Delhi: 36C.');
    tracer.appendOutput(' Saved.');

    const run = tracer.snapshot();
    expect(run.iterations).toBe(2);
    expect(run.output).toBe('Delhi: 36C. Saved.');
  });

  it('sums usage across every span', () => {
    const { tracer } = makeTracer();
    for (const tokens of [100, 250]) {
      tracer.startSpan({ type: 'llm_call', name: 'call', model: 'claude-opus-5' }).end({
        usage: {
          inputTokens: tokens,
          outputTokens: 10,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
    }
    expect(tracer.totalUsage().inputTokens).toBe(350);
    expect(tracer.totalUsage().outputTokens).toBe(20);
  });

  it('withSpan closes the span on both the success and failure paths', async () => {
    const { tracer } = makeTracer();

    await tracer.withSpan({ type: 'tool_call', name: 'ok' }, async () => 'fine');
    await expect(
      tracer.withSpan({ type: 'tool_call', name: 'bad' }, async () => {
        throw new AgentError('tool_error', 'nope');
      }),
    ).rejects.toThrow('nope');

    const spans = tracer.snapshot().spans;
    expect(spans[0].status).toBe('ok');
    expect(spans[1].status).toBe('error');
    expect(spans.every((span) => span.endedAt !== null)).toBe(true);
  });

  it('snapshots are copies, so a consumer cannot mutate trace state', () => {
    const { tracer } = makeTracer();
    tracer.startSpan({ type: 'llm_call', name: 'call' });

    const snapshot = tracer.snapshot();
    snapshot.spans[0].name = 'tampered';
    expect(tracer.snapshot().spans[0].name).toBe('call');
  });
});
