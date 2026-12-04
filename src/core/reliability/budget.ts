/**
 * Cost ceiling (PRD FR-3.8).
 *
 * A looping agent is a billing incident, not just a bug. The guard checks
 * *before* dispatching the next model call, using the observed cost per
 * iteration to project the next one — checking only after the fact would let
 * the very call that blows the budget through.
 */

import { AgentError } from '../taxonomy';
import { BUDGET_FALLBACK_MODEL, computeCostUsd, isPriced } from '../pricing';
import type { ModelId, Usage } from '../types';

export class BudgetExceededError extends AgentError {
  constructor(spentUsd: number, capUsd: number) {
    super(
      'budget_exceeded',
      `Run stopped: projected spend $${spentUsd.toFixed(4)} exceeds cap $${capUsd.toFixed(4)}`,
    );
    this.name = 'BudgetExceededError';
  }
}

export class BudgetGuard {
  private spentUsd = 0;
  private calls = 0;
  private maxObservedCallUsd = 0;

  constructor(private readonly capUsd: number) {}

  /**
   * Records one call and returns its real cost (0 when unpriced). An unpriced
   * model is charged against the cap at {@link BUDGET_FALLBACK_MODEL}'s rates:
   * counting it as free would switch the cap off for exactly the runs whose
   * spend nobody can see.
   */
  record(model: ModelId, usage: Usage): number {
    const cost = computeCostUsd(model, usage);
    const charged = isPriced(model) ? cost : computeCostUsd(BUDGET_FALLBACK_MODEL, usage);
    this.spentUsd += charged;
    this.calls += 1;
    this.maxObservedCallUsd = Math.max(this.maxObservedCallUsd, charged);
    return cost;
  }

  get spent(): number {
    return this.spentUsd;
  }

  get cap(): number {
    return this.capUsd;
  }

  get remaining(): number {
    return Math.max(0, this.capUsd - this.spentUsd);
  }

  /**
   * Projected total if we allow one more call the size of the largest we have
   * seen so far. Before the first call there is nothing to extrapolate from, so
   * the first call is always allowed — a cap below the price of a single call
   * would otherwise make the agent unable to do anything at all.
   */
  projectedUsd(): number {
    return this.spentUsd + this.maxObservedCallUsd;
  }

  wouldExceed(): boolean {
    if (this.calls === 0) return false;
    return this.projectedUsd() > this.capUsd;
  }

  assertCanContinue(): void {
    if (this.wouldExceed()) {
      throw new BudgetExceededError(this.projectedUsd(), this.capUsd);
    }
  }
}
