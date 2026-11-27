import { describe, expect, it } from 'vitest';

import { spanLabel, timelineWindow } from './timeline';
import type { Run, Span } from './types';

const span = (patch: Partial<Span>): Span => ({
  id: 'spn_1',
  runId: 'run_1',
  parentId: null,
  type: 'tool_call',
  name: 'getWeather',
  startedAt: 1_000,
  endedAt: 1_100,
  status: 'ok',
  attempt: 1,
  ...patch,
});

const run = (patch: Partial<Run>): Run => ({
  id: 'run_1',
  agentId: 'default',
  agentVersion: 1,
  input: 'hi',
  output: '',
  status: 'ok',
  startedAt: 1_000,
  endedAt: 2_000,
  durationMs: 1_000,
  iterations: 1,
  totalCostUsd: 0,
  chaosProfileId: null,
  spans: [],
  ...patch,
});

describe('timelineWindow', () => {
  it('spans from the run start to its end', () => {
    const window = timelineWindow(run({ spans: [span({ startedAt: 1_200, endedAt: 1_900 })] }));
    expect(window).toEqual({ start: 1_000, end: 2_000, durationMs: 1_000 });
  });

  it('never has a zero duration, which would make every bar NaN wide', () => {
    const instant = run({ startedAt: 5, endedAt: 5, spans: [span({ startedAt: 5, endedAt: 5 })] });
    expect(timelineWindow(instant).durationMs).toBe(1);
    expect(timelineWindow(run({ startedAt: 5, endedAt: 5 })).durationMs).toBe(1);
  });

  it('follows the clock while a run is in flight', () => {
    // One model call finished at +80ms; a tool has been running since.
    const live = run({
      endedAt: null,
      spans: [
        span({ id: 'a', type: 'llm_call', startedAt: 1_000, endedAt: 1_080 }),
        span({ id: 'b', startedAt: 1_085, endedAt: null, status: 'running' }),
      ],
    });

    // Without the current time the axis stops at the last span that closed,
    // and the open tool call is drawn as a sliver at the edge.
    expect(timelineWindow(live).durationMs).toBe(85);
    // With it, the window is the elapsed time and the open span has width.
    expect(timelineWindow(live, 1_600).durationMs).toBe(600);
  });

  it('ignores the clock once the run has ended', () => {
    const done = run({ spans: [span({})] });
    expect(timelineWindow(done, 99_999)).toEqual(timelineWindow(done));
  });
});

describe('spanLabel', () => {
  it('leads with the part that differs between rows', () => {
    // Raw names share a long prefix and differ at the end — the part an
    // ellipsis cuts. Three model calls must not all read "messages.create…".
    expect(spanLabel(span({ type: 'llm_call', name: 'messages.create #1' }))).toBe('Model #1');
    expect(spanLabel(span({ type: 'llm_call', name: 'messages.create #12' }))).toBe('Model #12');
    expect(spanLabel(span({ type: 'validation', name: 'validate:getWeather' }))).toBe('validate');
    expect(spanLabel(span({ type: 'tool_call', name: 'saveNote' }))).toBe('saveNote');
  });

  it('names the model a fallback landed on', () => {
    expect(
      spanLabel(span({ type: 'fallback', name: 'fallback:claude-opus-5->claude-sonnet-5' })),
    ).toBe('→ Sonnet 5');
    expect(
      spanLabel(span({ type: 'fallback', name: 'fallback:claude-sonnet-5->claude-haiku-4-5' })),
    ).toBe('→ Haiku 4.5');
  });

  it('uses the readable name of an error class', () => {
    expect(spanLabel(span({ type: 'error', name: 'budget_exceeded' }))).toBe('Budget exceeded');
    expect(spanLabel(span({ type: 'error', name: 'refusal' }))).toBe('Refusal');
  });

  it('marks retries with their attempt number', () => {
    expect(spanLabel(span({ type: 'llm_call', name: 'messages.create #2', attempt: 3 }))).toBe(
      'Model #2 ·3',
    );
    expect(spanLabel(span({ type: 'retry', name: 'retry:claude-opus-5', attempt: 2 }))).toBe(
      'retry ·2',
    );
  });
});
