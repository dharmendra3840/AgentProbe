/**
 * Idempotency for side-effecting tools (PRD FR-3.7).
 *
 * This is the bug that FR-3.2 creates. Once you retry a failed tool call, a
 * write that succeeded server-side but failed on the way back gets replayed —
 * and the user has two notes. Retries are only safe on operations that are
 * idempotent, so `saveNote` takes a client-generated key and a replay with the
 * same key returns the original result instead of writing again.
 */

export interface IdempotencyRecord<T = unknown> {
  key: string;
  result: T;
  createdAt: number;
  /** How many times a call with this key was replayed and short-circuited. */
  replays: number;
}

export interface IdempotencyStoreOptions {
  /** Entries older than this are evicted; a run never outlives it. */
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export class IdempotencyStore {
  private readonly entries = new Map<string, IdempotencyRecord>();
  /** Writes that have started but not yet resolved, by key. */
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: IdempotencyStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? 10 * 60_000;
    this.maxEntries = options.maxEntries ?? 500;
    this.now = options.now ?? (() => Date.now());
  }

  private evictExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, record] of this.entries) {
      if (record.createdAt < cutoff) this.entries.delete(key);
    }
    // Map preserves insertion order, so the first keys are the oldest.
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  get<T>(key: string): IdempotencyRecord<T> | undefined {
    this.evictExpired();
    return this.entries.get(key) as IdempotencyRecord<T> | undefined;
  }

  /**
   * Runs `fn` once per key. A second call with the same key returns the stored
   * result without invoking `fn`, and reports `replayed: true` so the tracer
   * can show that a duplicate write was prevented rather than performed.
   */
  async once<T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ result: T; replayed: boolean }> {
    const existing = this.get<T>(key);
    if (existing) {
      existing.replays += 1;
      return { result: existing.result, replayed: true };
    }

    // A second call that arrives while the first is still writing must wait
    // for it rather than start its own. Tool calls from one model turn run
    // concurrently, so two `saveNote` blocks sharing a key would otherwise both
    // miss the completed-entries map and both write — the duplicate this class
    // exists to prevent, reintroduced by a race.
    const pending = this.inFlight.get(key) as Promise<T> | undefined;
    if (pending) {
      const result = await pending;
      const record = this.entries.get(key);
      if (record) record.replays += 1;
      return { result, replayed: true };
    }

    const work = fn();
    this.inFlight.set(key, work);
    try {
      const result = await work;
      this.entries.set(key, {
        key,
        result,
        createdAt: this.now(),
        replays: 0,
      });
      this.evictExpired();
      return { result, replayed: false };
    } finally {
      // Cleared on failure too: a write that threw did not happen, so the next
      // attempt with this key has to be allowed to run.
      this.inFlight.delete(key);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }
}
