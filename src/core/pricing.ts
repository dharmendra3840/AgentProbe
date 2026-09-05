/**
 * Cost accounting (PRD FR-2.3, FR-3.8).
 *
 * Rates are USD per million tokens, first-party Anthropic API pricing.
 * Cache reads bill at ~0.1x the input rate, cache writes at ~1.25x.
 */

import type { ModelId, Usage } from './types';

export interface ModelRates {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  contextWindow: number;
  label: string;
}

export const MODEL_RATES: Record<ModelId, ModelRates> = {
  'claude-opus-5': {
    input: 5.0,
    output: 25.0,
    contextWindow: 1_000_000,
    label: 'Opus 5',
  },
  'claude-sonnet-5': {
    input: 2.0,
    output: 10.0,
    contextWindow: 1_000_000,
    label: 'Sonnet 5',
  },
  'claude-haiku-4-5': {
    input: 1.0,
    output: 5.0,
    contextWindow: 200_000,
    label: 'Haiku 4.5',
  },
};

const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_MULTIPLIER = 1.25;
const PER_MILLION = 1_000_000;

export function computeCostUsd(model: ModelId, usage: Usage): number {
  const rates = MODEL_RATES[model];
  if (!rates) return 0;

  const uncachedInput = (usage.inputTokens / PER_MILLION) * rates.input;
  const cacheRead =
    (usage.cacheReadInputTokens / PER_MILLION) * rates.input * CACHE_READ_MULTIPLIER;
  const cacheWrite =
    (usage.cacheCreationInputTokens / PER_MILLION) *
    rates.input *
    CACHE_WRITE_MULTIPLIER;
  const output = (usage.outputTokens / PER_MILLION) * rates.output;

  return uncachedInput + cacheRead + cacheWrite + output;
}

export const emptyUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens:
      a.cacheCreationInputTokens + b.cacheCreationInputTokens,
  };
}

/**
 * Cache hit rate across a run. A rate of 0 over repeated identical prefixes
 * means something volatile leaked into the cached prefix (FR-3.9).
 */
export function cacheHitRate(usage: Usage): number {
  const total = usage.inputTokens + usage.cacheReadInputTokens;
  if (total === 0) return 0;
  return usage.cacheReadInputTokens / total;
}

export function formatUsd(value: number): string {
  if (value === 0) return '$0.0000';
  if (value < 0.0001) return '<$0.0001';
  return `$${value.toFixed(4)}`;
}
