/**
 * The proxy's judge call (PRD FR-4.3), through the official SDK.
 *
 * The request is built here from the fixed prompt in src/core/evals/judge.ts;
 * the device sends only a rubric and a transcript. So the endpoint can grade,
 * and nothing else: no choice of model, system prompt, tools or token budget.
 */

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

import {
  JUDGE_MODEL,
  JUDGE_SYSTEM,
  JudgeVerdictSchema,
  judgePrompt,
  normalizeVerdict,
  type JudgeResult,
  type JudgeTranscript,
} from '../src/core/evals/judge';
import type { ModelId } from '../src/core/types';

/**
 * Room for the judge's adaptive thinking plus a one-line verdict. Hitting it
 * means no verdict, which is reported, never guessed.
 */
const JUDGE_MAX_TOKENS = 4_000;

export class JudgeCallError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'JudgeCallError';
  }
}

/**
 * Without structured outputs the shape is asked for in words instead, for a
 * model behind a gateway that may not support `output_config.format`.
 */
const PLAIN_JSON_INSTRUCTION =
  'Reply with only a JSON object and no other text: {"pass": boolean, "score": number from 0 to 1, "reason": string}.';

/** The first {...} in a reply, so a code fence or a preamble does not sink it. */
export function jsonObjectIn(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/**
 * @param model Grade with this model instead of the Claude judge. Structured
 *   outputs are a Claude feature, so another model is asked for JSON in the
 *   prompt and its reply is validated against the same schema.
 */
export function createJudgeCaller(client: Anthropic, model?: string) {
  const format = zodOutputFormat(JudgeVerdictSchema);
  const judgeModel = model ?? JUDGE_MODEL;
  return async (rubric: string, transcript: JudgeTranscript): Promise<JudgeResult> => {
    // create(), not parse(): parse() reads the text before the stop reason can
    // be checked, so a refusal surfaced as an unreadable JSON error.
    const response = await client.messages.create({
      model: judgeModel,
      max_tokens: JUDGE_MAX_TOKENS,
      system: model ? `${JUDGE_SYSTEM}\n${PLAIN_JSON_INSTRUCTION}` : JUDGE_SYSTEM,
      messages: [{ role: 'user', content: judgePrompt(rubric, transcript) }],
      ...(model ? {} : { output_config: { format } }),
    });

    // Check why it stopped before reading the content: a refusal or a cut-off
    // answer has no verdict, and inventing one would pass or fail a case on
    // nothing.
    if (response.stop_reason === 'refusal') {
      const category = response.stop_details?.category ?? 'unspecified';
      throw new JudgeCallError(`The judge model declined to grade (${category}).`, 502);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new JudgeCallError('The judge ran out of tokens before giving a verdict.', 502);
    }
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    let parsed: ReturnType<typeof format.parse>;
    try {
      parsed = format.parse(model ? jsonObjectIn(text) : text);
    } catch {
      throw new JudgeCallError('The judge returned no verdict in the expected shape.', 502);
    }

    const usage = response.usage;
    return {
      verdict: normalizeVerdict(parsed),
      // Another model is outside ModelId; pricing then reports no cost for it,
      // the same as a turn the SSE parser reads from such a model.
      model: judgeModel as ModelId,
      usage: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
      },
    };
  };
}
