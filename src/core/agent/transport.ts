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
import { IdleWatchdog } from '../reliability/timeout';
import { AgentError, CancelledError, classifyStatus, isCancellation } from '../taxonomy';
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class HttpModelTransport implements ModelTransport {
  constructor(
    private readonly baseUrl: string,
    private readonly streamer: HttpStreamer,
  ) {}

  /**
   * Builds the wire request. `system` and `tools` are the stable prefix and
   * carry the cache breakpoint; volatile content (the conversation) comes
   * after, so a byte change in the latest turn cannot invalidate the prefix
   * (FR-3.9).
   */
  private buildBody(request: ModelRequest): string {
    return JSON.stringify({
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
      // Adaptive thinking with summaries: the default is `omitted`, which
      // renders as a long silent pause in a streaming UI (FR-1.7).
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: request.effort },
      messages: request.messages,
    });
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
      await sleep(addedLatency);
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
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: this.buildBody(request),
        signal: controller.signal,
      });

      if (response.status >= 400) {
        let detail = '';
        for await (const chunk of response.chunks) detail += chunk;
        throw new AgentError(
          classifyStatus(response.status),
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
      const truncateAfterChunks = chaos.shouldTruncateStream()
        ? 1 + Math.floor(Math.random() * 4)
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
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          yield decoder.decode(value, { stream: true });
        }
      } finally {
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
