/**
 * What the proxy actually runs, when it is not the Claude model the app asked
 * for (`PROXY_MODEL` on the proxy).
 *
 * The app picks a Claude model, but an operator can point the proxy at an
 * Anthropic-compatible gateway and swap every request onto another model.
 * Everything the app derives from the model id — the label, the price, the
 * budget cap, the fallback ladder — is wrong unless the app is told. A
 * reliability console that reports "Opus 5.5, $0.0000" for a DeepSeek run
 * is reporting fiction, so the proxy says what it runs and the app believes it.
 */

import { z } from 'zod';

export interface UpstreamPricing {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
}

export interface UpstreamModel {
  /** The model every agent request runs on. */
  model: string;
  /** Its price, when the operator set one (`PROXY_MODEL_PRICE`); null = unknown. */
  pricing: UpstreamPricing | null;
  /** The model that grades llmJudge assertions. */
  judgeModel: string;
}

const PricingSchema = z.object({
  input: z.number().finite().nonnegative(),
  output: z.number().finite().nonnegative(),
});

const UpstreamSchema = z.object({
  model: z.string().trim().min(1).max(120),
  pricing: PricingSchema.nullable().optional(),
  judgeModel: z.string().trim().min(1).max(120).optional(),
});

/**
 * Reads the `upstream` field of the proxy's /health answer. Null means the
 * proxy runs the model the app asks for; a malformed field is treated the
 * same way rather than trusted.
 */
export function parseUpstream(health: unknown): UpstreamModel | null {
  if (!health || typeof health !== 'object') return null;
  const parsed = UpstreamSchema.safeParse((health as Record<string, unknown>).upstream);
  if (!parsed.success) return null;
  return {
    model: parsed.data.model,
    pricing: parsed.data.pricing ?? null,
    judgeModel: parsed.data.judgeModel ?? parsed.data.model,
  };
}

/**
 * Parses `PROXY_MODEL_PRICE`: "input,output" in USD per million tokens, e.g.
 * "0.14,0.28". Throws on anything else, so a typo stops the proxy at startup
 * instead of pricing every run at zero.
 */
export function parsePriceSpec(spec: string): UpstreamPricing {
  const parts = spec.split(',').map((part) => part.trim());
  const [input, output] = parts.map(Number);
  if (parts.length !== 2 || !PricingSchema.safeParse({ input, output }).success) {
    throw new Error(
      `PROXY_MODEL_PRICE must be "input,output" in USD per million tokens, e.g. "0.14,0.28" (got "${spec}").`,
    );
  }
  return { input, output };
}

/**
 * The fallback ladder for a run. When the proxy swaps every request onto one
 * model, each rung of the Claude ladder is that same model: "falling back"
 * would retry an outage on the model that is down, spend rate limit doing it,
 * and record a model switch that never happened. So there is no ladder.
 */
export function fallbackLadder(
  claudeFallbacks: readonly string[],
  upstream: UpstreamModel | null | undefined,
): string[] {
  return upstream ? [] : [...claudeFallbacks];
}

/** Short description of the swap, for Settings and the console. */
export function describeUpstream(upstream: UpstreamModel): string {
  const price = upstream.pricing
    ? `priced at $${upstream.pricing.input} in / $${upstream.pricing.output} out per million tokens`
    : 'with no price set, so costs show as unpriced and the budget cap charges it at Claude Opus 5 rates';
  const judge =
    upstream.judgeModel === upstream.model
      ? 'It also grades llmJudge assertions, so it grades its own answers.'
      : `llmJudge assertions are graded by ${upstream.judgeModel}.`;
  return `The proxy runs every request on ${upstream.model}, ${price}. Claude-only features are off for it: adaptive thinking and strict tool schemas (the app still validates every tool input). There is no fallback ladder. ${judge}`;
}
