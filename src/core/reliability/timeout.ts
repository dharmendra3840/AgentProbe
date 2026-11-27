/**
 * Two-level timeouts (PRD FR-3.4).
 *
 * `withTimeout` is a total-duration cap and is right for tool calls, which
 * should be fast. It is wrong for a streaming model call: a legitimate turn
 * with adaptive thinking can take minutes, and a total-duration cap would kill
 * good runs. What actually distinguishes a healthy long stream from a dead
 * socket is the *gap between chunks*, so streams get an idle watchdog instead.
 */

import { AgentError, CancelledError } from '../taxonomy';

export class TimeoutError extends AgentError {
  constructor(label: string, ms: number) {
    super('timeout', `${label} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export class IdleTimeoutError extends AgentError {
  constructor(label: string, ms: number) {
    super('timeout', `${label} aborted due to idle stream (${ms}ms without data)`);
    this.name = 'IdleTimeoutError';
  }
}

export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label = 'operation',
  outerSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let rejectCancelled: ((err: CancelledError) => void) | undefined;

  // Cancellation settles the race itself instead of only forwarding the abort.
  // Plenty of work cannot observe a signal (a SQLite write, a stalled tool), so
  // waiting for `fn` to notice would leave Stop blocked for the full timeout.
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancelled = reject;
  });
  // Reject first, abort second: aborting makes signal-aware work reject too,
  // and the race should report *why* it ended (cancelled / timed out), not
  // whatever error the work happened to throw on its way down.
  const onOuterAbort = () => {
    rejectCancelled?.(new CancelledError());
    controller.abort();
  };

  if (outerSignal) {
    if (outerSignal.aborted) throw new CancelledError();
    outerSignal.addEventListener('abort', onOuterAbort);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(label, ms));
      controller.abort();
    }, ms);
  });

  try {
    const work = fn(controller.signal);
    // The losing branch of the race may reject later; it has already been
    // reported once, so a second report as "unhandled" would be noise.
    work.catch(() => {});
    return await Promise.race([work, timeout, cancelled]);
  } finally {
    if (timer) clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Fires when no `touch()` arrives within `idleMs`. Used by the SSE reader so a
 * stream that stalls mid-message is killed, while a stream that is merely slow
 * but alive is left to finish.
 */
export class IdleWatchdog {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fired = false;

  constructor(
    private readonly idleMs: number,
    private readonly onIdle: (err: IdleTimeoutError) => void,
    private readonly label = 'stream',
  ) {}

  start(): void {
    this.touch();
  }

  touch(): void {
    if (this.fired) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.fired = true;
      this.onIdle(new IdleTimeoutError(this.label, this.idleMs));
    }, this.idleMs);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  get hasFired(): boolean {
    return this.fired;
  }
}

/** Wall-clock guard for the whole run (FR-1.4). */
export class Deadline {
  private readonly expiresAt: number;

  constructor(
    budgetMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.expiresAt = this.now() + budgetMs;
  }

  get remainingMs(): number {
    return Math.max(0, this.expiresAt - this.now());
  }

  get expired(): boolean {
    return this.remainingMs === 0;
  }

  /** Clamps a per-operation timeout so it can never outlive the run. */
  clamp(ms: number): number {
    return Math.max(1, Math.min(ms, this.remainingMs));
  }
}
