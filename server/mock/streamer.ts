/**
 * An `HttpStreamer` backed by the in-process mock app.
 *
 * Same transport code path the phone uses, minus the network. That matters:
 * a CI harness that stubs the transport instead of the server would leave the
 * SSE parser, the idle watchdog, and the truncation handling untested — which
 * is most of what can actually go wrong.
 */

import { AgentError } from '../../src/core/taxonomy';
import type { HttpStreamer } from '../../src/core/agent/transport';
import { createMockApp, type MockOptions } from './app';

export function createMockStreamer(options: MockOptions = {}): HttpStreamer {
  const app = createMockApp(options);

  return async (url, init) => {
    let response: Response;
    try {
      response = await app.fetch(
        new Request(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          signal: init.signal,
        }),
      );
    } catch (err) {
      throw new AgentError('network', `Mock request failed: ${String(err)}`, {
        cause: err,
      });
    }

    const decoder = new TextDecoder();
    const body = response.body;

    return {
      status: response.status,
      getHeader: (name: string) => response.headers.get(name),
      chunks: {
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
      },
    };
  };
}
