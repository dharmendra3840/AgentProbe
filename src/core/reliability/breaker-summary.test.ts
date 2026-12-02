import { describe, expect, it } from 'vitest';

import type { BreakerMark, Span } from '../types';
import { breakerNow, breakersEventful, summarizeBreakers } from './breaker-summary';

let clock = 0;
const toolSpan = (name: string, breaker: BreakerMark | undefined, failed = false): Span => {
  clock += 10;
  return {
    id: `s${clock}`,
    runId: 'r',
    parentId: null,
    type: 'tool_call',
    name,
    startedAt: clock,
    endedAt: clock + 5,
    status: failed ? 'error' : 'ok',
    attempt: 1,
    breaker,
  };
};

describe('summarizeBreakers', () => {
  it('tells each tool’s breaker story from the span marks', () => {
    const spans: Span[] = [
      toolSpan('getWeather', { state: 'CLOSED', failures: 0 }),
      toolSpan('saveNote', { state: 'CLOSED', failures: 1 }, true),
      toolSpan('saveNote', { state: 'CLOSED', failures: 2 }, true),
      toolSpan('saveNote', { state: 'OPEN', failures: 3, event: 'tripped' }, true),
      toolSpan('saveNote', { state: 'OPEN', failures: 3, event: 'blocked' }, true),
      toolSpan('saveNote', { state: 'OPEN', failures: 3, event: 'blocked' }, true),
    ];
    expect(summarizeBreakers(spans)).toEqual([
      { tool: 'getWeather', state: 'CLOSED', failures: 0, calls: 1, failedCalls: 0, trips: 0, blocked: 0, recoveries: 0 },
      { tool: 'saveNote', state: 'OPEN', failures: 3, calls: 3, failedCalls: 3, trips: 1, blocked: 2, recoveries: 0 },
    ]);
  });

  it('counts a recovery and ends closed', () => {
    const summary = summarizeBreakers([
      toolSpan('calculate', { state: 'OPEN', failures: 3, event: 'tripped' }, true),
      toolSpan('calculate', { state: 'CLOSED', failures: 0, event: 'recovered' }),
    ]);
    expect(summary[0]).toMatchObject({ state: 'CLOSED', trips: 1, recoveries: 1 });
    expect(breakersEventful(summary)).toBe(true);
  });

  it('ignores spans without a mark (older traces, schema failures)', () => {
    const summary = summarizeBreakers([toolSpan('getWeather', undefined, true)]);
    expect(summary).toEqual([]);
    expect(breakersEventful(summary)).toBe(false);
  });

  it('calls a run with only healthy breakers uneventful', () => {
    expect(breakersEventful(summarizeBreakers([toolSpan('getWeather', { state: 'CLOSED', failures: 0 })]))).toBe(false);
  });
});

describe('breakerNow', () => {
  const open = { name: 'getWeather', state: 'OPEN' as const, consecutiveFailures: 3, openedAt: 1_000, cooldownRemainingMs: 30_000 };
  it('counts the cooldown down, then shows the probe state', () => {
    expect(breakerNow(open, 1_000)).toEqual({ state: 'OPEN', remainingMs: 30_000 });
    expect(breakerNow(open, 21_000)).toEqual({ state: 'OPEN', remainingMs: 10_000 });
    expect(breakerNow(open, 31_000)).toEqual({ state: 'HALF_OPEN', remainingMs: 0 });
  });
  it('never shows more than the full cooldown for a clock read before the trip', () => {
    expect(breakerNow(open, 0).remainingMs).toBe(30_000);
  });
  it('passes closed breakers through', () => {
    expect(breakerNow({ ...open, state: 'CLOSED', openedAt: null }, 5)).toEqual({ state: 'CLOSED', remainingMs: 0 });
  });
});
