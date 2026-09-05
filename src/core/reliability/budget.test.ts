import { describe, expect, it } from 'vitest';

import type { Usage } from '../types';
import { BudgetExceededError, BudgetGuard } from './budget';

const usage = (input: number, output: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});

describe('BudgetGuard', () => {
  it('always allows the first call, even under a tiny cap', () => {
    const guard = new BudgetGuard(0.000001);
    // Nothing has been observed yet, so there is nothing to extrapolate from.
    // Blocking here would make the agent unable to do anything at all.
    expect(() => guard.assertCanContinue()).not.toThrow();
  });

  it('accumulates spend across calls', () => {
    const guard = new BudgetGuard(1);
    guard.record('claude-opus-5', usage(1_000_000, 0)); // $5.00
    expect(guard.spent).toBeCloseTo(5, 5);
  });

  it('projects the next call from the largest one seen so far', () => {
    const guard = new BudgetGuard(100);
    guard.record('claude-opus-5', usage(200_000, 0)); // $1.00
    guard.record('claude-opus-5', usage(1_000_000, 0)); // $5.00
    // spent $6, largest single call $5 -> projected $11
    expect(guard.projectedUsd()).toBeCloseTo(11, 5);
  });

  it('blocks before the call that would exceed the cap, not after', () => {
    const guard = new BudgetGuard(8);
    guard.record('claude-opus-5', usage(1_000_000, 0)); // $5.00 spent
    // Projected $10 > $8: refuse now. Checking only after the fact would let
    // the very call that blows the budget through.
    expect(guard.wouldExceed()).toBe(true);
    expect(() => guard.assertCanContinue()).toThrow(BudgetExceededError);
  });

  it('classifies the failure as budget_exceeded', () => {
    const guard = new BudgetGuard(1);
    guard.record('claude-opus-5', usage(1_000_000, 0));
    try {
      guard.assertCanContinue();
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toMatchObject({ taxonomy: 'budget_exceeded' });
    }
  });

  it('keeps going while there is room', () => {
    const guard = new BudgetGuard(50);
    guard.record('claude-sonnet-5', usage(1_000_000, 0)); // $2.00
    expect(guard.wouldExceed()).toBe(false);
    expect(guard.remaining).toBeCloseTo(48, 5);
  });

  it('prices the same usage differently per model', () => {
    const opus = new BudgetGuard(100);
    const haiku = new BudgetGuard(100);
    opus.record('claude-opus-5', usage(1_000_000, 0));
    haiku.record('claude-haiku-4-5', usage(1_000_000, 0));
    expect(opus.spent).toBeCloseTo(5, 5);
    expect(haiku.spent).toBeCloseTo(1, 5);
  });
});
