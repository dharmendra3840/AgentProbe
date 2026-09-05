/**
 * Model proxy (PRD NFR-2).
 *
 * The only reason this process exists is that a React Native bundle is
 * readable. Anything shipped in it — including an API key in a `.env` that
 * Expo inlines at build time — is published. So the device gets an endpoint,
 * and the key stays here.
 *
 * The proxy is also the right place for the guardrails a client cannot be
 * trusted to enforce: a model allowlist and an output cap. A compromised or
 * modified client should not be able to bill the account for a 128K-token
 * completion on a model nobody approved.
 */

import { serve } from '@hono/node-server';
import { Hono } from 'hono';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

const ALLOWED_MODELS = new Set([
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-haiku-4-5',
]);

const MAX_OUTPUT_TOKENS = 16_000;
const PORT = Number(process.env.PROXY_PORT ?? 8787);

const app = new Hono();

app.get('/health', (c) =>
  c.json({ ok: true, mode: 'proxy', keyConfigured: Boolean(process.env.ANTHROPIC_API_KEY) }),
);

app.post('/v1/agent/stream', async (c) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return c.json(
      {
        error: {
          type: 'configuration_error',
          message:
            'ANTHROPIC_API_KEY is not set on the proxy. Start the mock server instead: npm run mock:server',
        },
      },
      500,
    );
  }

  const body = await c.req.json<Record<string, unknown>>();

  const model = String(body.model ?? '');
  if (!ALLOWED_MODELS.has(model)) {
    return c.json(
      {
        error: {
          type: 'invalid_request_error',
          message: `Model "${model}" is not allowed by this proxy.`,
        },
      },
      400,
    );
  }

  const requestedMaxTokens = Number(body.max_tokens ?? 4_000);
  const payload = {
    ...body,
    model,
    stream: true,
    max_tokens: Math.min(
      Number.isFinite(requestedMaxTokens) ? requestedMaxTokens : 4_000,
      MAX_OUTPUT_TOKENS,
    ),
  };

  let upstream: Response;
  try {
    upstream = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return c.json(
      { error: { type: 'api_error', message: `Upstream unreachable: ${String(err)}` } },
      502,
    );
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text();
    // `retry-after` is forwarded deliberately: the client's backoff honours it,
    // and swallowing it here would turn a polite rate limit into a stampede.
    const retryAfter = upstream.headers.get('retry-after');
    return new Response(detail, {
      status: upstream.status,
      headers: retryAfter
        ? { 'content-type': 'application/json', 'retry-after': retryAfter }
        : { 'content-type': 'application/json' },
    });
  }

  return new Response(upstream.body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  });
});

serve({ fetch: app.fetch, port: PORT }, (info) => {
  // eslint-disable-next-line no-console
  console.log(
    `[proxy] listening on http://localhost:${info.port} ` +
      `(key ${process.env.ANTHROPIC_API_KEY ? 'configured' : 'MISSING'})`,
  );
});

export { app };
