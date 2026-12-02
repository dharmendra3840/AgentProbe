import { describe, expect, it, vi } from 'vitest';

import {
  BreakerRegistry,
  CircuitBreaker,
  CircuitOpenError,
} from './circuit-breaker';

function makeBreaker(startAt = 1_000) {
  let now = startAt;
  const breaker = new CircuitBreaker('getWeather', {
    failureThreshold: 3,
    cooldownMs: 30_000,
    now: () => now,
  });
  return {
    breaker,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('CircuitBreaker', () => {
  it('starts closed', () => {
    const { breaker } = makeBreaker();
    expect(breaker.snapshot().state).toBe('CLOSED');
    expect(breaker.canExecute()).toBe(true);
  });

  it('stays closed below the failure threshold', () => {
    const { breaker } = makeBreaker();
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('opens on the third consecutive failure', () => {
    const { breaker } = makeBreaker();
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.snapshot().state).toBe('OPEN');
    expect(breaker.canExecute()).toBe(false);
  });

  it('does not restart the cooldown when a call started before the trip fails late', () => {
    const { breaker, advance } = makeBreaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(20_000);
    breaker.recordFailure(); // a parallel call that was already in flight
    expect(breaker.snapshot().cooldownRemainingMs).toBe(10_000);
    advance(10_000);
    expect(breaker.snapshot().state).toBe('HALF_OPEN');
  });

  it('resets the counter on any success, so intermittent failures never trip it', () => {
    const { breaker } = makeBreaker();
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    breaker.recordFailure();
    // Five failures total, but never three in a row — a flaky dependency is
    // not the same as a dead one.
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('half-opens once the cooldown elapses', () => {
    const { breaker, advance } = makeBreaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure();

    advance(29_999);
    expect(breaker.canExecute()).toBe(false);

    advance(2);
    expect(breaker.canExecute()).toBe(true);
    expect(breaker.snapshot().state).toBe('HALF_OPEN');
  });

  it('reopens immediately when the half-open probe fails', () => {
    const { breaker, advance } = makeBreaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(30_001);
    expect(breaker.snapshot().state).toBe('HALF_OPEN');

    breaker.recordFailure();
    // One failed probe is enough — counting to three again would send two more
    // doomed calls at a dependency that just told us it is still down.
    expect(breaker.snapshot().state).toBe('OPEN');
    expect(breaker.cooldownRemainingMs()).toBe(30_000);
  });

  it('closes when the half-open probe succeeds', () => {
    const { breaker, advance } = makeBreaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(30_001);
    breaker.recordSuccess();
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('reports the remaining cooldown for the UI', () => {
    const { breaker, advance } = makeBreaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(10_000);
    expect(breaker.cooldownRemainingMs()).toBe(20_000);
  });

  describe('execute', () => {
    it('fails fast without calling through when open', async () => {
      const { breaker } = makeBreaker();
      for (let i = 0; i < 3; i++) breaker.recordFailure();

      const fn = vi.fn();
      await expect(breaker.execute(fn)).rejects.toBeInstanceOf(CircuitOpenError);
      expect(fn).not.toHaveBeenCalled();
    });

    it('records failures from the wrapped call', async () => {
      const { breaker } = makeBreaker();
      const fn = vi.fn().mockRejectedValue(new Error('down'));

      for (let i = 0; i < 3; i++) {
        await expect(breaker.execute(fn)).rejects.toThrow('down');
      }
      expect(breaker.snapshot().state).toBe('OPEN');
    });

    it('passes the value through on success', async () => {
      const { breaker } = makeBreaker();
      await expect(breaker.execute(async () => 42)).resolves.toBe(42);
    });
  });
});

describe('BreakerRegistry', () => {
  it('isolates breakers per tool, so one sick tool cannot disable the others', () => {
    const registry = new BreakerRegistry({ failureThreshold: 3, cooldownMs: 1_000 });
    for (let i = 0; i < 3; i++) registry.get('getWeather').recordFailure();

    expect(registry.get('getWeather').canExecute()).toBe(false);
    expect(registry.get('calculate').canExecute()).toBe(true);
  });

  it('returns the same instance for a repeated name', () => {
    const registry = new BreakerRegistry();
    expect(registry.get('saveNote')).toBe(registry.get('saveNote'));
  });

  it('exposes snapshots for every breaker it has created', () => {
    const registry = new BreakerRegistry();
    registry.get('a').recordFailure();
    registry.get('b');
    expect(registry.snapshots().map((s) => s.name).sort()).toEqual(['a', 'b']);
  });
});
