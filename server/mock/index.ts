/**
 * Process entrypoint for the mock model server.
 *
 * Serves the same `/v1/agent/stream` contract as the real proxy, so the phone
 * cannot tell the difference — which is what makes an offline demo possible.
 */

import { serve } from '@hono/node-server';

import { createMockApp } from './app';

const PORT = Number(process.env.MOCK_PORT ?? 8788);

const app = createMockApp();

serve({ fetch: app.fetch, port: PORT }, (info) => {
  // eslint-disable-next-line no-console
  console.log(
    `[mock] model server on http://localhost:${info.port} ` +
      `(deterministic=${process.env.MOCK_DETERMINISTIC === '1'}, ` +
      `faultRate=${process.env.MOCK_FAULT_RATE ?? 0})`,
  );
});
