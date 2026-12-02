import { describe, expect, it, vi } from 'vitest';

import { ANTHROPIC_URL, MAX_BODY_BYTES, MAX_OUTPUT_TOKENS, createProxyApp, sanitizeRequest } from './proxy-app';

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
