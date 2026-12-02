/**
 * SSE parsing and message accumulation for the Messages API stream.
 *
 * Kept pure and transport-free so it can be unit-tested against recorded
 * fixtures, and so the mock model server in CI exercises exactly the same
 * parser the app uses. A stream parser that is only tested end-to-end is a
 * parser whose partial-chunk handling is untested — and partial chunks are the
 * entire problem.
 */

import { AgentError } from '../taxonomy';
import type {
  ContentBlock,
  ErrorClass,
  ModelId,
  ModelTurn,
  RedactedThinkingBlock,
  StopReason,
  ThinkingBlock,
  TextBlock,
  ToolUseBlock,
  Usage,
} from '../types';
import { emptyUsage } from '../pricing';

export interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * Incremental line-oriented SSE parser. Feed it arbitrary byte-boundary chunks;
 * it buffers the tail until a complete `\n\n`-terminated frame arrives.
 */
export class SseParser {
  private buffer = '';

  push(chunk: string): SseEvent[] {
    // Normalise CRLF before looking for a frame boundary. The SSE spec allows
    // `\r\n` line endings and intermediaries do rewrite them; searching only
    // for `\n\n` would then never find a frame, buffer the whole stream, and
    // report a healthy response as truncated. A lone trailing `\r` is held
    // back so a `\r\n` split across two chunks is still joined.
    const combined = this.buffer + chunk;
    const heldBack = combined.endsWith('\r') ? '\r' : '';
    this.buffer =
      (heldBack ? combined.slice(0, -1) : combined).replace(/\r\n/g, '\n') + heldBack;
    const events: SseEvent[] = [];

    let separatorIndex = this.buffer.indexOf('\n\n');
    while (separatorIndex !== -1) {
      const frame = this.buffer.slice(0, separatorIndex);
      this.buffer = this.buffer.slice(separatorIndex + 2);
      const parsed = this.parseFrame(frame);
      if (parsed) events.push(parsed);
      separatorIndex = this.buffer.indexOf('\n\n');
    }

    return events;
  }

  /** Bytes held back waiting for a frame terminator — non-zero means truncated. */
  get pending(): string {
    return this.buffer;
  }

  private parseFrame(frame: string): SseEvent | null {
    let event = 'message';
    const dataLines: string[] = [];

    for (const rawLine of frame.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith(':') || line.length === 0) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }

    if (dataLines.length === 0) return null;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return { event: 'done', data: null };

    try {
      return { event, data: JSON.parse(payload) };
    } catch {
      // A frame that arrived complete but is not JSON is a protocol violation,
      // not a partial read — surfacing it beats silently dropping content.
      throw new AgentError('unknown', `Malformed SSE payload: ${payload.slice(0, 120)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Message accumulation
// ---------------------------------------------------------------------------

export interface AccumulatorCallbacks {
  onTextDelta?: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onToolUseStart?: (name: string) => void;
}

interface PartialBlock {
  block: ContentBlock;
  /** Raw JSON accumulated from input_json_delta events, for tool_use blocks. */
  jsonBuffer: string;
}

export class MessageAccumulator {
  private readonly blocks: PartialBlock[] = [];
  private usage: Usage = emptyUsage();
  private stopReason: StopReason | null = null;
  private stopDetails: ModelTurn['stopDetails'] = null;
  private model: ModelId | null = null;
  private sawMessageStop = false;

  constructor(private readonly callbacks: AccumulatorCallbacks = {}) {}

  get complete(): boolean {
    return this.sawMessageStop;
  }

  handle(event: SseEvent): void {
    const data = event.data as Record<string, unknown> | null;
    if (!data) return;

    switch (event.event) {
      case 'message_start':
        this.handleMessageStart(data);
        break;
      case 'content_block_start':
        this.handleBlockStart(data);
        break;
      case 'content_block_delta':
        this.handleBlockDelta(data);
        break;
      case 'content_block_stop':
        this.handleBlockStop(data);
        break;
      case 'message_delta':
        this.handleMessageDelta(data);
        break;
      case 'message_stop':
        this.sawMessageStop = true;
        break;
      case 'error': {
        const error = data.error as { type?: string; message?: string } | undefined;
        throw new AgentError(
          classifyStreamError(error?.type),
          error?.message ?? 'Stream error',
        );
      }
      default:
        break; // ping and unknown events are safely ignorable
    }
  }

  private handleMessageStart(data: Record<string, unknown>): void {
    const message = data.message as Record<string, unknown> | undefined;
    if (!message) return;
    if (typeof message.model === 'string') this.model = message.model as ModelId;
    this.usage = mergeUsage(this.usage, message.usage);
  }

  private handleBlockStart(data: Record<string, unknown>): void {
    const index = Number(data.index ?? this.blocks.length);
    const raw = data.content_block as Record<string, unknown> | undefined;
    if (!raw) return;

    let block: ContentBlock;
    if (raw.type === 'tool_use') {
      block = {
        type: 'tool_use',
        id: String(raw.id ?? ''),
        name: String(raw.name ?? ''),
        input: {},
      } satisfies ToolUseBlock;
      this.callbacks.onToolUseStart?.(String(raw.name ?? ''));
    } else if (raw.type === 'thinking') {
      block = {
        type: 'thinking',
        thinking: String(raw.thinking ?? ''),
        ...(typeof raw.signature === 'string' && raw.signature.length > 0
          ? { signature: raw.signature }
          : {}),
      } satisfies ThinkingBlock;
    } else if (raw.type === 'redacted_thinking') {
      // Opaque by design: kept byte-for-byte so it can be replayed next turn.
      block = {
        type: 'redacted_thinking',
        data: String(raw.data ?? ''),
      } satisfies RedactedThinkingBlock;
    } else {
      block = { type: 'text', text: String(raw.text ?? '') } satisfies TextBlock;
    }

    this.blocks[index] = { block, jsonBuffer: '' };
  }

  private handleBlockDelta(data: Record<string, unknown>): void {
    const index = Number(data.index ?? 0);
    const delta = data.delta as Record<string, unknown> | undefined;
    const entry = this.blocks[index];
    if (!delta || !entry) return;

    if (delta.type === 'text_delta' && entry.block.type === 'text') {
      const text = String(delta.text ?? '');
      entry.block.text += text;
      this.callbacks.onTextDelta?.(text);
    } else if (delta.type === 'thinking_delta' && entry.block.type === 'thinking') {
      const text = String(delta.thinking ?? '');
      entry.block.thinking += text;
      this.callbacks.onThinkingDelta?.(text);
    } else if (delta.type === 'signature_delta' && entry.block.type === 'thinking') {
      // Arrives just before content_block_stop. Dropping it produces a block
      // the API refuses to accept back, so the *next* request 400s — a failure
      // that only shows up on a live model, on the second turn of a tool loop.
      entry.block.signature = (entry.block.signature ?? '') + String(delta.signature ?? '');
    } else if (delta.type === 'input_json_delta') {
      entry.jsonBuffer += String(delta.partial_json ?? '');
    }
  }

  private handleBlockStop(data: Record<string, unknown>): void {
    const index = Number(data.index ?? 0);
    const entry = this.blocks[index];
    if (!entry || entry.block.type !== 'tool_use') return;

    if (entry.jsonBuffer.length === 0) {
      entry.block.input = {};
      return;
    }
    try {
      // Always JSON.parse — never string-match the serialized input. Escaping
      // of unicode and forward slashes varies between models.
      entry.block.input = JSON.parse(entry.jsonBuffer);
    } catch {
      // Leave it unparsed; the schema guard will reject it and the model gets a
      // readable validation error rather than a crash here.
      entry.block.input = { __unparsed: entry.jsonBuffer };
    }
  }

  private handleMessageDelta(data: Record<string, unknown>): void {
    const delta = data.delta as Record<string, unknown> | undefined;
    if (delta) {
      if (typeof delta.stop_reason === 'string') {
        this.stopReason = delta.stop_reason as StopReason;
      }
      const details = delta.stop_details as Record<string, unknown> | null | undefined;
      if (details && details.type === 'refusal') {
        this.stopDetails = {
          type: 'refusal',
          category: (details.category as string | null) ?? null,
          explanation: details.explanation as string | undefined,
        };
      }
    }
    this.usage = mergeUsage(this.usage, data.usage);
  }

  /**
   * A stream that ended without `message_stop` was truncated. Returning the
   * partial content as if it were a finished turn is how a truncated tool call
   * becomes a silently wrong answer, so this throws instead.
   */
  finish(): ModelTurn {
    if (!this.sawMessageStop) {
      throw new AgentError(
        'network',
        'Stream ended before message_stop — response was truncated',
      );
    }
    return {
      model: this.model ?? 'claude-opus-5-5',
      content: this.blocks
        .filter(Boolean)
        .map((entry) => entry.block)
        // An empty text block is legal to receive and illegal to send back:
        // the API rejects it on the next turn of the loop.
        .filter((block) => block.type !== 'text' || block.text.length > 0),
      stopReason: this.stopReason ?? 'end_turn',
      stopDetails: this.stopDetails,
      usage: this.usage,
    };
  }

  /** Best-effort partial turn, used only for diagnostics on a failed stream. */
  partial(): Pick<ModelTurn, 'content' | 'usage'> {
    return {
      content: this.blocks.filter(Boolean).map((entry) => entry.block),
      usage: this.usage,
    };
  }
}

/**
 * A mid-stream `error` event carries the same `type` an HTTP error body would.
 * Overload and server faults are transient and must stay retryable — filing
 * them all under `unknown` would turn a brief capacity blip into a failed run
 * with no retry and no fallback.
 */
function classifyStreamError(type: string | undefined): ErrorClass {
  switch (type) {
    case 'rate_limit_error':
      return 'rate_limit';
    case 'timeout_error':
      return 'timeout';
    case 'overloaded_error':
    case 'api_error':
      return 'network';
    default:
      return 'unknown';
  }
}

function mergeUsage(current: Usage, raw: unknown): Usage {
  if (!raw || typeof raw !== 'object') return current;
  const usage = raw as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' ? value : fallback;

  return {
    inputTokens: num(usage.input_tokens, current.inputTokens),
    outputTokens: num(usage.output_tokens, current.outputTokens),
    cacheReadInputTokens: num(
      usage.cache_read_input_tokens,
      current.cacheReadInputTokens,
    ),
    cacheCreationInputTokens: num(
      usage.cache_creation_input_tokens,
      current.cacheCreationInputTokens,
    ),
  };
}

export function textOf(content: ContentBlock[]): string {
  return content
    .filter((block): block is TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export function thinkingOf(content: ContentBlock[]): string {
  return content
    .filter((block): block is ThinkingBlock => block.type === 'thinking')
    .map((block) => block.thinking)
    .join('');
}

export function toolUsesOf(content: ContentBlock[]): ToolUseBlock[] {
  return content.filter((block): block is ToolUseBlock => block.type === 'tool_use');
}
