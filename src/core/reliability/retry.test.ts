import { describe, expect, it, vi } from 'vitest';

import { AgentError, CancelledError } from '../taxonomy';
import { computeBackoffMs, resolveDelayMs, withRetry, DEFAULT_RETRY_POLICY } from './retry';

const policy = { maxAttempts: 3, baseDelayMs: 400, maxDelayMs: 8_000 };

describe('computeBackoffMs', () => {
  it('grows exponentially in its ceiling', () => {
    const ceilingFor = (attempt: number) =>
      computeBackoffMs(attempt, { ...policy, random: () => 0.999999 });

    expect(ceilingFor(1)).toBeGreaterThanOrEqual(399);
    expect(ceilingFor(2)).toBeGreaterThanOrEqual(799);
    expect(ceilingFor(3)).toBeGreaterThanOrEqual(1599);
  });

  it('caps at maxDelayMs no matter how many attempts have failed', () => {
    const delay = computeBackoffMs(20, { ...policy, random: () => 0.999999 });
    expect(delay).toBeLessThanOrEqual(policy.maxDelayMs);
  });

  it('uses full jitter, so two clients do not retry in lockstep', () => {
    // Full jitter means random(0, ceiling): a random() of 0 yields 0 delay.
    // With "exponential + small jitter" this would be ~800ms, and every device
    // on the same tower would retry at the same instant.
    expect(computeBackoffMs(2, { ...policy, random: () => 0 })).toBe(0);
    expect(computeBackoffMs(2, { ...policy, random: () => 0.5 })).toBe(400);
  });
});

describe('resolveDelayMs', () => {
  it('honours a retry-after header over its own backoff', () => {
    const err = new AgentError('rate_limit', 'slow down', { retryAfterSec: 2 });
    expect(resolveDelayMs(1, err, { ...policy, random: () => 0 })).toBe(2_000);
  });

  it('waits a retry-after longer than its own backoff cap, as told', () => {
    // A gateway's per-minute limit asks for ~30-50s. Waiting our 8s backoff
    // cap instead only earns another 429 on every attempt.
    const err = new AgentError('rate_limit', 'slow down', { retryAfterSec: 33 });
    expect(resolveDelayMs(1, err, { ...policy, maxRetryAfterMs: 60_000 })).toBe(33_000);
  });

  it('clamps a hostile retry-after so it cannot wedge the app', () => {
    const err = new AgentError('rate_limit', 'slow down', { retryAfterSec: 86_400 });
    expect(resolveDelayMs(1, err, { ...policy, maxRetryAfterMs: 60_000 })).toBe(60_000);
  });
});

describe('withRetry', () => {
  const sleep = async () => {};

  it('returns the first success without sleeping', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const result = await withRetry(fn, { ...policy, sleep });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries retryable failures up to maxAttempts', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new AgentError('network', 'boom'))
      .mockRejectedValueOnce(new AgentError('network', 'boom'))
      .mockResolvedValue('recovered');

    const result = await withRetry(fn, { ...policy, sleep });
    expect(result).toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('gives up at once when the server asks for a longer wait than it will honour', async () => {
    const fn = vi.fn().mockRejectedValue(new AgentError('rate_limit', 'slow down', { retryAfterSec: 3_600 }));
    const sleeps: number[] = [];
    await expect(
      withRetry(fn, {
        ...policy,
        maxRetryAfterMs: 60_000,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
    ).rejects.toThrow('slow down');
    // Retrying before the hour is up is a guaranteed 429 that also spends the
    // limit; waiting the hour would wedge the run.
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('does not retry a non-retryable taxonomy', async () => {
    const fn = vi.fn().mockRejectedValue(new AgentError('schema_violation', 'bad args'));
    await expect(withRetry(fn, { ...policy, sleep })).rejects.toThrow('bad args');
    // Retrying a schema violation just spends money to fail identically.
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxAttempts and rethrows the last error', async () => {
    const fn = vi.fn().mockRejectedValue(new AgentError('network', 'still down'));
    await expect(withRetry(fn, { ...policy, sleep })).rejects.toThrow('still down');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('reports each retry so the tracer can record a span', async () => {
    const onRetry = vi.fn();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new AgentError('timeout', 'slow'))
      .mockResolvedValue('ok');

    await withRetry(fn, { ...policy, sleep, onRetry });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0][0].taxonomy).toBe('timeout');
    expect(onRetry.mock.calls[0][1]).toBe(1);
  });

  it('stops immediately when the run is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const fn = vi.fn();

    await expect(
      withRetry(fn, { ...policy, sleep, signal: controller.signal }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(fn).not.toHaveBeenCalled();
  });

  it('abandons a backoff the moment the run is cancelled', async () => {
    const controller = new AbortController();
    const fn = vi.fn().mockRejectedValue(new AgentError('network', 'down'));
    // A backoff that would otherwise hold the Stop button hostage for 8s.
    const slowSleep = () => new Promise<void>((resolve) => setTimeout(resolve, 8_000));

    const startedAt = Date.now();
    const pending = withRetry(fn, { ...policy, sleep: slowSleep, signal: controller.signal });
    setTimeout(() => controller.abort(), 15);

    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('classifies bare thrown values instead of letting them escape untyped', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('Network request failed'));
    await expect(withRetry(fn, { ...policy, maxAttempts: 1, sleep })).rejects.toMatchObject({
      taxonomy: 'network',
    });
  });
});

describe('DEFAULT_RETRY_POLICY', () => {
  it('is bounded, so a failing call cannot retry forever on a phone', () => {
    expect(DEFAULT_RETRY_POLICY.maxAttempts).toBeLessThanOrEqual(3);
    expect(DEFAULT_RETRY_POLICY.maxDelayMs).toBeLessThanOrEqual(10_000);
  });
});
