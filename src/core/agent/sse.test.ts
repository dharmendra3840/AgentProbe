import { describe, expect, it, vi } from 'vitest';

import { MessageAccumulator, SseParser, textOf, thinkingOf, toolUsesOf } from './sse';

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

describe('SseParser', () => {
  it('parses a complete frame', () => {
    const parser = new SseParser();
    const events = parser.push(frame('message_stop', { type: 'message_stop' }));
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('message_stop');
  });

  it('buffers a frame split across chunk boundaries', () => {
    const parser = new SseParser();
    const full = frame('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: 'hello' },
    });

    // The realistic case: a TCP read lands mid-JSON. A parser that assumes one
    // chunk equals one frame drops content here, silently.
    const split = Math.floor(full.length / 2);
    expect(parser.push(full.slice(0, split))).toHaveLength(0);
    const events = parser.push(full.slice(split));
    expect(events).toHaveLength(1);
    expect((events[0].data as { delta: { text: string } }).delta.text).toBe('hello');
  });

  it('parses several frames arriving in one chunk', () => {
    const parser = new SseParser();
    const events = parser.push(frame('ping', {}) + frame('message_stop', {}));
    expect(events).toHaveLength(2);
  });

  it('reports pending bytes when a stream is cut mid-frame', () => {
    const parser = new SseParser();
    parser.push('event: content_block_delta\ndata: {"index":0');
    expect(parser.pending.length).toBeGreaterThan(0);
  });

  it('ignores comments and blank lines', () => {
    const parser = new SseParser();
    expect(parser.push(': keep-alive\n\n')).toHaveLength(0);
  });

  it('throws on a complete but malformed payload rather than dropping it', () => {
    const parser = new SseParser();
    expect(() => parser.push('event: x\ndata: {not json}\n\n')).toThrow(/Malformed SSE/);
  });
});

describe('MessageAccumulator', () => {
  function feed(accumulator: MessageAccumulator, frames: [string, unknown][]) {
    const parser = new SseParser();
    for (const [event, data] of frames) {
      for (const parsed of parser.push(frame(event, data))) accumulator.handle(parsed);
    }
  }

  const completeTextTurn: [string, unknown][] = [
    ['message_start', { message: { model: 'claude-opus-5', usage: { input_tokens: 100 } } }],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Delhi: ' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: '36C.' } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }],
    ['message_stop', {}],
  ];

  it('assembles streamed text and usage', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, completeTextTurn);

    const turn = accumulator.finish();
    expect(textOf(turn.content)).toBe('Delhi: 36C.');
    expect(turn.stopReason).toBe('end_turn');
    expect(turn.usage.inputTokens).toBe(100);
    expect(turn.usage.outputTokens).toBe(12);
    expect(turn.model).toBe('claude-opus-5');
  });

  it('emits text deltas for live rendering', () => {
    const onTextDelta = vi.fn();
    const accumulator = new MessageAccumulator({ onTextDelta });
    feed(accumulator, completeTextTurn);
    expect(onTextDelta).toHaveBeenCalledTimes(2);
    expect(onTextDelta).toHaveBeenCalledWith('Delhi: ');
  });

  it('reassembles tool arguments from partial JSON fragments', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, [
      ['message_start', { message: { model: 'claude-opus-5' } }],
      [
        'content_block_start',
        { index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: 'getWeather' } },
      ],
      // Each fragment is invalid JSON on its own — parsing early would throw.
      ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"loc' } }],
      ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: 'ation":"De' } }],
      ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: 'lhi","unit":"c"}' } }],
      ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'tool_use' } }],
      ['message_stop', {}],
    ]);

    const [toolUse] = toolUsesOf(accumulator.finish().content);
    expect(toolUse.name).toBe('getWeather');
    expect(toolUse.input).toEqual({ location: 'Delhi', unit: 'c' });
  });

  it('keeps unparsable tool arguments as data instead of throwing', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, [
      ['message_start', { message: { model: 'claude-opus-5' } }],
      ['content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't', name: 'x' } }],
      ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{oops' } }],
      ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'tool_use' } }],
      ['message_stop', {}],
    ]);

    // The schema guard rejects this and hands the model a readable error;
    // throwing here would kill the run over a recoverable mistake.
    const [toolUse] = toolUsesOf(accumulator.finish().content);
    expect(toolUse.input).toEqual({ __unparsed: '{oops' });
  });

  it('collects thinking blocks separately from answer text', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, [
      ['message_start', { message: { model: 'claude-opus-5' } }],
      ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Planning.' } }],
      ['content_block_stop', { index: 0 }],
      ['content_block_start', { index: 1, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Answer.' } }],
      ['content_block_stop', { index: 1 }],
      ['message_delta', { delta: { stop_reason: 'end_turn' } }],
      ['message_stop', {}],
    ]);

    const turn = accumulator.finish();
    expect(thinkingOf(turn.content)).toBe('Planning.');
    expect(textOf(turn.content)).toBe('Answer.');
  });

  it('captures a refusal with its category', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, [
      ['message_start', { message: { model: 'claude-opus-5' } }],
      [
        'message_delta',
        { delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } } },
      ],
      ['message_stop', {}],
    ]);

    const turn = accumulator.finish();
    expect(turn.stopReason).toBe('refusal');
    expect(turn.stopDetails?.category).toBe('cyber');
  });

  it('throws when the stream ends before message_stop', () => {
    const accumulator = new MessageAccumulator();
    feed(accumulator, completeTextTurn.slice(0, -1));

    // Returning the partial turn as if it were finished is how a truncated
    // tool call becomes a confidently wrong answer.
    expect(accumulator.complete).toBe(false);
    expect(() => accumulator.finish()).toThrow(/truncated/i);
    expect(textOf(accumulator.partial().content)).toBe('Delhi: 36C.');
  });

  it('surfaces a stream-level error event', () => {
    const accumulator = new MessageAccumulator();
    expect(() =>
      accumulator.handle({ event: 'error', data: { error: { message: 'overloaded' } } }),
    ).toThrow('overloaded');
  });

  it('ignores ping and unknown events', () => {
    const accumulator = new MessageAccumulator();
    expect(() => accumulator.handle({ event: 'ping', data: {} })).not.toThrow();
    expect(() => accumulator.handle({ event: 'future_event', data: {} })).not.toThrow();
  });
});
