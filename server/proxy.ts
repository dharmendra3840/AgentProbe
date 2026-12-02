/**
 * Process entrypoint for the model proxy (PRD NFR-2). The behaviour lives in
 * `proxy-app.ts`; this file only reads the environment and listens.
 *
 *   ANTHROPIC_API_KEY  required — never leaves this machine
 *   PROXY_TOKEN        recommended — the app must present it (Settings → Proxy)
 *   PROXY_PORT         default 8787
 */

import { serve } from '@hono/node-server';

import { createProxyApp } from './proxy-app';

const PORT = Number(process.env.PROXY_PORT ?? 8787);
const token = process.env.PROXY_TOKEN?.trim() || undefined;

const app = createProxyApp({ apiKey: process.env.ANTHROPIC_API_KEY, token });

serve({ fetch: app.fetch, port: PORT }, (info) => {
  /* eslint-disable no-console */
  console.log(
    `[proxy] listening on http://localhost:${info.port} ` +
      `(key ${process.env.ANTHROPIC_API_KEY ? 'configured' : 'MISSING'})`,
  );
  if (!token) {
    console.warn(
      '[proxy] PROXY_TOKEN is not set: anyone who can reach this port can spend your API key. ' +
        'Set PROXY_TOKEN and enter the same value in the app under Settings.',
    );
  }
  /* eslint-enable no-console */
});

export { app };
