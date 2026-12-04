/**
 * Failure taxonomy (PRD FR-6.3, Appendix B).
 *
 * Every failure in the system is forced into one of nine buckets. The point is
 * not tidiness: an error that cannot be classified cannot be given a recovery
 * policy, so `unknown` is treated as a defect in this file rather than a
 * property of the world. The dashboard flags an unknown rate above 5%.
 */

import type { ErrorClass } from './types';

export const ERROR_CLASSES: ErrorClass[] = [
  'network',
  'timeout',
  'rate_limit',
  'schema_violation',
  'tool_error',
  'loop_limit',
  'budget_exceeded',
  'refusal',
  'unknown',
];

/** Failures worth retrying. The rest are terminal by design. */
const RETRYABLE: ReadonlySet<ErrorClass> = new Set<ErrorClass>([
  'network',
  'timeout',
  'rate_limit',
]);

export function isRetryable(taxonomy: ErrorClass): boolean {
  return RETRYABLE.has(taxonomy);
}

export class AgentError extends Error {
  readonly taxonomy: ErrorClass;
  readonly status?: number;
  /** Seconds, parsed from a `retry-after` header when the server sent one. */
  readonly retryAfterSec?: number;
  readonly cause?: unknown;

  constructor(
    taxonomy: ErrorClass,
    message: string,
    options: { status?: number; retryAfterSec?: number; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'AgentError';
    this.taxonomy = taxonomy;
    this.status = options.status;
    this.retryAfterSec = options.retryAfterSec;
    this.cause = options.cause;
  }

  get retryable(): boolean {
    return isRetryable(this.taxonomy);
  }
}

/**
 * User-initiated cancellation (FR-1.5). Not a failure: it carries the `unknown`
 * taxonomy but is never retried and closes the run as `cancelled`, not `failed`.
 */
export class CancelledError extends AgentError {
  constructor(message = 'Run cancelled') {
    super('unknown', message);
    this.name = 'CancelledError';
  }

  override get retryable(): boolean {
    return false;
  }
}

export const isCancellation = (err: unknown): err is CancelledError =>
  err instanceof CancelledError;

/** HTTP status -> taxonomy. Used by the transport layer. */
export function classifyStatus(status: number): ErrorClass {
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'network';
  return 'unknown';
}

/**
 * Phrases a provider uses when its content filter blocks a prompt before the
 * model runs. Claude reports a refusal as a stop reason; gateways in front of
 * other models answer with a 4xx instead, and that is the same outcome.
 */
const CONTENT_FILTER_HINTS = ['content_filter', 'content policy', 'content_policy'];

/**
 * HTTP failure -> taxonomy, reading the body as well as the status: a 400
 * that says the prompt was filtered is a refusal, not an unknown failure.
 */
export function classifyResponse(status: number, body: string): ErrorClass {
  const text = body.toLowerCase();
  if (status >= 400 && status < 500 && status !== 429 && status !== 408) {
    if (CONTENT_FILTER_HINTS.some((hint) => text.includes(hint))) return 'refusal';
  }
  return classifyStatus(status);
}

const NETWORK_HINTS = [
  'network request failed',
  'fetch failed',
  'econnreset',
  'econnrefused',
  'enotfound',
  'socket hang up',
  'failed to fetch',
  'offline',
];

const TIMEOUT_HINTS = ['timeout', 'timed out', 'aborted due to idle'];

/**
 * Last-resort classifier for errors that arrive without structure (a throw from
 * inside a tool, a platform-level fetch rejection). Anything already carrying a
 * taxonomy passes through untouched.
 */
export function classifyError(err: unknown): ErrorClass {
  if (err instanceof AgentError) return err.taxonomy;

  const message = (
    err instanceof Error ? err.message : String(err ?? '')
  ).toLowerCase();

  if (TIMEOUT_HINTS.some((hint) => message.includes(hint))) return 'timeout';
  if (NETWORK_HINTS.some((hint) => message.includes(hint))) return 'network';
  if (message.includes('rate limit') || message.includes('429')) {
    return 'rate_limit';
  }
  return 'unknown';
}

export function toAgentError(err: unknown, fallbackMessage = 'Unknown failure'): AgentError {
  if (err instanceof AgentError) return err;
  const message = err instanceof Error ? err.message : String(err ?? fallbackMessage);
  return new AgentError(classifyError(err), message, { cause: err });
}

export function emptyErrorCounts(): Record<ErrorClass, number> {
  return {
    network: 0,
    timeout: 0,
    rate_limit: 0,
    schema_violation: 0,
    tool_error: 0,
    loop_limit: 0,
    budget_exceeded: 0,
    refusal: 0,
    unknown: 0,
  };
}

/** Human-readable label for the dashboard's taxonomy chart. */
export const ERROR_LABELS: Record<ErrorClass, string> = {
  network: 'Network',
  timeout: 'Timeout',
  rate_limit: 'Rate limit',
  schema_violation: 'Schema violation',
  tool_error: 'Tool error',
  loop_limit: 'Loop limit',
  budget_exceeded: 'Budget exceeded',
  refusal: 'Refusal',
  unknown: 'Unclassified',
};
