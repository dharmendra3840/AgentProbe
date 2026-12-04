/**
 * The agent loop (PRD FR-1.1 - FR-1.5, FR-3.5, FR-3.8).
 *
 * Reads top-to-bottom as the state machine it is:
 *
 *   call model -> (retry -> fallback ladder) -> tool_use?
 *        ^                                        |
 *        +---- append ALL tool results -----------+
 *
 * Every exit is explicit and every exit closes the trace. The failure this
 * guards against is the one that matters on a phone: a loop that neither
 * finishes nor fails, leaving a spinner the user can only escape by force
 * quitting.
 */

import { ChaosEngine } from '../chaos/engine';
import { newRunId } from '../ids';
import { BudgetGuard } from '../reliability/budget';
import { BreakerRegistry } from '../reliability/circuit-breaker';
import { Deadline } from '../reliability/timeout';
import { withRetry } from '../reliability/retry';
import { AgentError, isCancellation, toAgentError } from '../taxonomy';
import { Tracer } from '../tracer';
import type {
  AgentConfig,
  ContentBlock,
  Message,
  ModelId,
  ModelTurn,
  Run,
  ToolResultBlock,
} from '../types';
import { textOf, toolUsesOf } from './sse';
import { executeToolCalls } from './tool-runner';
import { BUILT_IN_TOOLS, type ToolContext, type ToolDefinition, toWireTools } from './tools';
import type { ModelRequest, ModelTransport } from './transport';

export interface RunAgentParams {
  config: AgentConfig;
  input: string;
  transport: ModelTransport;
  toolContext: ToolContext;
  /** Defaults to the built-in set filtered by `config.toolNames`. */
  tools?: ToolDefinition[];
  chaos?: ChaosEngine;
  /**
   * Per-tool breakers. The app passes one registry for every Agent run, so a
   * tool that keeps failing stays open for its cooldown across runs. Left out
   * (the eval harness), each run gets fresh breakers and cases stay independent.
   */
  breakers?: BreakerRegistry;
  runId?: string;
  /** Marks the run as a replay of this run id (FR-2.6). */
  replayOf?: string;
  signal?: AbortSignal;
  /** Fires on every tracer mutation — drives the live timeline. */
  onUpdate?: (run: Run) => void;
  onTextDelta?: (text: string) => void;
  /** Injectable for tests, so retry backoff does not cost real seconds. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export const DEFAULT_MAX_TOKENS = 8_000;

export function resolveTools(config: AgentConfig, provided?: ToolDefinition[]): ToolDefinition[] {
  const pool = provided ?? BUILT_IN_TOOLS;
  if (!config.toolNames.length) return pool;
  return pool.filter((tool) => config.toolNames.includes(tool.name));
}

export async function runAgent(params: RunAgentParams): Promise<Run> {
  const { config, input, signal } = params;
  const chaos = params.chaos ?? new ChaosEngine(null, params.random);
  const runId = params.runId ?? newRunId();

  const tracer = new Tracer({
    runId,
    agentId: config.id,
    agentVersion: config.version,
    input,
    chaosProfileId: chaos.profileId,
    replayOf: params.replayOf,
    now: params.now,
  });
  const unsubscribe = params.onUpdate ? tracer.subscribe(params.onUpdate) : undefined;

  const tools = resolveTools(config, params.tools);
  const toolMap = new Map(tools.map((tool) => [tool.name, tool]));
  const wireTools = toWireTools(tools);

  const deadline = new Deadline(config.maxRunMs, params.now);
  const budget = new BudgetGuard(config.maxCostUsd);
  const breakers = params.breakers ?? new BreakerRegistry();

  const messages: Message[] = [{ role: 'user', content: input }];
  const outputParts: string[] = [];

  try {
    for (let iteration = 1; iteration <= config.maxIterations; iteration++) {
      if (signal?.aborted) {
        return tracer.finish('cancelled', { output: outputParts.join('\n\n') });
      }

      // Two guards before spending anything: wall clock, then money.
      if (deadline.expired) {
        throw new AgentError(
          'loop_limit',
          `Run exceeded its ${config.maxRunMs}ms wall-clock budget`,
        );
      }
      budget.assertCanContinue();

      tracer.incrementIterations();

      const turn = await callModelWithResilience({
        params,
        tracer,
        chaos,
        deadline,
        messages,
        wireTools,
        iteration,
      });

      budget.record(turn.model, turn.usage);

      messages.push({ role: 'assistant', content: turn.content });

      const text = textOf(turn.content);
      if (text.trim().length > 0) outputParts.push(text);
      tracer.setOutput(outputParts.join('\n\n'));

      if (turn.stopReason === 'refusal') {
        // Never retry a refusal blindly — the same request will be refused
        // again, and the category is the only actionable signal.
        tracer.startSpan({ type: 'error', name: 'refusal' }).end({
          error: new AgentError(
            'refusal',
            `Model declined: ${turn.stopDetails?.category ?? 'unspecified'}`,
          ),
        });
        return tracer.finish('failed', {
          stopReason: 'refusal',
          refusalCategory: turn.stopDetails?.category ?? null,
          output: outputParts.join('\n\n'),
        });
      }

      const toolUses = toolUsesOf(turn.content);
      if (toolUses.length === 0) {
        return tracer.finish('ok', {
          stopReason: turn.stopReason,
          output: outputParts.join('\n\n'),
        });
      }

      const results: ToolResultBlock[] = await executeToolCalls(toolUses, {
        tools: toolMap,
        ctx: { ...params.toolContext, signal },
        tracer,
        parentId: null,
        breakers,
        chaos,
        timeoutMs: deadline.clamp(config.toolTimeoutMs),
        signal,
      });

      // All results in ONE user message. Splitting them across messages trains
      // the model out of parallel tool calls, and dropping a failed one leaves
      // a dangling tool_use the API rejects.
      messages.push({ role: 'user', content: results as ContentBlock[] });
    }

    throw new AgentError(
      'loop_limit',
      `Agent did not converge within ${config.maxIterations} iterations`,
    );
  } catch (err) {
    if (isCancellation(err)) {
      return tracer.finish('cancelled', { output: outputParts.join('\n\n') });
    }

    const agentError = toAgentError(err);
    tracer
      .startSpan({ type: 'error', name: agentError.taxonomy })
      .end({ error: agentError });

    // A run that ran out of budget, clock, or iterations is `aborted`: it hit a
    // limit we set. A run that broke is `failed`. The distinction drives the
    // dashboard, and conflating them hides real breakage behind our own caps.
    const aborted =
      agentError.taxonomy === 'loop_limit' || agentError.taxonomy === 'budget_exceeded';

    // A provider's content filter blocking the prompt ends the run the same
    // way a model's own refusal does, so traces and evals read it as one.
    if (agentError.taxonomy === 'refusal') {
      return tracer.finish('failed', {
        stopReason: 'refusal',
        refusalCategory: 'content_filter',
        output: outputParts.join('\n\n'),
      });
    }

    return tracer.finish(aborted ? 'aborted' : 'failed', {
      output: outputParts.join('\n\n'),
    });
  } finally {
    unsubscribe?.();
  }
}

// ---------------------------------------------------------------------------
// Retry + fallback ladder
// ---------------------------------------------------------------------------

interface CallModelParams {
  params: RunAgentParams;
  tracer: Tracer;
  chaos: ChaosEngine;
  deadline: Deadline;
  messages: Message[];
  wireTools: ReturnType<typeof toWireTools>;
  iteration: number;
}

/**
 * The model's turn as it should appear in a trace: text, reasoning summary and
 * tool requests kept; signatures and redacted payloads dropped. Those are
 * opaque kilobyte-sized tokens that mean nothing to a reader and would bloat
 * every stored and exported run.
 */
export function traceableContent(content: ContentBlock[]): unknown[] {
  return content.map((block) => {
    if (block.type === 'thinking') return { type: 'thinking', thinking: block.thinking };
    if (block.type === 'redacted_thinking') return { type: 'redacted_thinking' };
    return block;
  });
}

/** Only infrastructure failures earn a cheaper model; a refusal or a bad schema would fail identically. */
const FALLBACK_WORTHY = new Set(['network', 'timeout', 'rate_limit']);

async function callModelWithResilience(ctx: CallModelParams): Promise<ModelTurn> {
  const { params, tracer, chaos, deadline, messages, wireTools, iteration } = ctx;
  const { config } = params;

  const ladder: ModelId[] = [config.model, ...config.fallbackModels];
  let lastError: AgentError | undefined;

  for (let rung = 0; rung < ladder.length; rung++) {
    const model = ladder[rung];

    if (rung > 0) {
      tracer
        .startSpan({
          type: 'fallback',
          name: `fallback:${ladder[rung - 1]}->${model}`,
          model,
          request: {
            from: ladder[rung - 1],
            to: model,
            reason: lastError?.taxonomy,
            message: lastError?.message,
          },
        })
        .end({ status: 'ok' });
    }

    const request: ModelRequest = {
      model,
      system: config.systemPrompt,
      messages,
      tools: wireTools,
      effort: config.effort,
      maxTokens: DEFAULT_MAX_TOKENS,
    };

    try {
      return await withRetry(
        async ({ attempt }) => {
          const span = tracer.startSpan({
            type: 'llm_call',
            name: `messages.create #${iteration}`,
            attempt,
            model,
            request: {
              model,
              effort: config.effort,
              messageCount: messages.length,
              toolCount: wireTools.length,
            },
          });

          try {
            const turn = await params.transport.stream(request, {
              idleTimeoutMs: deadline.clamp(config.streamIdleTimeoutMs),
              signal: params.signal,
              chaos,
              callbacks: { onTextDelta: params.onTextDelta },
              onChaos: (injectorId) => span.markChaos(injectorId),
            });

            span.end({
              status: 'ok',
              model: turn.model,
              usage: turn.usage,
              response: {
                stopReason: turn.stopReason,
                blocks: turn.content.map((block) => block.type),
                // What the model actually said and asked for (FR-2.2). Without
                // this a model-call span shows only that a turn happened.
                content: traceableContent(turn.content),
              },
            });
            return turn;
          } catch (err) {
            span.end({ error: err });
            throw err;
          }
        },
        {
          ...config.retry,
          signal: params.signal,
          sleep: params.sleep,
          // A server-requested wait that outlasts the run's deadline cannot end
          // in a successful call; sleeping through it only delays the failure.
          shouldRetry: (err) =>
            err.retryable &&
            !(err.retryAfterSec !== undefined && err.retryAfterSec * 1000 >= deadline.remainingMs),
          onRetry: (err, attempt, delayMs) => {
            tracer
              .startSpan({
                type: 'retry',
                name: `retry:${model}`,
                attempt: attempt + 1,
                model,
                request: { taxonomy: err.taxonomy, delayMs, message: err.message },
              })
              .end({ status: 'ok' });
          },
        },
      );
    } catch (err) {
      if (isCancellation(err)) throw err;
      lastError = toAgentError(err);

      const canFallBack =
        rung < ladder.length - 1 && FALLBACK_WORTHY.has(lastError.taxonomy);
      if (!canFallBack) throw lastError;
    }
  }

  throw lastError ?? new AgentError('unknown', 'Model ladder exhausted with no error');
}
