/**
 * Model transport (PRD FR-1.2, FR-3.4, FR-5.1, NFR-2).
 *
 * Two deliberate choices:
 *
 * 1. **No API key here.** The device talks to a proxy that holds the key
 *    server-side. A key bundled into a React Native app is a published key —
 *    the JS bundle is readable on any rooted device.
 *
 * 2. **The HTTP streamer is injected.** Node has streaming `fetch`; React
 *    Native's global `fetch` buffers the whole response, which would turn a
 *    streaming API into a blocking one and defeat the idle watchdog. The app
 *    supplies a platform streamer at composition time (see
 *    `src/runtime/streamer.ts`) and CI supplies one backed by the mock server.
 */

import { ChaosEngine } from '../chaos/engine';
import { supportsAdaptiveThinking } from '../pricing';
import { IdleWatchdog } from '../reliability/timeout';
import { AgentError, CancelledError, classifyResponse, isCancellation } from '../taxonomy';
import type { EffortLevel, Message, ModelId, ModelTurn } from '../types';
import { MessageAccumulator, SseParser, type AccumulatorCallbacks } from './sse';
import type { WireTool } from './tools';

export interface ModelRequest {
  model: ModelId;
  system: string;
  messages: Message[];
  tools: WireTool[];
  effort: EffortLevel;
  maxTokens: number;
}

export interface HttpStreamResponse {
  status: number;
  getHeader(name: string): string | null;
  chunks: AsyncIterable<string>;
}

export type HttpStreamer = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<HttpStreamResponse>;

export interface StreamOptions {
  idleTimeoutMs: number;
  signal?: AbortSignal;
  chaos?: ChaosEngine;
  callbacks?: AccumulatorCallbacks;
  /** Called when a chaos injector fires, so the caller can stamp the span. */
  onChaos?: (injectorId: string) => void;
}

export interface ModelTransport {
  stream(request: ModelRequest, options: StreamOptions): Promise<ModelTurn>;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds;
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.max(0, Math.round((date - Date.now()) / 1000));
  }
  return undefined;
}

/**
 * A wait the user can interrupt. Chaos latency is two full seconds; a plain
 * `setTimeout` would make the Stop button feel broken for exactly that long.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The wire body for one model call.
 *
 * Not every rung of the fallback ladder speaks the same dialect. Adaptive
 * thinking and `output_config.effort` exist on Opus 5 and Sonnet 5; Haiku 4.5
 * rejects both with a 400. Sending one fixed body would make the last fallback
 * — the one that only ever runs during an outage — fail every time, for a
 * reason that has nothing to do with the outage.
 */
export function buildRequestBody(request: ModelRequest): Record<string, unknown> {
  const adaptive = supportsAdaptiveThinking(request.model);

  return {
    model: request.model,
    max_tokens: request.maxTokens,
    stream: true,
    system: [
      {
        type: 'text',
        text: request.system,
        cache_control: { type: 'ephemeral' },
      },
    ],
    tools: request.tools,
    ...(adaptive
      ? {
          // Adaptive thinking with summaries: the default is `omitted`, which
          // renders as a long silent pause in a streaming UI (FR-1.7).
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: request.effort },
        }
      : {}),
    // A model running without thinking has no use for an earlier model's
    // reasoning blocks, so they are left out rather than sent to be discarded.
    messages: adaptive ? request.messages : withoutThinking(request.messages),
  };
}

function withoutThinking(messages: Message[]): Message[] {
  return messages.map((message) =>
    typeof message.content === 'string'
      ? message
      : {
          ...message,
          content: message.content.filter(
            (block) => block.type !== 'thinking' && block.type !== 'redacted_thinking',
          ),
        },
  );
}

export class HttpModelTransport implements ModelTransport {
  constructor(
    private readonly baseUrl: string,
    private readonly streamer: HttpStreamer,
    /** Extra request headers, e.g. the proxy's shared token. */
    private readonly extraHeaders: Record<string, string> = {},
  ) {}

  /**
   * Builds the wire request. `system` and `tools` are the stable prefix and
   * carry the cache breakpoint; volatile content (the conversation) comes
   * after, so a byte change in the latest turn cannot invalidate the prefix
   * (FR-3.9).
   */
  private buildBody(request: ModelRequest): string {
    return JSON.stringify(buildRequestBody(request));
  }

  async stream(request: ModelRequest, options: StreamOptions): Promise<ModelTurn> {
    const chaos = options.chaos ?? new ChaosEngine(null);

    const fault = chaos.networkFault();
    if (fault) {
      options.onChaos?.(fault.injector);
      throw fault;
    }

    const addedLatency = chaos.addedLatencyMs();
    if (addedLatency > 0) {
      options.onChaos?.('slow-3g');
      await sleep(addedLatency, options.signal);
    }

    if (options.signal?.aborted) throw new CancelledError();

    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    options.signal?.addEventListener('abort', forwardAbort);

    const parser = new SseParser();
    const accumulator = new MessageAccumulator(options.callbacks);

    let idleError: AgentError | null = null;
    const watchdog = new IdleWatchdog(
      options.idleTimeoutMs,
      (err) => {
        idleError = err;
        controller.abort();
      },
      `stream:${request.model}`,
    );

    try {
      const response = await this.streamer(`${this.baseUrl}/v1/agent/stream`, {
        method: 'POST',
        headers: {
          ...this.extraHeaders,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: this.buildBody(request),
        signal: controller.signal,
      });

      if (response.status >= 400) {
        let detail = '';
        for await (const chunk of response.chunks) detail += chunk;
        throw new AgentError(
          classifyResponse(response.status, detail),
          `Model request failed (${response.status}): ${detail.slice(0, 300)}`,
          {
            status: response.status,
            retryAfterSec: parseRetryAfter(response.getHeader('retry-after')),
          },
        );
      }

      watchdog.start();

      // Decide truncation ONCE per stream, not per chunk. Rolling the dice on
      // every chunk compounds: a "20%" injector across ~30 chunks truncates
      // 99.9% of streams, which silently turns a mild fault profile into a
      // total outage and makes the resilience score meaningless.
      // The cut point comes from the engine's own generator, so a seeded run
      // truncates at the same chunk every time.
      const truncateAfterChunks = chaos.shouldTruncateStream()
        ? 1 + chaos.randomInt(4)
        : Number.POSITIVE_INFINITY;
      let chunkIndex = 0;

      for await (const chunk of response.chunks) {
        watchdog.touch();
        chunkIndex += 1;

        // Stop reading mid-stream. The accumulator then fails its
        // `message_stop` check, which is exactly what a real truncation does.
        if (chunkIndex > truncateAfterChunks) {
          options.onChaos?.('stream-truncate');
          controller.abort();
          throw new AgentError(
            'network',
            'Stream truncated by chaos injector before message_stop',
          );
        }

        for (const event of parser.push(chunk)) {
          accumulator.handle(event);
          if (accumulator.complete) break;
        }
        if (accumulator.complete) break;
      }

      if (idleError) throw idleError;
      return accumulator.finish();
    } catch (err) {
      if (idleError) throw idleError;
      if (isCancellation(err)) throw err;
      if (options.signal?.aborted) throw new CancelledError();
      throw err;
    } finally {
      watchdog.stop();
      options.signal?.removeEventListener('abort', forwardAbort);
    }
  }
}

/**
 * Streaming `fetch` adapter. Correct on Node 20+ and modern browsers; NOT
 * correct on React Native's global fetch, which buffers.
 */
export const fetchStreamer: HttpStreamer = async (url, init) => {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    throw new AgentError('network', `Network request failed: ${String(err)}`, {
      cause: err,
    });
  }

  const body = response.body;
  const decoder = new TextDecoder();

  const chunks: AsyncIterable<string> = {
    async *[Symbol.asyncIterator]() {
      if (!body) {
        yield await response.text();
        return;
      }
      const reader = body.getReader();
      let finished = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            break;
          }
          yield decoder.decode(value, { stream: true });
        }
      } finally {
        // Leaving early (cancel, idle timeout, truncation) must close the
        // connection, not just stop reading it — an unread body keeps the
        // socket open until the server gives up.
        if (!finished) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
  };

  return {
    status: response.status,
    getHeader: (name) => response.headers.get(name),
    chunks,
  };
};
