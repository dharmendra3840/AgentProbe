/**
 * In-app mock transport — the scripted model, running on the device.
 *
 * Shares `planTurn` and `streamTurn` with the CI mock server, but skips the
 * HTTP server entirely: the app needs the *model*, not a socket. That keeps
 * Hono and the Node server out of the mobile bundle while guaranteeing the
 * phone and CI exercise byte-identical model behaviour.
 *
 * Why this ships in the app at all: the demo has to work in a room with no
 * network and no API key, and a reviewer should be able to install the APK and
 * see a real agent loop without configuring anything.
 */

import { planTurn, estimateUsage, turnIndexOf, type WireMessage } from '../../server/mock/model';
import { streamTurn } from '../../server/mock/sse';
import type { HttpStreamer } from '@/core/agent/transport';

export interface MockTransportOptions {
  /** Per-frame delay, so the timeline looks like a real stream in a demo. */
  chunkDelayMs?: number;
}

export function createInAppMockStreamer(options: MockTransportOptions = {}): HttpStreamer {
  const chunkDelayMs = options.chunkDelayMs ?? 12;

  return async (_url, init) => {
    const body = JSON.parse(init.body) as { model?: string; messages?: WireMessage[] };
    const messages = body.messages ?? [];
    const model = body.model ?? 'claude-opus-5-5';

    const turn = planTurn(messages);
    const usage = estimateUsage(messages, turn, turnIndexOf(messages));
    const frames = streamTurn(turn, { model, usage, chunkDelayMs });

    return {
      status: 200,
      getHeader: () => null,
      chunks: {
        async *[Symbol.asyncIterator]() {
          for await (const frame of frames) {
            // Honour cancellation mid-stream so the Stop button is real even
            // against the mock (FR-1.5).
            if (init.signal?.aborted) return;
            yield frame;
          }
        },
      },
    };
  };
}
