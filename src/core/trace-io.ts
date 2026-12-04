/**
 * Trace import / export (PRD FR-2.5).
 *
 * Export is trivial; import is where the care goes. An imported trace is JSON
 * from another device, another app version, or a clipboard that held something
 * else entirely — and every screen that renders a Run dereferences its fields
 * without checking. So the boundary is here: a payload either parses into a
 * complete, well-typed Run or is rejected with a message that says what was
 * wrong. Nothing half-shaped reaches the timeline.
 */

import { z } from 'zod';

import type { Run } from './types';

const spanType = z.enum([
  'llm_call',
  'tool_call',
  'validation',
  'retry',
  'fallback',
  'chaos',
  'error',
  'judge',
]);

const errorClass = z.enum([
  'network',
  'timeout',
  'rate_limit',
  'schema_violation',
  'tool_error',
  'loop_limit',
  'budget_exceeded',
  'refusal',
  'unknown',
]);

const usageSchema = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  cacheReadInputTokens: z.number().default(0),
  cacheCreationInputTokens: z.number().default(0),
});

const spanSchema = z.object({
  id: z.string().min(1),
  runId: z.string().default(''),
  parentId: z.string().nullable().default(null),
  type: spanType,
  name: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  status: z.enum(['running', 'ok', 'error', 'aborted']),
  attempt: z.number().int().min(1).default(1),
  model: z.string().optional(),
  usage: usageSchema.optional(),
  costUsd: z.number().optional(),
  unpriced: z.boolean().optional(),
  chaosInjected: z.string().nullable().optional(),
  breaker: z
    .object({
      state: z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']),
      failures: z.number().int().min(0),
      event: z.enum(['tripped', 'blocked', 'recovered']).optional(),
    })
    .optional(),
  request: z.unknown().optional(),
  response: z.unknown().optional(),
  error: z
    .object({
      taxonomy: errorClass,
      message: z.string(),
      retryable: z.boolean().default(false),
    })
    .optional(),
});

const runSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().default('default'),
  agentVersion: z.number().default(1),
  input: z.string(),
  output: z.string().default(''),
  status: z.enum(['queued', 'running', 'ok', 'failed', 'aborted', 'cancelled']),
  stopReason: z.enum(['end_turn', 'max_tokens', 'tool_use', 'refusal', 'pause_turn']).optional(),
  refusalCategory: z.string().nullable().optional(),
  startedAt: z.number(),
  endedAt: z.number().nullable().default(null),
  durationMs: z.number().default(0),
  iterations: z.number().default(0),
  totalCostUsd: z.number().default(0),
  unpriced: z.boolean().optional(),
  chaosProfileId: z.string().nullable().default(null),
  replayOf: z.string().optional(),
  spans: z.array(spanSchema).max(5_000),
});

/** Largest export accepted — a trace is kilobytes; megabytes is not a trace. */
export const MAX_TRACE_IMPORT_CHARS = 5_000_000;

export class TraceImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TraceImportError';
  }
}

export function serializeRun(run: Run): string {
  return JSON.stringify(run, null, 2);
}

/**
 * Parses text into a Run or throws a `TraceImportError` a person can act on.
 */
export function parseRunExport(text: string): Run {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new TraceImportError('The clipboard is empty. Copy a trace export first.');
  }
  if (trimmed.length > MAX_TRACE_IMPORT_CHARS) {
    throw new TraceImportError('That is too large to be a single trace export.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    throw new TraceImportError('The clipboard does not contain JSON. Copy a trace export first.');
  }

  const parsed = runSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? issue.path.join('.') : 'the top level';
    throw new TraceImportError(
      `This is JSON, but not a trace export — problem at ${where}: ${issue?.message ?? 'invalid shape'}.`,
    );
  }

  return parsed.data as Run;
}
