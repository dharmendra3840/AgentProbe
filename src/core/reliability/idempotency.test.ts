import { describe, expect, it, vi } from 'vitest';

import { IdempotencyStore } from './idempotency';

describe('IdempotencyStore', () => {
  it('runs the work the first time', async () => {
    const store = new IdempotencyStore();
    const fn = vi.fn().mockResolvedValue({ id: 'note_1' });

    const outcome = await store.once('saveNote:abc', fn);
    expect(outcome.replayed).toBe(false);
    expect(outcome.result).toEqual({ id: 'note_1' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('short-circuits a replay instead of writing twice', async () => {
    const store = new IdempotencyStore();
    const fn = vi.fn().mockResolvedValue({ id: 'note_1' });

    await store.once('saveNote:abc', fn);
    const replay = await store.once('saveNote:abc', fn);

    // This is the bug that retries create: without the key, a retried write
    // that already succeeded server-side leaves the user with two notes.
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual({ id: 'note_1' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('treats different keys as different writes', async () => {
    const store = new IdempotencyStore();
    const fn = vi.fn().mockResolvedValueOnce({ id: 'a' }).mockResolvedValueOnce({ id: 'b' });

    await store.once('saveNote:1', fn);
    await store.once('saveNote:2', fn);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(2);
  });

  it('counts replays, so the trace can show a duplicate was prevented', async () => {
    const store = new IdempotencyStore();
    const fn = vi.fn().mockResolvedValue('x');

    await store.once('k', fn);
    await store.once('k', fn);
    await store.once('k', fn);
    expect(store.get('k')?.replays).toBe(2);
  });

  it('does not cache a failure — a failed write must be retryable', async () => {
    const store = new IdempotencyStore();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ id: 'note_1' });

    await expect(store.once('k', fn)).rejects.toThrow('network');
    const retry = await store.once('k', fn);
    expect(retry.replayed).toBe(false);
    expect(retry.result).toEqual({ id: 'note_1' });
  });

  it('expires entries past their TTL', async () => {
    let now = 0;
    const store = new IdempotencyStore({ ttlMs: 1_000, now: () => now });
    const fn = vi.fn().mockResolvedValue('v');

    await store.once('k', fn);
    now = 1_500;
    const after = await store.once('k', fn);

    expect(after.replayed).toBe(false);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest entries past maxEntries', async () => {
    const store = new IdempotencyStore({ maxEntries: 2 });
    await store.once('a', async () => 1);
    await store.once('b', async () => 2);
    await store.once('c', async () => 3);

    expect(store.size).toBe(2);
    expect(store.get('a')).toBeUndefined();
    expect(store.get('c')).toBeDefined();
  });
});
