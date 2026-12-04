/**
 * Process entrypoint for the model proxy (PRD NFR-2). The behaviour lives in
 * `proxy-app.ts`; this file only reads the environment and listens.
 *
 *   ANTHROPIC_API_KEY     a key for api.anthropic.com — never leaves this machine
 *   ANTHROPIC_AUTH_TOKEN  or a bearer token for an Anthropic-compatible gateway
 *   ANTHROPIC_BASE_URL    that gateway's base URL (default https://api.anthropic.com)
 *   PROXY_MODEL           run every request on this model instead of the app's choice
 *   PROXY_TOKEN           recommended — the app must present it (Settings → Proxy)
 *   PROXY_PORT            default 8787
 */

import { serve } from '@hono/node-server';

import { createProxyApp, upstreamBaseUrl } from './proxy-app';

const PORT = Number(process.env.PROXY_PORT ?? 8787);
const token = process.env.PROXY_TOKEN?.trim() || undefined;

const env = (name: string) => process.env[name]?.trim() || undefined;
const apiKey = env('ANTHROPIC_API_KEY');
const authToken = env('ANTHROPIC_AUTH_TOKEN');
const model = env('PROXY_MODEL');

const app = createProxyApp({
  apiKey,
  authToken,
  baseUrl: env('ANTHROPIC_BASE_URL'),
  model,
  token,
});

serve({ fetch: app.fetch, port: PORT }, (info) => {
  /* eslint-disable no-console */
  console.log(
    `[proxy] listening on http://localhost:${info.port} ` +
      `(${apiKey ? 'API key' : authToken ? 'auth token' : 'credential MISSING'}, ` +
      `upstream ${upstreamBaseUrl(env('ANTHROPIC_BASE_URL'))}` +
      `${model ? `, every request runs on ${model}` : ''})`,
  );
  if (model) {
    console.warn(
      `[proxy] PROXY_MODEL is set: the app's cost figures use Claude pricing, so they are not accurate for ${model}.`,
    );
  }
  if (!token) {
    console.warn(
      '[proxy] PROXY_TOKEN is not set: anyone who can reach this port can spend your API key. ' +
        'Set PROXY_TOKEN and enter the same value in the app under Settings.',
    );
  }
  /* eslint-enable no-console */
});

export { app };
