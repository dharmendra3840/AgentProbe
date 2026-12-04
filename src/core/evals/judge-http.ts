/**
 * Calls the proxy's /v1/judge (FR-4.3). Lives in the core, free of React
 * Native, so the error handling is unit-tested.
 */

import { JudgeUnavailableError, type JudgeClient, type JudgeResult } from './judge';

/** A judge call is one short request; past this the proxy is not answering. */
export const JUDGE_TIMEOUT_MS = 90_000;

export function createProxyJudgeClient(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = JUDGE_TIMEOUT_MS,
): JudgeClient {
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/judge`;
  const bearer = token.trim();

  return async (rubric, transcript) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify({ rubric, transcript }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new JudgeUnavailableError(
        controller.signal.aborted
          ? 'the judge did not answer in time'
          : `could not reach the proxy (${err instanceof Error ? err.message : String(err)})`,
      );
    } finally {
      clearTimeout(timer);
    }

    const body = (await response.json().catch(() => null)) as
      | (JudgeResult & { error?: { message?: string } })
      | null;
    if (!response.ok || !body || !body.verdict) {
      // An older proxy without the route answers 404.
      if (response.status === 404) {
        throw new JudgeUnavailableError('this proxy has no /v1/judge; update and restart it');
      }
      throw new JudgeUnavailableError(body?.error?.message ?? `HTTP ${response.status}`);
    }
    return body;
  };
}
