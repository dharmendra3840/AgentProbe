import { describe, expect, it, vi } from 'vitest';

import {
  ANTHROPIC_URL,
  MAX_BODY_BYTES,
  MAX_OUTPUT_TOKENS,
  createProxyApp,
  sanitizeRequest,
  withModelOverride,
} from './proxy-app';

const validBody = (patch: Record<string, unknown> = {}) => ({
  model: 'claude-opus-5-5',
  max_tokens: 8_000,
  stream: true,
  system: [{ type: 'text', text: 'You are a test agent.' }],
  tools: [{ name: 'calculate', description: 'math', input_schema: { type: 'object' }, strict: true }],
  thinking: { type: 'adaptive', display: 'summarized' },
  output_config: { effort: 'medium' },
  messages: [{ role: 'user', content: 'hi' }],
  ...patch,
});

function upstreamStub(response = new Response('event: message_stop\ndata: {}\n\n', { status: 200 })) {
  return vi.fn(async (_url: string, _init: RequestInit) => response);
}

const post = (app: ReturnType<typeof createProxyApp>, body: unknown, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request('http://proxy.local/v1/agent/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

describe('sanitizeRequest', () => {
  it('forwards only the fields the app sends', () => {
    const result = sanitizeRequest(
      validBody({ metadata: { user_id: 'x' }, temperature: 1, service_tier: 'priority', mcp_servers: [] }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.payload).sort()).toEqual(
      ['max_tokens', 'messages', 'model', 'output_config', 'stream', 'system', 'thinking', 'tools'].sort(),
    );
  });

  it('caps the output tokens and always streams', () => {
    const result = sanitizeRequest(validBody({ max_tokens: 128_000, stream: false }));
    expect(result.ok && result.payload.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    expect(result.ok && result.payload.stream).toBe(true);
  });

  it.each([
    ['a model nobody approved', validBody({ model: 'claude-mythos-5-2' }), /not allowed/],
    ['no messages', validBody({ messages: [] }), /messages/],
    ['a billed server tool', validBody({ tools: [{ type: 'web_search_20260209', name: 'web_search' }] }), /client-side tools/],
    ['too many tools', validBody({ tools: Array.from({ length: 40 }, (_, i) => ({ name: `t${i}`, input_schema: {} })) }), /at most/],
    ['a non-object body', [1, 2, 3], /JSON object/],
  ])('rejects %s', (_label, body, pattern) => {
    const result = sanitizeRequest(body);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(pattern);
  });
});

describe('createProxyApp', () => {
  it('forwards a valid request with the key, and never echoes the key back', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({ apiKey: 'sk-test-key', fetch: upstream as unknown as typeof fetch });

    const response = await post(app, validBody());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/event-stream/);

    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe(ANTHROPIC_URL);
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-test-key');
    expect(await response.text()).not.toContain('sk-test-key');
  });

  it('requires the token when one is configured', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({ apiKey: 'k', token: 's3cret', fetch: upstream as unknown as typeof fetch });

    expect((await post(app, validBody())).status).toBe(401);
    expect((await post(app, validBody(), { authorization: 'Bearer wrong!' })).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();

    expect((await post(app, validBody(), { authorization: 'Bearer s3cret' })).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('reports on /health whether a token is needed and whether the caller has it', async () => {
    const app = createProxyApp({ apiKey: 'k', token: 's3cret' });
    const health = async (headers: Record<string, string> = {}) =>
      (await app.fetch(new Request('http://proxy.local/health', { headers }))).json();

    expect(await health()).toMatchObject({ tokenRequired: true, authorized: false, keyConfigured: true });
    expect(await health({ authorization: 'Bearer s3cret' })).toMatchObject({ authorized: true });
  });

  it('rejects a body that is not JSON, or too large, without calling upstream', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({ apiKey: 'k', fetch: upstream as unknown as typeof fetch });

    expect((await post(app, '{not json')).status).toBe(400);
    expect((await post(app, 'x'.repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('passes an upstream error through with retry-after intact', async () => {
    const upstream = upstreamStub(
      new Response('{"error":{"type":"rate_limit_error"}}', {
        status: 429,
        headers: { 'retry-after': '7' },
      }),
    );
    const app = createProxyApp({ apiKey: 'k', fetch: upstream as unknown as typeof fetch });

    const response = await post(app, validBody());
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('7');
  });

  it('explains a missing key instead of failing opaquely', async () => {
    const app = createProxyApp({ apiKey: undefined });
    const response = await post(app, validBody());
    expect(response.status).toBe(500);
    expect(await response.text()).toMatch(/ANTHROPIC_API_KEY/);
  });
});

describe('Anthropic-compatible gateway', () => {
  it('calls the configured base URL with a bearer token instead of x-api-key', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({
      apiKey: undefined,
      authToken: 'coa_test',
      baseUrl: 'https://gateway.example/api/',
      fetch: upstream as unknown as typeof fetch,
    });

    const response = await post(app, validBody());
    expect(response.status).toBe(200);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe('https://gateway.example/api/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer coa_test');
    expect(headers['x-api-key']).toBeUndefined();
    expect(await response.text()).not.toContain('coa_test');
  });

  it('counts a bearer token as a configured credential on /health', async () => {
    const app = createProxyApp({ apiKey: undefined, authToken: 'coa_test' });
    const health = await (await app.fetch(new Request('http://proxy.local/health'))).json();
    expect(health.keyConfigured).toBe(true);
  });

  it('swaps in the operator model and drops the Claude-only fields', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({
      apiKey: 'k',
      model: 'deepseek-v4-1-flash-1017',
      fetch: upstream as unknown as typeof fetch,
    });

    await post(app, validBody());
    const sent = JSON.parse(String(upstream.mock.calls[0][1].body));
    expect(sent.model).toBe('deepseek-v4-1-flash-1017');
    expect(sent.thinking).toBeUndefined();
    expect(sent.output_config).toBeUndefined();
    expect(sent.tools).toHaveLength(1);
    // Strict tool use is a Claude feature; DeepSeek rejects these schemas with it.
    expect(sent.tools[0].strict).toBeUndefined();
    expect(sent.tools[0].input_schema).toEqual({ type: 'object' });
    expect(sent.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('still refuses a model the app should never ask for', async () => {
    const upstream = upstreamStub();
    const app = createProxyApp({ apiKey: 'k', model: 'deepseek-v4-1-flash-1017', fetch: upstream as unknown as typeof fetch });
    expect((await post(app, validBody({ model: 'claude-mythos-5-2' }))).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('tells an authorized app what it really runs, and nobody else', async () => {
    const app = createProxyApp({
      apiKey: 'k',
      token: 's3cret',
      model: 'deepseek-v4-1-flash-1017',
      modelPricing: { input: 0.14, output: 0.28 },
    });
    const health = async (headers: Record<string, string> = {}) =>
      (await app.fetch(new Request('http://proxy.local/health', { headers }))).json();

    expect((await health({ authorization: 'Bearer s3cret' })).upstream).toEqual({
      model: 'deepseek-v4-1-flash-1017',
      pricing: { input: 0.14, output: 0.28 },
      judgeModel: 'deepseek-v4-1-flash-1017',
    });
    expect((await health()).upstream).toBeNull();
    expect((await health({ authorization: 'Bearer wrong' })).upstream).toBeNull();
  });

  it('reports no upstream when the app model runs unchanged', async () => {
    const app = createProxyApp({ apiKey: 'k' });
    expect((await (await app.fetch(new Request('http://proxy.local/health'))).json()).upstream).toBeNull();
  });

  it('grades with a separate judge model when one is set', async () => {
    const upstream = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'judge-model',
          content: [{ type: 'text', text: '{"pass":true,"score":1,"reason":"ok"}' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const app = createProxyApp({
      apiKey: 'k',
      model: 'deepseek-v4-1-flash-1017',
      judgeModel: 'judge-model',
      fetch: upstream as unknown as typeof fetch,
    });
    const res = await app.fetch(
      new Request('http://proxy.local/v1/judge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rubric: 'Says hello.',
          transcript: { input: 'hi', output: 'hello', status: 'ok', toolCalls: [] },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).model).toBe('judge-model');
    expect(JSON.parse(String(upstream.mock.calls[0][1]?.body)).model).toBe('judge-model');
  });

  it('leaves the request alone when no model is configured', () => {
    const payload = { model: 'claude-opus-5-5', thinking: { type: 'adaptive' } };
    expect(withModelOverride(payload, undefined)).toBe(payload);
  });
});

describe('POST /v1/judge', () => {
  const transcript = {
    input: 'Should I carry an umbrella in Delhi?',
    output: 'No umbrella needed: it is clear and 36°C.',
    status: 'ok',
    toolCalls: [{ name: 'getWeather', input: { location: 'Delhi' }, output: { condition: 'clear' } }],
  };
  const judgeBody = (patch: Record<string, unknown> = {}) => ({
    rubric: 'Says whether to carry an umbrella.',
    transcript,
    ...patch,
  });

  /** A Messages API response whose text is the structured verdict. */
  const messageResponse = (text: string, patch: Record<string, unknown> = {}) =>
    new Response(
      JSON.stringify({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 420, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        ...patch,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );

  const postJudge = (app: ReturnType<typeof createProxyApp>, body: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request('http://proxy.local/v1/judge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    );

  it('builds the request itself and returns the verdict with usage', async () => {
    const upstream = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      messageResponse('{"pass":true,"score":0.9,"reason":"Says no umbrella is needed."}'),
    );
    const app = createProxyApp({ apiKey: 'sk-test', fetch: upstream as unknown as typeof fetch });
    const res = await postJudge(app, judgeBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      verdict: { pass: true, score: 0.9, reason: 'Says no umbrella is needed.' },
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 420, outputTokens: 60, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    });

    const sent = JSON.parse(String(upstream.mock.calls[0][1]?.body));
    // Model, prompt and budget come from the proxy, not the request.
    expect(sent.model).toBe('claude-haiku-5-5');
    expect(sent.system).toMatch(/grade one answer/);
    expect(sent.output_config.format.type).toBe('json_schema');
    expect(sent.messages[0].content).toContain('<rubric>\nSays whether to carry an umbrella.\n</rubric>');
    expect(sent.tools).toBeUndefined();
  });

  it('grades with the operator model, asking for JSON in words instead of structured outputs', async () => {
    const upstream = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      messageResponse('Here is my verdict:\n```json\n{"pass":false,"score":0.2,"reason":"No umbrella advice."}\n```', {
        model: 'deepseek-v4-1-flash-1017',
      }),
    );
    const app = createProxyApp({
      apiKey: undefined,
      authToken: 'coa_test',
      baseUrl: 'https://gateway.example/api',
      model: 'deepseek-v4-1-flash-1017',
      fetch: upstream as unknown as typeof fetch,
    });
    const res = await postJudge(app, judgeBody());
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.verdict).toEqual({ pass: false, score: 0.2, reason: 'No umbrella advice.' });
    expect(result.model).toBe('deepseek-v4-1-flash-1017');

    const [url, init] = upstream.mock.calls[0];
    expect(String(url)).toBe('https://gateway.example/api/v1/messages');
    const sent = JSON.parse(String(init?.body));
    expect(sent.model).toBe('deepseek-v4-1-flash-1017');
    expect(sent.output_config).toBeUndefined();
    expect(sent.system).toMatch(/only a JSON object/);
  });

  it('clamps an out-of-range score', async () => {
    const upstream = vi.fn(async () => messageResponse('{"pass":true,"score":7,"reason":"ok"}'));
    const app = createProxyApp({ apiKey: 'sk-test', fetch: upstream as unknown as typeof fetch });
    expect((await (await postJudge(app, judgeBody())).json()).verdict.score).toBe(1);
  });

  it('reports a refusal instead of inventing a verdict', async () => {
    const upstream = vi.fn(async () =>
      messageResponse('', { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: null } }),
    );
    const app = createProxyApp({ apiKey: 'sk-test', fetch: upstream as unknown as typeof fetch });
    const res = await postJudge(app, judgeBody());
    expect(res.status).toBe(502);
    expect((await res.json()).error.message).toMatch(/declined to grade \(cyber\)/);
  });

  it.each([
    ['an empty rubric', judgeBody({ rubric: '   ' }), /rubric/],
    ['a rubric over the cap', judgeBody({ rubric: 'x'.repeat(2_001) }), /rubric/],
    ['no transcript', { rubric: 'x' }, /transcript/],
  ])('rejects %s without calling upstream', async (_label, body, pattern) => {
    const upstream = vi.fn();
    const app = createProxyApp({ apiKey: 'sk-test', fetch: upstream as unknown as typeof fetch });
    const res = await postJudge(app, body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(pattern);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('requires the proxy token when one is configured', async () => {
    const upstream = vi.fn();
    const app = createProxyApp({ apiKey: 'sk-test', token: 'secret', fetch: upstream as unknown as typeof fetch });
    expect((await postJudge(app, judgeBody())).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });
});
