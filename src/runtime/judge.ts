/**
 * Picks the judge for llmJudge assertions (FR-4.3) to match the model mode:
 * scripted (keyword match, free, offline) with the scripted model, and the
 * proxy's /v1/judge — a real model call — in live mode.
 */

import type { JudgeClient } from '@/core/evals/judge';
import { createProxyJudgeClient } from '@/core/evals/judge-http';
import { scriptedJudge } from '@/core/evals/scripted-judge';

import type { RuntimeSettings } from './agent';

export function createJudgeClient(
  settings: Pick<RuntimeSettings, 'useMockModel' | 'baseUrl' | 'proxyToken'>,
): JudgeClient {
  return settings.useMockModel
    ? scriptedJudge
    : createProxyJudgeClient(settings.baseUrl, settings.proxyToken ?? '');
}
