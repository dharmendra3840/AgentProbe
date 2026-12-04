/**
 * Model proxy as a side-effect-free Hono app (PRD NFR-2).
 *
 * The only reason this process exists is that a React Native bundle is
 * readable. Anything shipped in it — including an API key in a `.env` that
 * Expo inlines at build time — is published. So the device gets an endpoint,
 * and the key stays here.
 *
 * Because the key is here, this is also the one place that can enforce what
 * the key is allowed to buy. A modified client, or anyone else on the same
 * network, must not be able to:
 *
 *   - call it at all, when a shared token is configured (`PROXY_TOKEN`);
 *   - pick a model nobody approved, or ask for a 128K-token completion;
 *   - add parameters the app never sends — server tools that bill per use,
 *     a different `system`, a batch of extra requests in one body.
 *
 * So the request body is rebuilt from an allowlist instead of forwarded.
 * Kept free of `serve()` so tests drive it through `app.fetch()`.
 */

import Anthropic from '@anthropic-ai/sdk';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

import { JudgeTranscriptSchema, MAX_RUBRIC_CHARS } from '../src/core/evals/judge';
import type { UpstreamModel, UpstreamPricing } from '../src/core/upstream';
import { createJudgeCaller, JudgeCallError } from './judge';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_URL = `${ANTHROPIC_BASE_URL}/v1/messages`;
const API_VERSION = '2023-06-01';

export const ALLOWED_MODELS = new Set([
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  // Earlier generation, still served; accepted so an older app build works.
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-haiku-4-5',
]);

export const MAX_OUTPUT_TOKENS = 16_000;
/** A conversation the app sends is kilobytes; this is generous headroom. */
export const MAX_BODY_BYTES = 2_000_000;
const MAX_TOOLS = 16;
const MAX_MESSAGES = 200;

/** Top-level fields the app sends. Anything else is dropped, not forwarded. */
const FORWARDED_FIELDS = [
  'system',
  'tools',
  'thinking',
  'output_config',
  'messages',
] as const;

export interface ProxyOptions {
  /** Sent as `x-api-key`, the way api.anthropic.com expects it. */
  apiKey: string | undefined;
  /**
   * Sent as `Authorization: Bearer`, the way most Anthropic-compatible
   * gateways expect it. Either credential is enough.
   */
  authToken?: string;
  /** An Anthropic-compatible gateway to call instead of api.anthropic.com. */
  baseUrl?: string;
  /**
   * Run every request on this model instead of the one the app asked for.
   * The app still has to ask for an allowed model; only the upstream changes.
   */
  model?: string;
  /** Its price, reported to the app so costs and the budget cap are real. */
  modelPricing?: UpstreamPricing;
  /** Grades llmJudge assertions; defaults to `model`. */
  judgeModel?: string;
  /** When set, every model request must present it. */
  token?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

const JudgeRequestSchema = z.object({
  rubric: z.string().trim().min(1).max(MAX_RUBRIC_CHARS),
  transcript: JudgeTranscriptSchema,
});

function errorBody(type: string, message: string) {
  return { error: { type, message } };
}

/** Constant-time comparison, so the token cannot be guessed byte by byte. */
function sameToken(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function presentedToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Validates and rebuilds a request body. Returns an error message for the
 * client, or the body to send upstream.
 */
export function sanitizeRequest(
  body: unknown,
): { ok: true; payload: Record<string, unknown> } | { ok: false; message: string } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const input = body as Record<string, unknown>;

  const model = String(input.model ?? '');
  if (!ALLOWED_MODELS.has(model)) {
    return { ok: false, message: `Model "${model}" is not allowed by this proxy.` };
  }

  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    return { ok: false, message: '`messages` must be a non-empty array.' };
  }
  if (input.messages.length > MAX_MESSAGES) {
    return { ok: false, message: `At most ${MAX_MESSAGES} messages per request.` };
  }

  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > MAX_TOOLS) {
      return { ok: false, message: `\`tools\` must be an array of at most ${MAX_TOOLS}.` };
    }
    // Only the app's own client-side tools. A server tool (web search, code
    // execution, …) is declared with a `type` and bills per use on this key.
    for (const tool of input.tools) {
      const entry = tool as Record<string, unknown> | null;
      if (
        !entry ||
        typeof entry.name !== 'string' ||
        typeof entry.input_schema !== 'object' ||
        (entry.type !== undefined && entry.type !== 'custom')
      ) {
        return { ok: false, message: 'Only client-side tools with an input_schema are allowed.' };
      }
    }
  }

  const requested = Number(input.max_tokens ?? 4_000);
  const payload: Record<string, unknown> = {
    model,
    stream: true,
    max_tokens: Math.max(1, Math.min(Number.isFinite(requested) ? requested : 4_000, MAX_OUTPUT_TOKENS)),
  };
  for (const field of FORWARDED_FIELDS) {
    if (input[field] !== undefined) payload[field] = input[field];
  }
  return { ok: true, payload };
}

/**
 * Swaps in the operator's model. The app built `thinking`, `output_config`
 * and `strict` tools for the Claude model it asked for; another model may
 * reject any of them with a 400, so they are dropped rather than guessed at.
 * Without `strict` the app's Zod check on every tool input still holds, so a
 * malformed call fails validation instead of reaching a tool.
 */
export function withModelOverride(
  payload: Record<string, unknown>,
  model: string | undefined,
): Record<string, unknown> {
  if (!model) return payload;
  const { thinking: _thinking, output_config: _outputConfig, ...rest } = payload;
  const tools = Array.isArray(rest.tools)
    ? rest.tools.map((tool) => {
        const { strict: _strict, ...loose } = tool as Record<string, unknown>;
        return loose;
      })
    : rest.tools;
  return { ...rest, ...(tools !== undefined ? { tools } : {}), model };
}

export function upstreamBaseUrl(baseUrl: string | undefined): string {
  return (baseUrl?.trim() || ANTHROPIC_BASE_URL).replace(/\/+$/, '');
}

export function createProxyApp(options: ProxyOptions) {
  const upstreamFetch = options.fetch ?? fetch;
  const baseUrl = upstreamBaseUrl(options.baseUrl);
  const credentialed = Boolean(options.apiKey || options.authToken);
  const judgeModel = options.judgeModel ?? options.model;
  const upstream: UpstreamModel | null = options.model
    ? {
        model: options.model,
        pricing: options.modelPricing ?? null,
        judgeModel: judgeModel ?? options.model,
      }
    : null;
  const credentialHeaders: Record<string, string> = options.apiKey
    ? { 'x-api-key': options.apiKey }
    : options.authToken
      ? { authorization: `Bearer ${options.authToken}` }
      : {};
  const app = new Hono();

  const authorized = (header: string | undefined) => {
    if (!options.token) return true;
    const presented = presentedToken(header);
    return presented !== null && sameToken(presented, options.token);
  };

  // Tells the app's "Test" button what is wrong without revealing anything
  // useful to a stranger: whether a token is needed, and whether theirs works.
  app.get('/health', (c) =>
    c.json({
      ok: true,
      mode: 'proxy',
      tokenRequired: Boolean(options.token),
      authorized: authorized(c.req.header('authorization')),
      keyConfigured: credentialed,
      // What the app's runs really execute on. Only for a caller with the
      // token: the operator's model and price are nobody else's business.
      upstream: authorized(c.req.header('authorization')) ? upstream : null,
    }),
  );

  app.post('/v1/agent/stream', async (c) => {
    if (!authorized(c.req.header('authorization'))) {
      return c.json(
        errorBody('authentication_error', 'Missing or wrong proxy token. Set it in the app under Settings.'),
        401,
      );
    }

    if (!credentialed) {
      return c.json(
        errorBody(
          'configuration_error',
          'Neither ANTHROPIC_API_KEY nor ANTHROPIC_AUTH_TOKEN is set on the proxy. Start the mock server instead: npm run mock:server',
        ),
        500,
      );
    }

    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) {
      return c.json(errorBody('invalid_request_error', 'Request body too large.'), 413);
    }

    let raw: string;
    let body: unknown;
    try {
      raw = await c.req.text();
      if (raw.length > MAX_BODY_BYTES) {
        return c.json(errorBody('invalid_request_error', 'Request body too large.'), 413);
      }
      body = JSON.parse(raw);
    } catch {
      return c.json(errorBody('invalid_request_error', 'Request body is not valid JSON.'), 400);
    }

    const checked = sanitizeRequest(body);
    if (!checked.ok) {
      return c.json(errorBody('invalid_request_error', checked.message), 400);
    }

    let upstream: Response;
    try {
      upstream = await upstreamFetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...credentialHeaders,
          'anthropic-version': API_VERSION,
        },
        body: JSON.stringify(withModelOverride(checked.payload, options.model)),
        // Stop billing for a stream the phone has already walked away from.
        signal: c.req.raw.signal,
      });
    } catch (err) {
      return c.json(errorBody('api_error', `Upstream unreachable: ${String(err)}`), 502);
    }

    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text();
      // `retry-after` is forwarded deliberately: the client's backoff honours
      // it, and swallowing it here would turn a polite rate limit into a
      // stampede.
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

  // Grades one transcript against a rubric (FR-4.3). The body carries only
  // the rubric and the transcript; model, prompt and budget are fixed here.
  const judge = credentialed
    ? createJudgeCaller(
        new Anthropic({
          // null, not undefined: undefined makes the SDK read the environment.
          apiKey: options.apiKey ?? null,
          authToken: options.apiKey ? null : (options.authToken ?? null),
          baseURL: baseUrl,
          ...(options.fetch ? { fetch: options.fetch } : {}),
          // One verdict is cheap to redo; the app shows a judge failure as a
          // failed assertion, so a short wait beats a long hang.
          maxRetries: 2,
          timeout: 60_000,
        }),
        judgeModel,
      )
    : null;

  app.post('/v1/judge', async (c) => {
    if (!authorized(c.req.header('authorization'))) {
      return c.json(
        errorBody('authentication_error', 'Missing or wrong proxy token. Set it in the app under Settings.'),
        401,
      );
    }
    if (!judge) {
      return c.json(
        errorBody('configuration_error', 'Neither ANTHROPIC_API_KEY nor ANTHROPIC_AUTH_TOKEN is set on the proxy.'),
        500,
      );
    }

    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) {
      return c.json(errorBody('invalid_request_error', 'Request body too large.'), 413);
    }
    let body: unknown;
    try {
      const raw = await c.req.text();
      if (raw.length > MAX_BODY_BYTES) {
        return c.json(errorBody('invalid_request_error', 'Request body too large.'), 413);
      }
      body = JSON.parse(raw);
    } catch {
      return c.json(errorBody('invalid_request_error', 'Request body is not valid JSON.'), 400);
    }

    const parsed = JudgeRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json(
        errorBody('invalid_request_error', `${issue.path.join('.') || 'body'}: ${issue.message}`),
        400,
      );
    }

    try {
      const result = await judge(parsed.data.rubric, parsed.data.transcript);
      return c.json(result);
    } catch (err) {
      if (err instanceof JudgeCallError) {
        return c.json(errorBody('judge_error', err.message), err.status as 502);
      }
      if (err instanceof Anthropic.APIError) {
        // Same status as upstream, so the app can tell a rate limit from an outage.
        // 529 (overloaded) has no Hono type; 503 tells the app the same thing.
        const upstream = err.status ?? 502;
        const status = (upstream === 529 ? 503 : upstream) as ContentfulStatusCode;
        return c.json(errorBody('upstream_error', err.message), status);
      }
      return c.json(errorBody('api_error', `Judge call failed: ${String(err)}`), 502);
    }
  });

  return app;
}
