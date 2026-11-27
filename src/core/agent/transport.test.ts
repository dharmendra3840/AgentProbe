import { describe, expect, it } from 'vitest';

import { ChaosEngine } from '../chaos/engine';
import type { ChaosProfile, Message } from '../types';
import { BUILT_IN_TOOLS, toWireTools } from './tools';
import {
  buildRequestBody,
  HttpModelTransport,
  type HttpStreamer,
  type ModelRequest,
} from './transport';

const request = (patch: Partial<ModelRequest> = {}): ModelRequest => ({
  model: 'claude-opus-5',
  system: 'You are a test agent.',
  messages: [{ role: 'user', content: 'hi' }],
  tools: toWireTools(BUILT_IN_TOOLS),
  effort: 'medium',
  maxTokens: 8_000,
  ...patch,
});

describe('buildRequestBody', () => {
  it('asks for adaptive thinking and an effort level on models that support them', () => {
    for (const model of ['claude-opus-5', 'claude-sonnet-5'] as const) {
      const body = buildRequestBody(request({ model, effort: 'high' }));
      expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
      expect(body.output_config).toEqual({ effort: 'high' });
    }
  });

  it('omits both for Haiku 4.5, which rejects them with a 400', () => {
    // The last rung of the fallback ladder. One fixed request body would make
    // the fallback that only runs during an outage fail every single time.
    const body = buildRequestBody(request({ model: 'claude-haiku-4-5' }));
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('output_config');
    expect(body.model).toBe('claude-haiku-4-5');
  });

  it('keeps thinking blocks, signature included, for the model that wrote them', () => {
    const messages: Message[] = [
      { role: 'user', content: 'weather?' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Need the tool.', signature: 'sig-1' },
          { type: 'tool_use', id: 'tu_1', name: 'getWeather', input: { location: 'Delhi' } },
        ],
      },
    ];

    const body = buildRequestBody(request({ messages }));
    expect(body.messages).toEqual(messages);
  });

  it('leaves thinking blocks out of a request to a model running without thinking', () => {
    const messages: Message[] = [
      { role: 'user', content: 'weather?' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Need the tool.', signature: 'sig-1' },
          { type: 'redacted_thinking', data: 'opaque' },
          { type: 'tool_use', id: 'tu_1', name: 'getWeather', input: { location: 'Delhi' } },
        ],
      },
    ];

    const body = buildRequestBody(request({ model: 'claude-haiku-4-5', messages }));
    const assistant = (body.messages as Message[])[1];
    expect((assistant.content as { type: string }[]).map((block) => block.type)).toEqual([
      'tool_use',
    ]);
    // The caller's history is not mutated — the next rung up may need it whole.
    expect((messages[1].content as unknown[]).length).toBe(3);
  });

  it('puts the cache breakpoint on the stable system prefix', () => {
    const body = buildRequestBody(request());
    expect(body.system).toEqual([
      { type: 'text', text: 'You are a test agent.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(body.stream).toBe(true);
  });
});

describe('HttpModelTransport', () => {
  const slow3g: ChaosProfile = {
    id: 'slow',
    name: 'slow',
    injectors: [{ id: 'slow-3g', enabled: true, probability: 1 }],
  };

  it('abandons injected latency as soon as the run is cancelled', async () => {
    let requested = false;
    const streamer: HttpStreamer = async () => {
      requested = true;
      throw new Error('should not be reached');
    };
    const transport = new HttpModelTransport('http://mock.local', streamer);
    const controller = new AbortController();

    const startedAt = Date.now();
    const pending = transport.stream(request(), {
      idleTimeoutMs: 1_000,
      signal: controller.signal,
      chaos: new ChaosEngine(slow3g, () => 0),
    });
    setTimeout(() => controller.abort(), 15);

    // The injector adds two seconds; Stop must not wait them out.
    await expect(pending).rejects.toMatchObject({ name: 'CancelledError' });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(requested).toBe(false);
  });

  it('classifies an HTTP failure and carries retry-after through', async () => {
    const streamer: HttpStreamer = async () => ({
      status: 429,
      getHeader: (name) => (name === 'retry-after' ? '3' : null),
      chunks: (async function* () {
        yield '{"error":{"type":"rate_limit_error"}}';
      })(),
    });
    const transport = new HttpModelTransport('http://mock.local', streamer);

    await expect(
      transport.stream(request(), { idleTimeoutMs: 1_000 }),
    ).rejects.toMatchObject({ taxonomy: 'rate_limit', retryAfterSec: 3, status: 429 });
  });
});
