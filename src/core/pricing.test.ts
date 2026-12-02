import { describe, expect, it } from 'vitest';

import {
  CURRENT_MODELS,
  MODEL_RATES,
  cacheHitRate,
  computeCostUsd,
  formatUsd,
  supportsAdaptiveThinking,
} from './pricing';
import type { Usage } from './types';

const usage = (patch: Partial<Usage>): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  ...patch,
});

const MILLION = 1_000_000;

describe('computeCostUsd', () => {
  it('prices input and output at the model rate', () => {
    expect(computeCostUsd('claude-opus-5-5', usage({ inputTokens: MILLION }))).toBeCloseTo(4);
    expect(computeCostUsd('claude-opus-5-5', usage({ outputTokens: MILLION }))).toBeCloseTo(20);
    expect(computeCostUsd('claude-sonnet-5-5', usage({ outputTokens: MILLION }))).toBeCloseTo(10);
  });

  it('uses the published cache-read rate where a model has one', () => {
    // Opus 5.5 lists cache reads at $0.20/MTok — half the old 0.1x rule.
    expect(computeCostUsd('claude-opus-5-5', usage({ cacheReadInputTokens: MILLION }))).toBeCloseTo(0.2);
    // Older models keep the 0.1x rule.
    expect(computeCostUsd('claude-opus-5', usage({ cacheReadInputTokens: MILLION }))).toBeCloseTo(0.5);
  });

  it('bills cache writes at 1.25x input', () => {
    expect(
      computeCostUsd('claude-sonnet-5-5', usage({ cacheCreationInputTokens: MILLION })),
    ).toBeCloseTo(2.5);
  });

  it('switches Haiku 5.5 to its long-context rates past 100K prompt tokens', () => {
    const short = computeCostUsd('claude-haiku-5-5', usage({ inputTokens: 100_000, outputTokens: 1_000 }));
    expect(short).toBeCloseTo(0.1 * 0.1 + 0.001 * 0.5);

    // Cached tokens count toward the threshold: it is the prompt size that
    // decides the tier, not how much of it was billed as uncached.
    const long = computeCostUsd(
      'claude-haiku-5-5',
      usage({ inputTokens: 50_000, cacheReadInputTokens: 60_000, outputTokens: 1_000 }),
    );
    expect(long).toBeCloseTo(0.05 * 0.5 + 0.06 * 0.5 * 0.1 + 0.001 * 2.5);
  });

  it('prices an unknown model at zero rather than throwing', () => {
    expect(computeCostUsd('not-a-model' as never, usage({ inputTokens: MILLION }))).toBe(0);
  });
});

describe('model catalogue', () => {
  it('offers the current generation, most capable first', () => {
    expect(CURRENT_MODELS).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    const prices = CURRENT_MODELS.map((model) => MODEL_RATES[model].input);
    expect([...prices].sort((a, b) => b - a)).toEqual(prices);
  });

  it('knows which models take adaptive thinking and effort', () => {
    for (const model of CURRENT_MODELS) expect(supportsAdaptiveThinking(model)).toBe(true);
    expect(supportsAdaptiveThinking('claude-haiku-4-5')).toBe(false);
  });
});

describe('formatting helpers', () => {
  it('formats small costs without rounding them to zero', () => {
    expect(formatUsd(0)).toBe('$0.0000');
    expect(formatUsd(0.00004)).toBe('<$0.0001');
    expect(formatUsd(0.0123)).toBe('$0.0123');
  });

  it('computes the cache hit rate over all prompt tokens', () => {
    expect(cacheHitRate(usage({ inputTokens: 25, cacheReadInputTokens: 75 }))).toBe(0.75);
    expect(cacheHitRate(usage({}))).toBe(0);
  });
});
