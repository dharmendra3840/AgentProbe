import { describe, expect, it, vi } from 'vitest';

import type { Run, Span } from '../types';
import { evaluateAssertion } from './assertions';
import { createJudge, judgeCostUsd, judgePrompt, normalizeVerdict, transcriptOf, type JudgeClient } from './judge';
import { createProxyJudgeClient } from './judge-http';
import { rubricTerms, scriptedJudge } from './scripted-judge';

const toolSpan = (patch: Partial<Span>): Span => ({
  id: 's1',
  runId: 'run_1',
  parentId: null,
  type: 'tool_call',
  name: 'getWeather',
  startedAt: 10,
  endedAt: 20,
  status: 'ok',
  attempt: 1,
  request: { location: 'Delhi' },
  response: { condition: 'rain', temperature: 24 },
  ...patch,
});

const makeRun = (patch: Partial<Run> = {}): Run => ({
  id: 'run_1',
  agentId: 'default',
  agentVersion: 1,
  input: 'Should I carry an umbrella in Delhi?',
  output: 'Yes, carry an umbrella: rain is expected.',
  status: 'ok',
  startedAt: 0,
  endedAt: 100,
  durationMs: 100,
  iterations: 2,
  totalCostUsd: 0.002,
  chaosProfileId: null,
  spans: [toolSpan({})],
  ...patch,
});

describe('transcriptOf / judgePrompt', () => {
  it('gives the judge the answer and the tool results, not the reasoning', () => {
    const failed = toolSpan({
      id: 's2',
      name: 'saveNote',
      status: 'error',
      response: undefined,
      error: { taxonomy: 'timeout', message: 'tool:saveNote timed out', retryable: true },
    });
    const transcript = transcriptOf(makeRun({ spans: [toolSpan({}), failed] }));
    expect(transcript.toolCalls).toEqual([
      { name: 'getWeather', input: { location: 'Delhi' }, output: { condition: 'rain', temperature: 24 } },
      { name: 'saveNote', input: { location: 'Delhi' }, error: 'tool:saveNote timed out' },
    ]);
    const prompt = judgePrompt('  Says to carry an umbrella.  ', transcript);
    expect(prompt.startsWith('<rubric>\nSays to carry an umbrella.\n</rubric>')).toBe(true);
    expect(prompt).toContain('"final_answer": "Yes, carry an umbrella: rain is expected."');
  });

  it('clamps scores and fills an empty reason', () => {
    expect(normalizeVerdict({ pass: true, score: 3, reason: ' ' })).toEqual({
      pass: true,
      score: 1,
      reason: 'No reason given.',
    });
    expect(normalizeVerdict({ pass: false, score: Number.NaN, reason: 'x' }).score).toBe(0);
  });
});

describe('createJudge', () => {
  it('records a judge span with its own cost, leaving the agent cost alone', async () => {
    const client: JudgeClient = async () => ({
      verdict: { pass: true, score: 0.9, reason: 'ok' },
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 50_000, outputTokens: 2_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    });
    const run = makeRun();
    const verdict = await createJudge(client, () => 500)('rubric', run);
    expect(verdict.pass).toBe(true);
    const span = run.spans.find((entry) => entry.type === 'judge')!;
    expect(span).toMatchObject({ name: 'judge:claude-haiku-5-5', status: 'ok', model: 'claude-haiku-5-5' });
    // 50K in at $0.10/M + 2K out at $0.50/M (under the 100K long-context line).
    expect(span.costUsd).toBeCloseTo(0.006, 6);
    expect(run.totalCostUsd).toBe(0.002);
    expect(judgeCostUsd([run])).toBeCloseTo(0.006, 6);
  });

  it('records a failed call and fails only that assertion', async () => {
    const client: JudgeClient = vi.fn(async () => {
      throw new Error('proxy down');
    });
    const run = makeRun();
    const result = await evaluateAssertion({ type: 'llmJudge', rubric: 'x' }, run, createJudge(client));
    expect(result.pass).toBe(false);
    expect(result.detail).toBe('judge unavailable: proxy down');
    expect(run.spans.find((entry) => entry.type === 'judge')?.status).toBe('error');
  });

  it('applies the assertion threshold to the score', async () => {
    const client: JudgeClient = async () => ({ verdict: { pass: true, score: 0.6, reason: 'partly' } });
    const judge = createJudge(client);
    expect((await evaluateAssertion({ type: 'llmJudge', rubric: 'x' }, makeRun(), judge)).pass).toBe(false);
    expect(
      (await evaluateAssertion({ type: 'llmJudge', rubric: 'x', threshold: 0.5 }, makeRun(), judge)).pass,
    ).toBe(true);
  });
});

describe('scriptedJudge', () => {
  it('drops instruction words and keeps quoted phrases whole', () => {
    expect(rubricTerms('Mentions whether to carry an "umbrella" and the temperature')).toEqual({
      phrases: ['umbrella'],
      words: ['carry', 'temperature'],
    });
  });

  it('passes when every term is in the answer or a tool result', async () => {
    const result = await scriptedJudge('Says to carry an umbrella and gives the temperature', transcriptOf(makeRun()));
    // "temperature" is only in the tool result, which counts.
    expect(result.verdict).toMatchObject({ pass: true, score: 1 });
    expect(result.model).toBeUndefined();
    expect(result.label).toMatch(/scripted/);
  });

  it('names what is missing', async () => {
    const result = await scriptedJudge('Mentions "Mumbai" and humidity', transcriptOf(makeRun()));
    expect(result.verdict.pass).toBe(false);
    expect(result.verdict.score).toBe(0);
    expect(result.verdict.reason).toBe('Scripted judge: missing "mumbai", "humidity".');
  });

  it('fails a run that did not finish, and a rubric with nothing to look for', async () => {
    expect((await scriptedJudge('umbrella', transcriptOf(makeRun({ status: 'failed' })))).verdict.pass).toBe(false);
    expect((await scriptedJudge('Should say whether it is', transcriptOf(makeRun()))).verdict.reason).toMatch(
      /names nothing to look for/,
    );
  });
});

describe('createProxyJudgeClient', () => {
  const transcript = transcriptOf(makeRun());

  it('posts the rubric and transcript with the token, and returns the result', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ verdict: { pass: true, score: 1, reason: 'ok' }, model: 'claude-haiku-5-5' }), {
        status: 200,
      }),
    );
    const client = createProxyJudgeClient('http://proxy.local:8787/', ' tok ', fetchImpl as unknown as typeof fetch);
    const result = await client('rubric', transcript);
    expect(result.verdict.pass).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://proxy.local:8787/v1/judge');
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init?.body))).toEqual({ rubric: 'rubric', transcript });
  });

  it.each([
    [404, {}, /no \/v1\/judge/],
    [502, { error: { message: 'The judge model declined to grade (cyber).' } }, /declined to grade/],
    [500, null, /HTTP 500/],
  ])('turns HTTP %i into a readable reason', async (status, body, pattern) => {
    const fetchImpl = vi.fn(async () => new Response(body === null ? 'oops' : JSON.stringify(body), { status }));
    const client = createProxyJudgeClient('http://p', '', fetchImpl as unknown as typeof fetch);
    await expect(client('r', transcript)).rejects.toThrow(pattern);
  });

  it('gives up when the proxy does not answer in time', async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const client = createProxyJudgeClient('http://p', '', fetchImpl as unknown as typeof fetch, 20);
    await expect(client('r', transcript)).rejects.toThrow(/did not answer in time/);
  });
});
