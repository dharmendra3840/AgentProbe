/**
 * Tool execution with the full reliability stack attached (PRD FR-3.1 - FR-3.4,
 * FR-3.7).
 *
 * The contract of this module is the important part: **it never throws** for a
 * tool failure. Every outcome — bad arguments, an open breaker, a timeout, a
 * thrown tool — comes back as a `tool_result` block with `is_error: true`, so
 * the model gets a chance to read the error and recover. An exception here
 * would end the run; a returned error is a conversation.
 *
 * Cancellation is the one exception, because the user asked for it.
 */

import { z } from 'zod';

import { ChaosEngine } from '../chaos/engine';
import {
  BreakerRegistry,
  CircuitOpenError,
  type CircuitBreaker,
} from '../reliability/circuit-breaker';
import { withTimeout } from '../reliability/timeout';
import { AgentError, isCancellation, toAgentError } from '../taxonomy';
import type { Tracer } from '../tracer';
import type {
  BreakerMark,
  BreakerState,
  ToolResultBlock,
  ToolUseBlock,
} from '../types';
import type { ToolContext, ToolDefinition } from './tools';

export interface ExecuteToolParams {
  block: ToolUseBlock;
  tools: Map<string, ToolDefinition>;
  ctx: ToolContext;
  tracer: Tracer;
  parentId: string | null;
  breakers: BreakerRegistry;
  chaos: ChaosEngine;
  timeoutMs: number;
  signal?: AbortSignal;
}

function errorResult(block: ToolUseBlock, message: string): ToolResultBlock {
  return {
    type: 'tool_result',
    tool_use_id: block.id,
    content: message,
    is_error: true,
  };
}

/**
 * Turns a Zod issue list into something a model can actually act on. "Invalid
 * input" produces another invalid call; naming the field and the expectation
 * produces a correct one.
 */
export function formatValidationError(error: z.ZodError): string {
  const issues = error.issues.map((issue) => {
    const path = issue.path.length ? issue.path.join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
  return `Invalid arguments — fix these and call the tool again: ${issues.join('; ')}`;
}

/** Chaos: a tool that never answers. Settles only by rejecting on abort. */
function stallUntilAborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    const fail = () => reject(new AgentError('timeout', 'Tool stalled by chaos injector'));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

/** Chaos: drop a required field and swap a type, mimicking real model drift. */
function corruptArgs(input: unknown): unknown {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { unexpected: true };
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) return { unexpected: true };
  const [firstKey] = entries[0];
  const corrupted: Record<string, unknown> = {};
  for (const [key, value] of entries.slice(1)) corrupted[key] = value;
  corrupted[`${firstKey}_typo`] = 12345;
  return corrupted;
}

export async function executeToolCall(
  params: ExecuteToolParams,
): Promise<ToolResultBlock> {
  const { block, tools, tracer, parentId, breakers, chaos, ctx } = params;

  const span = tracer.startSpan({
    type: 'tool_call',
    name: block.name,
    parentId,
    request: block.input,
  });

  const tool = tools.get(block.name);
  if (!tool) {
    const message = `Unknown tool "${block.name}". Available tools: ${[...tools.keys()].join(', ')}`;
    span.end({ error: new AgentError('schema_violation', message) });
    return errorResult(block, message);
  }

  // -- chaos: corrupt arguments before validation --------------------------
  let rawInput = block.input;
  if (chaos.shouldCorruptToolArgs()) {
    rawInput = corruptArgs(rawInput);
    span.markChaos('malformed-tool-args');
  }

  // -- schema guard (FR-3.1) -----------------------------------------------
  const validation = tracer.startSpan({
    type: 'validation',
    name: `validate:${block.name}`,
    parentId: span.id,
    request: rawInput,
  });

  const parsed = tool.schema.safeParse(rawInput);
  if (!parsed.success) {
    const message = formatValidationError(parsed.error);
    const err = new AgentError('schema_violation', message);
    validation.end({ error: err });
    span.end({ error: err });
    // Not a crash and not a retry: hand the model its own mistake and let it
    // self-correct on the next iteration.
    return errorResult(block, message);
  }
  validation.end({ status: 'ok', response: parsed.data });

  // -- breaker + timeout + execute -----------------------------------------
  const breaker = breakers.get(tool.name);
  if (!breaker.canExecute()) {
    const err = new CircuitOpenError(tool.name, breaker.cooldownRemainingMs());
    span.end({ error: err, breaker: markBreaker(breaker, 'OPEN', true) });
    return errorResult(block, err.message);
  }
  // The state just before this call is counted. Not the state at its start:
  // a parallel call can open the breaker while this one is still running.
  const seen = { state: breaker.snapshot().state };

  try {
    const execution = await countedByBreaker(breaker, seen, () =>
      withTimeout(
        async (signal) => {
          if (chaos.shouldStallTool()) {
            span.markChaos('tool-timeout');
            // Hangs until the watchdog (or the user) aborts it, then throws.
            // It must never fall through to `tool.execute`: a stall that woke
            // up and ran the tool would perform the write seconds after the
            // model was told that write had timed out.
            await stallUntilAborted(signal);
          }
          return tool.execute(parsed.data, { ...ctx, signal });
        },
        params.timeoutMs,
        `tool:${tool.name}`,
        params.signal,
      ),
    );

    if (chaos.shouldEmptyToolResult()) {
      span.markChaos('empty-tool-result');
      const emptied = JSON.stringify({ data: null });
      span.end({ status: 'ok', response: emptied, breaker: markBreaker(breaker, seen.state) });
      return { type: 'tool_result', tool_use_id: block.id, content: emptied };
    }

    span.end({ status: 'ok', response: execution.data, breaker: markBreaker(breaker, seen.state) });
    return {
      type: 'tool_result',
      tool_use_id: block.id,
      content: execution.content,
    };
  } catch (err) {
    if (isCancellation(err)) {
      span.end({ status: 'aborted', error: err });
      throw err;
    }
    const agentError = toAgentError(err);
    span.end({ error: agentError, breaker: markBreaker(breaker, seen.state) });
    return errorResult(block, `${agentError.taxonomy}: ${agentError.message}`);
  }
}

/**
 * Like `breaker.execute`, minus counting a cancellation as a failure: the
 * person pressing Stop says nothing about the tool, and with breakers shared
 * across runs, three Stops would otherwise open a healthy tool's breaker.
 */
async function countedByBreaker<T>(
  breaker: CircuitBreaker,
  seen: { state: BreakerState },
  fn: () => Promise<T>,
): Promise<T> {
  try {
    const result = await fn();
    seen.state = breaker.snapshot().state;
    breaker.recordSuccess();
    return result;
  } catch (err) {
    seen.state = breaker.snapshot().state;
    if (!isCancellation(err)) breaker.recordFailure();
    throw err;
  }
}

/**
 * The breaker as this call left it, with what this call changed. `before` is
 * the state just before the call was counted; `blocked` means it never ran.
 */
function markBreaker(breaker: CircuitBreaker, before: BreakerState, blocked = false): BreakerMark {
  const { state, consecutiveFailures } = breaker.snapshot();
  const mark: BreakerMark = { state, failures: consecutiveFailures };
  if (blocked) mark.event = 'blocked';
  else if (before !== 'OPEN' && state === 'OPEN') mark.event = 'tripped';
  else if (before !== 'CLOSED' && state === 'CLOSED') mark.event = 'recovered';
  return mark;
}

/**
 * Parallel tool calls (FR-1.3): execute concurrently, then return every result
 * in one user message. Splitting results across messages silently teaches the
 * model to stop calling tools in parallel, and a dropped result for a failed
 * tool leaves a dangling tool_use the API rejects.
 */
export async function executeToolCalls(
  blocks: ToolUseBlock[],
  params: Omit<ExecuteToolParams, 'block'>,
): Promise<ToolResultBlock[]> {
  return Promise.all(
    blocks.map((block) => executeToolCall({ ...params, block })),
  );
}
