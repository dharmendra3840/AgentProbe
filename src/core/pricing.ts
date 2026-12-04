/**
 * Cost accounting (PRD FR-2.3, FR-3.8).
 *
 * Rates are USD per million tokens, first-party Anthropic API pricing.
 * Cache writes bill at 1.25x the input rate. Cache reads default to 0.1x, but
 * the current generation lists its own (lower) cache-read rate, used instead.
 */

import type { ModelId, Usage } from './types';
import type { UpstreamModel } from './upstream';

export interface ModelRates {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  contextWindow: number;
  label: string;
  /**
   * Whether the model accepts `thinking: { type: "adaptive" }` and
   * `output_config.effort`. Haiku 4.5 predates both and answers a request
   * carrying either with a 400 — which matters most on the fallback ladder,
   * where it is the last rung and the one tried during an outage.
   */
  adaptiveThinking: boolean;
  /** USD per 1M cache-read tokens, where the model publishes its own rate. */
  cacheRead?: number;
  /**
   * Higher rates once a prompt passes `threshold` input tokens. Haiku 5.5 is
   * priced this way; ignoring it would under-report long-context runs 5x.
   */
  longContext?: { threshold: number; input: number; output: number };
}

export const MODEL_RATES: Record<ModelId, ModelRates> = {
  'claude-opus-5-5': {
    input: 4.0,
    output: 20.0,
    cacheRead: 0.2,
    contextWindow: 1_000_000,
    label: 'Opus 5.5',
    adaptiveThinking: true,
  },
  'claude-sonnet-5-5': {
    input: 2.0,
    output: 10.0,
    cacheRead: 0.1,
    contextWindow: 1_000_000,
    label: 'Sonnet 5.5',
    adaptiveThinking: true,
  },
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    longContext: { threshold: 100_000, input: 0.5, output: 2.5 },
    contextWindow: 1_000_000,
    label: 'Haiku 5.5',
    adaptiveThinking: true,
  },
  'claude-opus-5': {
    input: 5.0,
    output: 25.0,
    contextWindow: 1_000_000,
    label: 'Opus 5',
    adaptiveThinking: true,
  },
  'claude-sonnet-5': {
    input: 2.0,
    output: 10.0,
    contextWindow: 1_000_000,
    label: 'Sonnet 5',
    adaptiveThinking: true,
  },
  'claude-haiku-4-5': {
    input: 1.0,
    output: 5.0,
    contextWindow: 200_000,
    label: 'Haiku 4.5',
    adaptiveThinking: false,
  },
};

/**
 * The models offered in Settings, ordered most to least capable. The fallback
 * ladder only ever walks down this list.
 */
export const CURRENT_MODELS: ModelId[] = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

/**
 * Rates for a model the proxy runs instead of Claude, registered from its
 * /health answer. Only models with a price the operator set are here; any
 * other model id is unpriced.
 */
const upstreamRates = new Map<string, ModelRates>();

export function registerUpstreamModel(upstream: UpstreamModel | null): void {
  upstreamRates.clear();
  if (!upstream?.pricing) return;
  upstreamRates.set(upstream.model, {
    input: upstream.pricing.input,
    output: upstream.pricing.output,
    // Not reported by the proxy; nothing reads it for a non-Claude model.
    contextWindow: 0,
    label: upstream.model,
    adaptiveThinking: false,
  });
}

export function ratesFor(model: string): ModelRates | undefined {
  return MODEL_RATES[model as ModelId] ?? upstreamRates.get(model);
}

/**
 * Whether a cost for this model is a real figure. An unpriced model's cost is
 * not $0, it is unknown, and is shown that way.
 */
export function isPriced(model: string): boolean {
  return ratesFor(model) !== undefined;
}

/**
 * The rates the budget guard charges an unpriced model: the dearest Claude
 * model's. Its true price is unknown, and the cap exists to stop a runaway
 * loop; charging too much trips it early, charging nothing never trips it.
 */
export const BUDGET_FALLBACK_MODEL: ModelId = 'claude-opus-5';

export function supportsAdaptiveThinking(model: ModelId): boolean {
  return ratesFor(model)?.adaptiveThinking ?? false;
}

const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_MULTIPLIER = 1.25;
const PER_MILLION = 1_000_000;

/** USD for one call. 0 for an unpriced model: check {@link isPriced} first. */
export function computeCostUsd(model: ModelId, usage: Usage): number {
  const rates = ratesFor(model);
  if (!rates) return 0;

  const promptTokens =
    usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
  const long = rates.longContext && promptTokens > rates.longContext.threshold;
  const inputRate = long ? rates.longContext!.input : rates.input;
  const outputRate = long ? rates.longContext!.output : rates.output;
  const cacheReadRate =
    !long && rates.cacheRead !== undefined ? rates.cacheRead : inputRate * CACHE_READ_MULTIPLIER;

  const uncachedInput = (usage.inputTokens / PER_MILLION) * inputRate;
  const cacheRead = (usage.cacheReadInputTokens / PER_MILLION) * cacheReadRate;
  const cacheWrite =
    (usage.cacheCreationInputTokens / PER_MILLION) * inputRate * CACHE_WRITE_MULTIPLIER;
  const output = (usage.outputTokens / PER_MILLION) * outputRate;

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

/**
 * A cost for display. A figure that includes an unpriced model's calls is not
 * the cost, so it says so instead of passing a partial sum off as the total.
 */
export function formatCost(usd: number, unpriced?: boolean): string {
  if (!unpriced) return formatUsd(usd);
  return usd > 0 ? `${formatUsd(usd)} + unpriced` : 'unpriced';
}

export function formatUsd(value: number): string {
  if (value === 0) return '$0.0000';
  if (value < 0.0001) return '<$0.0001';
  return `$${value.toFixed(4)}`;
}
