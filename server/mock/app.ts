/**
 * Mock model server as a side-effect-free Hono app (PRD FR-8.3).
 *
 * Kept separate from the process entrypoint so tests and `eval:ci` can drive it
 * through `app.fetch()` with no port, no child process, and no startup race.
 * A CI gate whose first failure mode is "port 8788 was still in use" is a gate
 * people learn to ignore.
 */

import { Hono } from 'hono';

import { estimateUsage, planTurn, turnIndexOf, type WireMessage } from './model';
import { streamTurn } from './sse';

export interface MockOptions {
  chunkDelayMs?: number;
  /** Probability of returning a 500 instead of a stream. */
  faultRate?: number;
  random?: () => number;
}

export function createMockApp(options: MockOptions = {}) {
  const chunkDelayMs = options.chunkDelayMs ?? Number(process.env.MOCK_CHUNK_DELAY_MS ?? 0);
  const faultRate = options.faultRate ?? Number(process.env.MOCK_FAULT_RATE ?? 0);
  const random = options.random ?? Math.random;

  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true, mode: 'mock' }));

  app.post('/v1/agent/stream', async (c) => {
    const body = await c.req.json<{ model?: string; messages?: WireMessage[] }>();
    const messages = body.messages ?? [];
    const model = body.model ?? 'claude-opus-5-5';

    if (faultRate > 0 && random() < faultRate) {
      return c.json(
        { error: { type: 'api_error', message: 'Injected upstream fault' } },
        500,
      );
    }

    const turn = planTurn(messages);
    const usage = estimateUsage(messages, turn, turnIndexOf(messages));

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of streamTurn(turn, { model, usage, chunkDelayMs })) {
            controller.enqueue(encoder.encode(chunk));
          }
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      },
    });
  });

  return app;
}
