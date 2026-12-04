/**
 * Domain model for AgentProbe. See PRD.md section 8.
 *
 * Everything under `src/core` is deliberately free of React Native imports so
 * the agent loop, reliability layer, and eval harness can run headlessly in CI
 * (see `npm run eval:ci`) against the mock model server.
 */

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * The first three are the current generation and the only ones offered in
 * Settings. The older three stay valid so traces recorded or imported from an
 * earlier build still price and label correctly.
 */
export type ModelId =
  | 'claude-opus-5-5'
  | 'claude-sonnet-5-5'
  | 'claude-haiku-5-5'
  | 'claude-opus-5'
  | 'claude-sonnet-5'
  | 'claude-haiku-4-5';

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// ---------------------------------------------------------------------------
// Spans & traces
// ---------------------------------------------------------------------------

export type SpanType =
  | 'llm_call'
  | 'tool_call'
  | 'validation'
  | 'retry'
  | 'fallback'
  | 'chaos'
  | 'error'
  | 'judge';

export type SpanStatus = 'running' | 'ok' | 'error' | 'aborted';

/** Circuit breaker states (FR-3.3). */
export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/**
 * What the tool's breaker did on this call:
 * - tripped: this failure opened it (three in a row, or a failed probe)
 * - blocked: it was open, so the tool was never called
 * - recovered: this call was the probe after a cooldown, and it succeeded
 */
export type BreakerEvent = 'tripped' | 'blocked' | 'recovered';

/** The tool's breaker as this call left it. Stamped on tool_call spans. */
export interface BreakerMark {
  state: BreakerState;
  /** Consecutive failures counted so far (resets on success). */
  failures: number;
  event?: BreakerEvent;
}

/**
 * Fixed failure taxonomy (PRD Appendix B). Every error must land in one of
 * these buckets; an `unknown` rate above 5% means the taxonomy is incomplete
 * and is surfaced as a warning on the dashboard.
 */
export type ErrorClass =
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'schema_violation'
  | 'tool_error'
  | 'loop_limit'
  | 'budget_exceeded'
  | 'refusal'
  | 'unknown';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export interface SpanError {
  taxonomy: ErrorClass;
  message: string;
  retryable: boolean;
}

export interface Span {
  id: string;
  runId: string;
  parentId: string | null;
  type: SpanType;
  /** 'messages.create' | 'getWeather' | 'breaker:getWeather' | ... */
  name: string;
  startedAt: number;
  endedAt: number | null;
  status: SpanStatus;
  /** 1-based. attempt > 1 means this span is a retry of a previous one. */
  attempt: number;
  model?: ModelId;
  usage?: Usage;
  costUsd?: number;
  /** The model has no known price, so costUsd (0) is not its cost. */
  unpriced?: boolean;
  /** Which chaos injector fired on this span, if any. */
  chaosInjected?: string | null;
  /** Tool calls only: the per-tool circuit breaker after this call (FR-3.3). */
  breaker?: BreakerMark;
  request?: unknown;
  response?: unknown;
  error?: SpanError;
}

export type RunStatus =
  | 'queued'
  | 'running'
  | 'ok'
  | 'failed'
  | 'aborted'
  | 'cancelled';

export type StopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'tool_use'
  | 'refusal'
  | 'pause_turn';

export interface Run {
  id: string;
  agentId: string;
  agentVersion: number;
  input: string;
  /** Final assistant text, assembled across all iterations. */
  output: string;
  status: RunStatus;
  stopReason?: StopReason;
  /** Populated when stopReason === 'refusal'. */
  refusalCategory?: string | null;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  iterations: number;
  totalCostUsd: number;
  /** Some model call in the run has no known price; totalCostUsd leaves it out. */
  unpriced?: boolean;
  chaosProfileId: string | null;
  /** Set on a replay (FR-2.6): the id of the run it re-ran. */
  replayOf?: string;
  spans: Span[];
}

// ---------------------------------------------------------------------------
// Agent config
// ---------------------------------------------------------------------------

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  /** Cap on our own backoff. */
  maxDelayMs: number;
  /**
   * Longest server-requested wait (`retry-after`) that is honoured. A longer
   * one ends the retries at once: retrying sooner than told only earns another
   * 429, and waiting longer would wedge the run. Default 60s.
   */
  maxRetryAfterMs?: number;
}

export interface AgentConfig {
  id: string;
  version: number;
  name: string;
  systemPrompt: string;
  model: ModelId;
  effort: EffortLevel;
  /** Ordered fallback ladder, tried after the primary model exhausts retries. */
  fallbackModels: ModelId[];
  toolNames: string[];
  maxIterations: number;
  maxRunMs: number;
  toolTimeoutMs: number;
  /** Idle-gap watchdog: kills a stream that stops emitting, not a slow stream. */
  streamIdleTimeoutMs: number;
  maxCostUsd: number;
  retry: RetryPolicy;
}

// ---------------------------------------------------------------------------
// Message shapes (mirrors the Anthropic Messages API wire format)
// ---------------------------------------------------------------------------

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
  /**
   * Opaque integrity token the API issues with every thinking block. It has to
   * travel back unchanged on the next request — a thinking block replayed
   * without it is rejected with a 400, which ends a tool loop on turn two.
   */
  signature?: string;
}

/** Thinking the API withheld; replayed verbatim, never read. */
export interface RedactedThinkingBlock {
  type: 'redacted_thinking';
  data: string;
}

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | RedactedThinkingBlock
  | ToolUseBlock
  | ToolResultBlock;

export interface Message {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

/** What the transport layer returns for one completed model turn. */
export interface ModelTurn {
  model: ModelId;
  content: ContentBlock[];
  stopReason: StopReason;
  stopDetails?: { type: 'refusal'; category: string | null; explanation?: string } | null;
  usage: Usage;
}

// ---------------------------------------------------------------------------
// Chaos
// ---------------------------------------------------------------------------

export type InjectorId =
  | 'offline'
  | 'slow-3g'
  | 'http-500'
  | 'http-429'
  | 'stream-truncate'
  | 'malformed-tool-args'
  | 'tool-timeout'
  | 'empty-tool-result';

export interface InjectorConfig {
  id: InjectorId;
  enabled: boolean;
  /** 0..1 chance of firing on any eligible operation. */
  probability: number;
}

export interface ChaosProfile {
  id: string;
  name: string;
  injectors: InjectorConfig[];
}

// ---------------------------------------------------------------------------
// Evals
// ---------------------------------------------------------------------------

export type Assertion =
  | { type: 'contains'; value: string; caseSensitive?: boolean }
  | { type: 'notContains'; value: string; caseSensitive?: boolean }
  | { type: 'regex'; pattern: string; flags?: string }
  | { type: 'toolCalled'; name: string }
  | { type: 'toolNotCalled'; name: string }
  | { type: 'toolCallOrder'; names: string[] }
  | { type: 'maxLatencyMs'; value: number }
  | { type: 'maxCostUsd'; value: number }
  | { type: 'maxIterations'; value: number }
  | { type: 'statusIs'; value: RunStatus }
  | { type: 'stopReasonIs'; value: StopReason }
  /** At least one span failed with this class — asserts *how* a run failed. */
  | { type: 'errorTaxonomyIs'; value: ErrorClass }
  | { type: 'jsonPath'; path: string; expected: unknown }
  | { type: 'llmJudge'; rubric: string; threshold?: number };

export interface AssertionResult {
  assertion: Assertion;
  pass: boolean;
  detail: string;
}

export interface EvalCase {
  id: string;
  input: string;
  tags: string[];
  assertions: Assertion[];
  /** Optional per-case chaos override, e.g. the `offline` cases. */
  chaosProfileId?: string;
}

export interface EvalSuite {
  id: string;
  name: string;
  /** Repetitions per case. >= 3 is what makes flake detection possible. */
  repetitions: number;
  cases: EvalCase[];
}

export type CaseVerdict = 'PASS' | 'FAIL' | 'FLAKY';

export interface CaseResult {
  caseId: string;
  tags: string[];
  runs: Run[];
  assertionResults: AssertionResult[][];
  passCount: number;
  repetitions: number;
  verdict: CaseVerdict;
  /** Distinct assertion descriptions that failed at least once. */
  failedAssertions: string[];
}

export type DiffVerdict = 'PASS' | 'FAIL' | 'NEW' | 'FIXED' | 'REGRESSED';

export interface SuiteResult {
  id: string;
  suiteId: string;
  suiteName: string;
  startedAt: number;
  endedAt: number;
  chaosProfileId: string | null;
  passRate: number;
  flakeRate: number;
  /** Only meaningful when chaos was active; null otherwise. */
  resilienceScore: number | null;
  /** The injectors that could fire during the run (set whenever chaos was on). */
  chaosInjectors?: InjectorConfig[];
  /** Spend on llmJudge calls, kept apart from the agent's `totalCostUsd` (FR-4.3). */
  judgeCostUsd?: number;
  /** Some judge call had no known price; judgeCostUsd leaves it out. */
  judgeUnpriced?: boolean;
  p50Ms: number;
  p95Ms: number;
  meanCostUsd: number;
  totalCostUsd: number;
  /** Some run had an unpriced model call; the cost figures leave it out. */
  unpriced?: boolean;
  cases: CaseResult[];
  baselineDiff?: Record<string, DiffVerdict>;
  errorCounts: Record<ErrorClass, number>;
}
