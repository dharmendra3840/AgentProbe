/**
 * Retry with exponential backoff and full jitter (PRD FR-3.2).
 *
 * Full jitter rather than the more common "exponential + small random" because
 * the failure mode we actually care about on mobile is correlated: a tower
 * hands back 503s to every device at once, and equal-delay retries stampede the
 * recovery. `delay = random(0, min(cap, base * 2^attempt))` decorrelates them.
 */

import { AgentError, CancelledError, toAgentError } from '../taxonomy';
import type { RetryPolicy } from '../types';

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 400,
  maxDelayMs: 8_000,
  maxRetryAfterMs: 60_000,
};

/** Used when a policy does not set `maxRetryAfterMs`. */
export const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;

/** The server-requested wait in ms, or undefined when it did not ask for one. */
function retryAfterMs(err: unknown): number | undefined {
  return err instanceof AgentError && err.retryAfterSec !== undefined
    ? err.retryAfterSec * 1000
    : undefined;
}

/**
 * True when the server asked for a longer wait than the policy will honour.
 * Retrying early is a guaranteed failure that also spends the rate limit, so
 * the caller stops instead.
 */
export function retryAfterTooLong(err: unknown, options: RetryPolicy): boolean {
  const requested = retryAfterMs(err);
  return requested !== undefined && requested > (options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS);
}

export interface BackoffOptions extends RetryPolicy {
  /** Injectable for tests; defaults to Math.random. */
  random?: () => number;
}

/**
 * @param attempt 1-based attempt number that just failed.
 * @returns delay in ms before the next attempt.
 */
export function computeBackoffMs(
  attempt: number,
  options: BackoffOptions,
): number {
  const random = options.random ?? Math.random;
  const exponential = options.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
  const capped = Math.min(options.maxDelayMs, exponential);
  return Math.floor(random() * capped);
}

/**
 * A `retry-after` header is a server instruction, not a suggestion — it wins
 * over our own backoff, in full. It is capped by `maxRetryAfterMs`, not by our
 * own 8s backoff cap: a gateway asking for 33s and getting 8s answers with
 * another 429, and the run burns every attempt failing on schedule.
 */
export function resolveDelayMs(
  attempt: number,
  err: unknown,
  options: BackoffOptions,
): number {
  const requested = retryAfterMs(err);
  if (requested !== undefined) {
    return Math.min(requested, options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS);
  }
  return computeBackoffMs(attempt, options);
}

export interface RetryContext {
  attempt: number;
  maxAttempts: number;
}

export interface WithRetryOptions extends BackoffOptions {
  /** Overrides the default "is this taxonomy retryable" decision. */
  shouldRetry?: (err: AgentError, attempt: number) => boolean;
  /** Called before sleeping, so the caller can record a `retry` span. */
  onRetry?: (err: AgentError, attempt: number, delayMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Backoff the user can interrupt. Delays run up to `maxDelayMs` (8s by
 * default); without this, pressing Stop during a backoff does nothing visible
 * until the timer expires — and a Stop button that takes eight seconds reads as
 * a hang.
 */
function sleepUnlessCancelled(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(new CancelledError());

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new CancelledError());
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function withRetry<T>(
  fn: (ctx: RetryContext) => Promise<T>,
  options: WithRetryOptions,
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  const shouldRetry =
    options.shouldRetry ?? ((err: AgentError) => err.retryable);

  let lastError: AgentError | undefined;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
    if (options.signal?.aborted) throw new CancelledError();
    try {
      return await fn({ attempt, maxAttempts: options.maxAttempts });
    } catch (err) {
      lastError = toAgentError(err);
      const isLastAttempt = attempt === options.maxAttempts;
      if (isLastAttempt || !shouldRetry(lastError, attempt) || retryAfterTooLong(lastError, options)) {
        throw lastError;
      }
      const delayMs = resolveDelayMs(attempt, lastError, options);
      options.onRetry?.(lastError, attempt, delayMs);
      await sleepUnlessCancelled(sleep, delayMs, options.signal);
    }
  }

  throw lastError ?? new AgentError('unknown', 'Retry exhausted with no error');
}
