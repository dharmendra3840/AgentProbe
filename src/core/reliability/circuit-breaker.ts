/**
 * Per-tool circuit breaker (PRD FR-3.3).
 *
 * Retries alone make a sick dependency worse: three attempts per call against a
 * tool that is down turns one failure into three, and the run still fails —
 * just 30 seconds later. The breaker converts a slow, repeated failure into a
 * fast, explicit one, which is the difference between an agent that reports
 * "weather is unavailable" and an agent that hangs.
 *
 * CLOSED --3 consecutive failures--> OPEN --cooldown--> HALF_OPEN
 *   ^                                                      |
 *   +------ probe succeeds ------------------------+-------+
 *                                                  |
 *                            probe fails -> OPEN (cooldown restarts)
 */

import { AgentError } from '../taxonomy';
import type { BreakerState } from '../types';

export type { BreakerState };

export interface BreakerOptions {
  failureThreshold: number;
  cooldownMs: number;
  now?: () => number;
}

export const DEFAULT_BREAKER_OPTIONS: BreakerOptions = {
  failureThreshold: 3,
  cooldownMs: 30_000,
};

export interface BreakerSnapshot {
  name: string;
  state: BreakerState;
  consecutiveFailures: number;
  openedAt: number | null;
  /** ms until the breaker will allow a probe; 0 when it already allows calls. */
  cooldownRemainingMs: number;
}

export class CircuitOpenError extends AgentError {
  constructor(name: string, remainingMs: number) {
    super(
      'tool_error',
      `Circuit open for "${name}" — ${Math.ceil(remainingMs / 1000)}s until retry`,
    );
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private readonly now: () => number;

  constructor(
    readonly name: string,
    private readonly options: BreakerOptions = DEFAULT_BREAKER_OPTIONS,
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Transitions OPEN -> HALF_OPEN once the cooldown has elapsed. */
  private refresh(): void {
    if (this.state !== 'OPEN' || this.openedAt === null) return;
    if (this.now() - this.openedAt >= this.options.cooldownMs) {
      this.state = 'HALF_OPEN';
    }
  }

  canExecute(): boolean {
    this.refresh();
    return this.state !== 'OPEN';
  }

  cooldownRemainingMs(): number {
    this.refresh();
    if (this.state !== 'OPEN' || this.openedAt === null) return 0;
    return Math.max(0, this.options.cooldownMs - (this.now() - this.openedAt));
  }

  recordSuccess(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    this.refresh();
    // A failed HALF_OPEN probe means the dependency is still sick: reopen
    // immediately and restart the cooldown rather than counting to threshold.
    if (this.state === 'HALF_OPEN') {
      this.trip();
      return;
    }
    this.consecutiveFailures += 1;
    // Already open: a call that started before the trip has failed late. It
    // must not restart the cooldown, or parallel calls would stretch it.
    if (this.state === 'OPEN') return;
    if (this.consecutiveFailures >= this.options.failureThreshold) {
      this.trip();
    }
  }

  private trip(): void {
    this.state = 'OPEN';
    this.openedAt = this.now();
  }

  reset(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  snapshot(): BreakerSnapshot {
    this.refresh();
    return {
      name: this.name,
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt,
      cooldownRemainingMs: this.cooldownRemainingMs(),
    };
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canExecute()) {
      throw new CircuitOpenError(this.name, this.cooldownRemainingMs());
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }
}

/** One breaker per tool name, created on first use. */
export class BreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly options: BreakerOptions = DEFAULT_BREAKER_OPTIONS) {}

  get(name: string): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(name, this.options);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  snapshots(): BreakerSnapshot[] {
    return [...this.breakers.values()].map((breaker) => breaker.snapshot());
  }

  resetAll(): void {
    for (const breaker of this.breakers.values()) breaker.reset();
  }
}
