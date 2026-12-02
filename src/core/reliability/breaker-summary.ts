/**
 * What each tool's circuit breaker did during a run (FR-3.3), read back from
 * the trace. The breaker lives only while the run does, so its story has to be
 * told from the marks the tool runner stamped on each tool_call span.
 */

import type { BreakerState, Span } from '../types';
import { DEFAULT_BREAKER_OPTIONS, type BreakerSnapshot } from './circuit-breaker';

export interface ToolBreakerSummary {
  tool: string;
  /** The breaker as the run left it. */
  state: BreakerState;
  /** Consecutive failures when the run ended. */
  failures: number;
  /** Calls that actually ran (blocked calls excluded). */
  calls: number;
  /** Calls that ran and failed. */
  failedCalls: number;
  /** Times the breaker opened. */
  trips: number;
  /** Calls refused while it was open — the time it saved. */
  blocked: number;
  /** Probes after a cooldown that succeeded and closed it. */
  recoveries: number;
}

/** One entry per tool that was called, in the order each was first called. */
export function summarizeBreakers(spans: readonly Span[]): ToolBreakerSummary[] {
  const byTool = new Map<string, ToolBreakerSummary>();
  const calls = spans
    .filter((span) => span.type === 'tool_call' && span.breaker)
    .sort((a, b) => (a.endedAt ?? a.startedAt) - (b.endedAt ?? b.startedAt));
  for (const span of calls) {
    const mark = span.breaker!;
    let entry = byTool.get(span.name);
    if (!entry) {
      entry = {
        tool: span.name,
        state: 'CLOSED',
        failures: 0,
        calls: 0,
        failedCalls: 0,
        trips: 0,
        blocked: 0,
        recoveries: 0,
      };
      byTool.set(span.name, entry);
    }
    entry.state = mark.state;
    entry.failures = mark.failures;
    if (mark.event === 'blocked') {
      entry.blocked += 1;
      continue;
    }
    entry.calls += 1;
    if (span.status === 'error') entry.failedCalls += 1;
    if (mark.event === 'tripped') entry.trips += 1;
    if (mark.event === 'recovered') entry.recoveries += 1;
  }
  return [...byTool.values()];
}

/** True when any breaker did more than sit closed with no failures. */
export function breakersEventful(summaries: readonly ToolBreakerSummary[]): boolean {
  return summaries.some(
    (entry) => entry.state !== 'CLOSED' || entry.trips > 0 || entry.blocked > 0 || entry.failures > 0,
  );
}

/** What a breaker shows `now`: an OPEN one whose cooldown ran out is HALF_OPEN. */
export function breakerNow(
  snapshot: BreakerSnapshot,
  now: number,
  cooldownMs = DEFAULT_BREAKER_OPTIONS.cooldownMs,
): { state: BreakerState; remainingMs: number } {
  if (snapshot.state !== 'OPEN' || snapshot.openedAt === null) {
    return { state: snapshot.state, remainingMs: 0 };
  }
  const remainingMs = Math.min(cooldownMs, Math.max(0, cooldownMs - (now - snapshot.openedAt)));
  return remainingMs > 0 ? { state: 'OPEN', remainingMs } : { state: 'HALF_OPEN', remainingMs: 0 };
}
