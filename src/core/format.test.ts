import { describe, expect, it } from 'vitest';

import {
  formatDuration,
  formatPercent,
  formatUsdDelta,
  formatWhen,
  plural,
  truncate,
} from './format';

describe('plural', () => {
  it('agrees with the count', () => {
    expect(plural(0, 'run')).toBe('0 runs');
    expect(plural(1, 'run')).toBe('1 run');
    expect(plural(2, 'run')).toBe('2 runs');
    expect(plural(1, 'retry', 'retries')).toBe('1 retry');
    expect(plural(3, 'retry', 'retries')).toBe('3 retries');
  });
});

describe('formatPercent', () => {
  it('does not leak floating-point error into the UI', () => {
    // Multiplying a probability by 100 inline is right for 0.3 and wrong for
    // 0.07: it prints "7.000000000000001%". Which values survive is not
    // something to reason about per preset, so nothing formats inline.
    expect(`${0.07 * 100}%`).toBe('7.000000000000001%');
    expect(`${0.55 * 100}%`).toBe('55.00000000000001%');
    expect(formatPercent(0.07)).toBe('7%');
    expect(formatPercent(0.55)).toBe('55%');
    expect(formatPercent(0.29)).toBe('29%');
    expect(formatPercent(0.3)).toBe('30%');
  });

  it('supports a decimal place and guards non-numbers', () => {
    expect(formatPercent(0.9167, 1)).toBe('91.7%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(Number.NaN)).toBe('—');
  });
});

describe('formatDuration', () => {
  it('picks a unit that keeps the number readable', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(999)).toBe('999ms');
    expect(formatDuration(1_234)).toBe('1.23s');
    expect(formatDuration(12_340)).toBe('12.3s');
    expect(formatDuration(90_000)).toBe('1m 30s');
    expect(formatDuration(119_600)).toBe('2m 0s');
  });

  it('never prints NaN or a negative duration', () => {
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(-5)).toBe('—');
  });
});

describe('formatUsdDelta', () => {
  it('keeps the sign in both directions', () => {
    expect(formatUsdDelta(0.0123)).toBe('+$0.0123');
    // The bug this replaces printed a saving as "($0.0123)" — no minus.
    expect(formatUsdDelta(-0.0123)).toBe('−$0.0123');
    expect(formatUsdDelta(0)).toBe('±$0.0000');
    expect(formatUsdDelta(0.00001)).toBe('±$0.0000');
  });
});

describe('formatWhen', () => {
  const now = new Date(2026, 10, 28, 15, 30, 0).getTime();
  const at = (y: number, m: number, d: number, h = 0, min = 0) =>
    new Date(y, m, d, h, min).getTime();

  it('is relative for the last hour', () => {
    expect(formatWhen(now - 20_000, now)).toBe('just now');
    expect(formatWhen(now - 12 * 60_000, now)).toBe('12m ago');
  });

  it('names the day when that is what matters', () => {
    expect(formatWhen(at(2026, 10, 28, 9, 5), now)).toBe('Today 09:05');
    expect(formatWhen(at(2026, 10, 27, 23, 59), now)).toBe('Yesterday 23:59');
    expect(formatWhen(at(2026, 2, 3, 14, 2), now)).toBe('3 Mar 14:02');
    expect(formatWhen(at(2025, 11, 31, 8, 0), now)).toBe('31 Dec 2025');
  });
});

describe('truncate', () => {
  it('flattens whitespace and marks the cut', () => {
    expect(truncate('  hello\n\n  world ', 50)).toBe('hello world');
    expect(truncate('abcdefghij', 6)).toBe('abcde…');
    expect(truncate('abc', 3)).toBe('abc');
  });
});
