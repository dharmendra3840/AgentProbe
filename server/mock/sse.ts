/**
 * Serializes a planned turn into Messages API SSE frames.
 *
 * Chunking matters here. Emitting each block as one frame would never exercise
 * the parser's partial-buffer path, and partial buffers are where stream
 * parsers actually break — so text is split into small deltas and tool
 * arguments are streamed as `input_json_delta` fragments that are invalid JSON
 * until the last one lands.
 */

import type { PlannedTurn } from './model';

export interface SseOptions {
  model: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number;
    cache_creation_input_tokens: number;
  };
  /** Delay between frames, so a demo looks like a real stream. */
  chunkDelayMs?: number;
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function splitIntoChunks(text: string, size: number): string[] {
  if (text.length === 0) return [];
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks;
}

const sleep = (ms: number) =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

export async function* streamTurn(
  turn: PlannedTurn,
  options: SseOptions,
): AsyncGenerator<string> {
  const delay = options.chunkDelayMs ?? 0;

  yield frame('message_start', {
    type: 'message_start',
    message: {
      id: `msg_mock_${Date.now().toString(36)}`,
      type: 'message',
      role: 'assistant',
      model: options.model,
      content: [],
      usage: {
        input_tokens: options.usage.input_tokens,
        cache_read_input_tokens: options.usage.cache_read_input_tokens,
        cache_creation_input_tokens: options.usage.cache_creation_input_tokens,
      },
    },
  });

  let index = 0;

  if (turn.thinking) {
    yield frame('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'thinking', thinking: '' },
    });
    for (const chunk of splitIntoChunks(turn.thinking, 24)) {
      await sleep(delay);
      yield frame('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'thinking_delta', thinking: chunk },
      });
    }
    yield frame('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }

  if (turn.text) {
    yield frame('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'text', text: '' },
    });
    for (const chunk of splitIntoChunks(turn.text, 18)) {
      await sleep(delay);
      yield frame('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: chunk },
      });
    }
    yield frame('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }

  for (const call of turn.toolCalls) {
    yield frame('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
    });
    const serialized = JSON.stringify(call.input);
    for (const chunk of splitIntoChunks(serialized, 12)) {
      await sleep(delay);
      yield frame('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: chunk },
      });
    }
    yield frame('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }

  yield frame('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: turn.stopReason, stop_sequence: null },
    usage: { output_tokens: options.usage.output_tokens },
  });

  yield frame('message_stop', { type: 'message_stop' });
}
