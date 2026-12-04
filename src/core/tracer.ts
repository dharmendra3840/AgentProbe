/**
 * The Tracer (PRD section 7).
 *
 * Deliberately NOT a logger. The agent loop emits span events and the Tracer is
 * the single consumer that knows how to store them, which is why the UI, the
 * eval harness, and the JSON export all read the same structure — and why the
 * headless CI runner can reconstruct a complete run with no UI involved.
 */

import { newSpanId } from './ids';
import { addUsage, computeCostUsd, emptyUsage, isPriced } from './pricing';
import { toAgentError } from './taxonomy';
import type {
  ModelId,
  Run,
  RunStatus,
  Span,
  SpanType,
  StopReason,
  Usage,
  BreakerMark,
} from './types';

export interface StartSpanOptions {
  type: SpanType;
  name: string;
  parentId?: string | null;
  attempt?: number;
  model?: ModelId;
  request?: unknown;
  chaosInjected?: string | null;
}

export interface EndSpanOptions {
  status?: 'ok' | 'error' | 'aborted';
  response?: unknown;
  usage?: Usage;
  model?: ModelId;
  error?: unknown;
  chaosInjected?: string | null;
  breaker?: BreakerMark;
}

export interface SpanHandle {
  readonly id: string;
  end(options?: EndSpanOptions): Span;
  /** Records the chaos injector that fired on this span (FR-5.4). */
  markChaos(injectorId: string): void;
  child(options: Omit<StartSpanOptions, 'parentId'>): SpanHandle;
}

export interface TracerInit {
  runId: string;
  agentId: string;
  agentVersion: number;
  input: string;
  chaosProfileId?: string | null;
  /** The run this one replays, if it is a replay. */
  replayOf?: string;
  status?: RunStatus;
  /** Injectable clock so tests can assert on span geometry deterministically. */
  now?: () => number;
}

export class Tracer {
  private readonly spans: Span[] = [];
  private readonly listeners = new Set<(run: Run) => void>();
  private readonly now: () => number;
  private readonly runId: string;
  private readonly agentId: string;
  private readonly agentVersion: number;
  private readonly input: string;
  private readonly chaosProfileId: string | null;
  private readonly replayOf: string | undefined;
  private readonly startedAt: number;

  private status: RunStatus;
  private stopReason: StopReason | undefined;
  private refusalCategory: string | null | undefined;
  private output = '';
  private iterations = 0;
  private endedAt: number | null = null;

  constructor(init: TracerInit) {
    this.now = init.now ?? (() => Date.now());
    this.runId = init.runId;
    this.agentId = init.agentId;
    this.agentVersion = init.agentVersion;
    this.input = init.input;
    this.chaosProfileId = init.chaosProfileId ?? null;
    this.replayOf = init.replayOf;
    this.status = init.status ?? 'running';
    this.startedAt = this.now();
  }

  // -- spans ---------------------------------------------------------------

  startSpan(options: StartSpanOptions): SpanHandle {
    const span: Span = {
      id: newSpanId(),
      runId: this.runId,
      parentId: options.parentId ?? null,
      type: options.type,
      name: options.name,
      startedAt: this.now(),
      endedAt: null,
      status: 'running',
      attempt: options.attempt ?? 1,
      model: options.model,
      request: options.request,
      chaosInjected: options.chaosInjected ?? null,
    };
    this.spans.push(span);
    this.emit();
    return this.handleFor(span);
  }

  private handleFor(span: Span): SpanHandle {
    return {
      id: span.id,
      end: (options: EndSpanOptions = {}) => this.endSpan(span.id, options),
      markChaos: (injectorId: string) => {
        span.chaosInjected = injectorId;
        this.emit();
      },
      child: (options) =>
        this.startSpan({ ...options, parentId: span.id }),
    };
  }

  private endSpan(spanId: string, options: EndSpanOptions): Span {
    const span = this.spans.find((candidate) => candidate.id === spanId);
    if (!span) {
      throw new Error(`Tracer.endSpan: unknown span ${spanId}`);
    }
    if (span.endedAt !== null) return span;

    span.endedAt = this.now();
    span.response = options.response ?? span.response;
    span.usage = options.usage ?? span.usage;
    span.model = options.model ?? span.model;
    if (options.chaosInjected !== undefined) {
      span.chaosInjected = options.chaosInjected;
    }
    if (options.breaker) span.breaker = options.breaker;

    if (options.error) {
      const agentError = toAgentError(options.error);
      span.status = options.status ?? 'error';
      span.error = {
        taxonomy: agentError.taxonomy,
        message: agentError.message,
        retryable: agentError.retryable,
      };
    } else {
      span.status = options.status ?? 'ok';
    }

    if (span.usage && span.model) {
      span.costUsd = computeCostUsd(span.model, span.usage);
      // Decided here, once, from the rates in force for this call — not
      // re-derived by a screen later, when the registered rates may differ.
      if (!isPriced(span.model)) span.unpriced = true;
    }

    this.emit();
    return span;
  }

  /** Convenience wrapper: starts a span, ends it correctly on both paths. */
  async withSpan<T>(
    options: StartSpanOptions,
    fn: (span: SpanHandle) => Promise<T>,
  ): Promise<T> {
    const span = this.startSpan(options);
    try {
      const result = await fn(span);
      span.end({ status: 'ok' });
      return result;
    } catch (err) {
      span.end({ error: err });
      throw err;
    }
  }

  // -- run state -----------------------------------------------------------

  setOutput(text: string): void {
    this.output = text;
    this.emit();
  }

  appendOutput(chunk: string): void {
    this.output += chunk;
    this.emit();
  }

  incrementIterations(): number {
    this.iterations += 1;
    this.emit();
    return this.iterations;
  }

  finish(
    status: RunStatus,
    details: {
      stopReason?: StopReason;
      refusalCategory?: string | null;
      output?: string;
    } = {},
  ): Run {
    // Any span still open when the run ends was cut short, not completed.
    for (const span of this.spans) {
      if (span.endedAt === null) {
        span.endedAt = this.now();
        span.status = 'aborted';
      }
    }
    this.status = status;
    this.endedAt = this.now();
    if (details.stopReason) this.stopReason = details.stopReason;
    if (details.refusalCategory !== undefined) {
      this.refusalCategory = details.refusalCategory;
    }
    if (details.output !== undefined) this.output = details.output;
    this.emit();
    return this.snapshot();
  }

  snapshot(): Run {
    const endedAt = this.endedAt;
    return {
      id: this.runId,
      agentId: this.agentId,
      agentVersion: this.agentVersion,
      input: this.input,
      output: this.output,
      status: this.status,
      stopReason: this.stopReason,
      refusalCategory: this.refusalCategory,
      startedAt: this.startedAt,
      endedAt,
      durationMs: (endedAt ?? this.now()) - this.startedAt,
      iterations: this.iterations,
      totalCostUsd: this.totalCostUsd(),
      ...(this.spans.some((span) => span.unpriced) ? { unpriced: true } : {}),
      chaosProfileId: this.chaosProfileId,
      ...(this.replayOf ? { replayOf: this.replayOf } : {}),
      spans: this.spans.map((span) => ({ ...span })),
    };
  }

  totalCostUsd(): number {
    return this.spans.reduce((sum, span) => sum + (span.costUsd ?? 0), 0);
  }

  totalUsage(): Usage {
    return this.spans.reduce(
      (acc, span) => (span.usage ? addUsage(acc, span.usage) : acc),
      emptyUsage(),
    );
  }

  // -- subscription --------------------------------------------------------

  subscribe(listener: (run: Run) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
