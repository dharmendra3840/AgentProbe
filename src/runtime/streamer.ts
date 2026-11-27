/**
 * Platform HTTP streamer for React Native (PRD FR-1.2).
 *
 * React Native's global `fetch` buffers the entire response before resolving.
 * Point the transport at it and every "streaming" call silently becomes a
 * blocking one: no token-by-token rendering, no live timeline, and — worse —
 * the idle watchdog never sees a chunk, so a stalled request is only caught by
 * the outer wall clock instead of in 60 seconds.
 *
 * `expo/fetch` is a WinterCG fetch with a real `ReadableStream` body, so this
 * adapter is what makes FR-1.2 and FR-3.4 actually true on a device.
 */

import { fetch as expoFetch } from 'expo/fetch';

import { AgentError } from '@/core/taxonomy';
import type { HttpStreamer } from '@/core/agent/transport';

export const expoStreamer: HttpStreamer = async (url, init) => {
  let response: Awaited<ReturnType<typeof expoFetch>>;

  try {
    response = await expoFetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
    });
  } catch (err) {
    // A rejected fetch on a phone is almost always connectivity. Classifying it
    // here is what lets the retry layer and the offline queue do their jobs.
    throw new AgentError('network', `Network request failed: ${String(err)}`, {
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
          // Stopping early (Stop, idle timeout, a truncated stream) has to
          // close the connection. Releasing the lock alone leaves the request
          // open on a radio the user is paying for.
          if (!finished) await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      },
    },
  };
};
