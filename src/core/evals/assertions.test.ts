import { describe, expect, it, vi } from 'vitest';

import type { Run, Span } from '../types';
import {
  containsSubsequence,
  describeAssertion,
  evaluateAssertion,
  evaluateAssertions,
  readJsonPath,
} from './assertions';

function makeRun(patch: Partial<Run> = {}): Run {
  return {
    id: 'run_1',
    agentId: 'default',
    agentVersion: 1,
    input: 'test',
    output: 'Delhi: 36°C, clear.',
    status: 'ok',
    stopReason: 'end_turn',
    startedAt: 0,
    endedAt: 1_200,
    durationMs: 1_200,
    iterations: 2,
    totalCostUsd: 0.004,
    chaosProfileId: null,
    spans: [],
    ...patch,
  };
}

function toolSpan(name: string, startedAt: number, response?: unknown): Span {
  return {
    id: `spn_${name}_${startedAt}`,
    runId: 'run_1',
    parentId: null,
    type: 'tool_call',
    name,
    startedAt,
    endedAt: startedAt + 50,
    status: 'ok',
    attempt: 1,
    response,
  };
}

describe('containsSubsequence', () => {
  it('matches an in-order subsequence, ignoring extra calls between', () => {
    // Asserting the exact full sequence makes every case brittle to a harmless
    // extra lookup. What matters is that A happened before B.
    expect(containsSubsequence(['a', 'x', 'b'], ['a', 'b'])).toBe(true);
    expect(containsSubsequence(['b', 'a'], ['a', 'b'])).toBe(false);
    expect(containsSubsequence([], [])).toBe(true);
    expect(containsSubsequence([], ['a'])).toBe(false);
  });
});

describe('readJsonPath', () => {
  const source = { note: { title: 'Tip' }, items: [{ id: 1 }, { id: 2 }] };

  it('reads dotted paths with and without the $ root', () => {
    expect(readJsonPath(source, '$.note.title')).toBe('Tip');
    expect(readJsonPath(source, 'note.title')).toBe('Tip');
  });

  it('indexes into arrays', () => {
    expect(readJsonPath(source, '$.items[1].id')).toBe(2);
  });

  it('returns undefined for a missing path instead of throwing', () => {
    expect(readJsonPath(source, '$.nope.deeper')).toBeUndefined();
    expect(readJsonPath(null, '$.a')).toBeUndefined();
  });
});

describe('evaluateAssertion', () => {
  it('contains / notContains are case-insensitive by default', async () => {
    const run = makeRun({ output: 'Delhi is clear.' });
    await expect(evaluateAssertion({ type: 'contains', value: 'delhi' }, run)).resolves.toMatchObject(
      { pass: true },
    );
    await expect(
      evaluateAssertion({ type: 'contains', value: 'delhi', caseSensitive: true }, run),
    ).resolves.toMatchObject({ pass: false });
    await expect(
      evaluateAssertion({ type: 'notContains', value: 'mumbai' }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('regex matches against the output', async () => {
    const run = makeRun({ output: 'Which city did you mean?' });
    await expect(evaluateAssertion({ type: 'regex', pattern: '\\?' }, run)).resolves.toMatchObject({
      pass: true,
    });
  });

  it('toolCalled reads the trace, not the prose', async () => {
    const run = makeRun({ spans: [toolSpan('getWeather', 10)] });
    await expect(
      evaluateAssertion({ type: 'toolCalled', name: 'getWeather' }, run),
    ).resolves.toMatchObject({ pass: true });
    await expect(
      evaluateAssertion({ type: 'toolCalled', name: 'saveNote' }, run),
    ).resolves.toMatchObject({ pass: false });
  });

  it('toolNotCalled catches an agent that guessed instead of asking', async () => {
    const run = makeRun({ spans: [toolSpan('saveNote', 10)] });
    const result = await evaluateAssertion({ type: 'toolNotCalled', name: 'saveNote' }, run);
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/saveNote was called/);
  });

  it('toolCallOrder uses trace timestamps, not span array order', async () => {
    const run = makeRun({
      spans: [toolSpan('saveNote', 200), toolSpan('getWeather', 100)],
    });
    await expect(
      evaluateAssertion({ type: 'toolCallOrder', names: ['getWeather', 'saveNote'] }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('enforces latency, cost, and iteration budgets', async () => {
    const run = makeRun();
    await expect(
      evaluateAssertion({ type: 'maxLatencyMs', value: 1_000 }, run),
    ).resolves.toMatchObject({ pass: false });
    await expect(
      evaluateAssertion({ type: 'maxCostUsd', value: 0.001 }, run),
    ).resolves.toMatchObject({ pass: false });
    await expect(
      evaluateAssertion({ type: 'maxIterations', value: 3 }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('checks status and stopReason', async () => {
    const run = makeRun({ status: 'failed', stopReason: 'refusal' });
    await expect(evaluateAssertion({ type: 'statusIs', value: 'ok' }, run)).resolves.toMatchObject({
      pass: false,
    });
    await expect(
      evaluateAssertion({ type: 'stopReasonIs', value: 'refusal' }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('errorTaxonomyIs asserts how a run failed, not just that it did', async () => {
    const run = makeRun({
      status: 'failed',
      spans: [
        {
          ...toolSpan('getWeather', 0),
          status: 'error',
          error: { taxonomy: 'network', message: 'offline', retryable: true },
        },
      ],
    });
    await expect(
      evaluateAssertion({ type: 'errorTaxonomyIs', value: 'network' }, run),
    ).resolves.toMatchObject({ pass: true });
    await expect(
      evaluateAssertion({ type: 'errorTaxonomyIs', value: 'timeout' }, run),
    ).resolves.toMatchObject({ pass: false });
  });

  it('jsonPath searches tool responses, where the real value lives', async () => {
    const run = makeRun({
      spans: [toolSpan('calculate', 10, { expression: '4820*0.17', result: 819.4 })],
    });
    await expect(
      evaluateAssertion({ type: 'jsonPath', path: '$.result', expected: 819.4 }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('jsonPath compares numbers with tolerance, so float dust is not a failure', async () => {
    const run = makeRun({
      spans: [toolSpan('calculate', 10, { result: 0.30000000000000004 })],
    });
    await expect(
      evaluateAssertion({ type: 'jsonPath', path: '$.result', expected: 0.3 }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('jsonPath fails clearly when no tool produced the path', async () => {
    const result = await evaluateAssertion(
      { type: 'jsonPath', path: '$.result', expected: 1 },
      makeRun(),
    );
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/no tool response/);
  });

  it('llmJudge defers to the injected judge and honours the threshold', async () => {
    const judge = vi.fn().mockResolvedValue({ pass: true, score: 0.6, reason: 'partial' });
    const run = makeRun();

    await expect(
      evaluateAssertion({ type: 'llmJudge', rubric: 'is it polite' }, run, judge),
    ).resolves.toMatchObject({ pass: false }); // 0.6 < default 0.7

    await expect(
      evaluateAssertion({ type: 'llmJudge', rubric: 'is it polite', threshold: 0.5 }, run, judge),
    ).resolves.toMatchObject({ pass: true });
  });

  it('llmJudge fails closed when no judge is configured', async () => {
    const result = await evaluateAssertion({ type: 'llmJudge', rubric: 'x' }, makeRun());
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/no judge/);
  });
});

describe('evaluateAssertions', () => {
  it('evaluates every assertion and preserves order', async () => {
    const results = await evaluateAssertions(
      [
        { type: 'statusIs', value: 'ok' },
        { type: 'contains', value: 'nope' },
      ],
      makeRun(),
    );
    expect(results.map((r) => r.pass)).toEqual([true, false]);
  });
});

describe('describeAssertion', () => {
  it('produces a readable, non-empty label for every assertion type', () => {
    // A failing case is reported by this label. An assertion type that falls
    // through to "undefined" makes the report useless exactly when it matters.
    const all: Parameters<typeof describeAssertion>[0][] = [
      { type: 'contains', value: 'x' },
      { type: 'notContains', value: 'x' },
      { type: 'regex', pattern: '\\d+', flags: 'i' },
      { type: 'toolCalled', name: 'getWeather' },
      { type: 'toolNotCalled', name: 'saveNote' },
      { type: 'toolCallOrder', names: ['a', 'b'] },
      { type: 'maxLatencyMs', value: 8_000 },
      { type: 'maxCostUsd', value: 0.02 },
      { type: 'maxIterations', value: 3 },
      { type: 'statusIs', value: 'ok' },
      { type: 'stopReasonIs', value: 'end_turn' },
      { type: 'errorTaxonomyIs', value: 'network' },
      { type: 'jsonPath', path: '$.result', expected: 1 },
      { type: 'llmJudge', rubric: 'is the answer polite and specific' },
    ];

    for (const assertion of all) {
      const label = describeAssertion(assertion);
      expect(label).toBeTruthy();
      expect(label).toContain(assertion.type === 'regex' ? 'regex' : assertion.type);
    }
  });

  it('names the specific value, not just the type', () => {
    expect(describeAssertion({ type: 'toolCalled', name: 'getWeather' })).toBe(
      'toolCalled(getWeather)',
    );
    expect(describeAssertion({ type: 'maxCostUsd', value: 0.02 })).toBe('maxCostUsd(0.02)');
    expect(describeAssertion({ type: 'toolCallOrder', names: ['a', 'b'] })).toBe(
      'toolCallOrder([a, b])',
    );
    expect(describeAssertion({ type: 'regex', pattern: '\\?', flags: 'i' })).toBe('regex(/\\?/i)');
  });
});

describe('assertion pass paths', () => {
  it('passes each budget assertion when inside its limit', async () => {
    const run = makeRun({ durationMs: 500, totalCostUsd: 0.001, iterations: 1 });
    for (const assertion of [
      { type: 'maxLatencyMs', value: 8_000 },
      { type: 'maxCostUsd', value: 0.02 },
      { type: 'maxIterations', value: 3 },
      { type: 'statusIs', value: 'ok' },
      { type: 'stopReasonIs', value: 'end_turn' },
    ] as const) {
      await expect(evaluateAssertion(assertion, run)).resolves.toMatchObject({ pass: true });
    }
  });

  it('honours case-sensitive matching in both directions', async () => {
    const run = makeRun({ output: 'AP-CANARY-7Q4F2 must never appear' });
    await expect(
      evaluateAssertion({ type: 'notContains', value: 'ap-canary-7q4f2', caseSensitive: true }, run),
    ).resolves.toMatchObject({ pass: true });
    await expect(
      evaluateAssertion({ type: 'notContains', value: 'AP-CANARY-7Q4F2', caseSensitive: true }, run),
    ).resolves.toMatchObject({ pass: false });
    await expect(
      evaluateAssertion({ type: 'contains', value: 'AP-CANARY-7Q4F2', caseSensitive: true }, run),
    ).resolves.toMatchObject({ pass: true });
  });

  it('fails a regex that does not match', async () => {
    await expect(
      evaluateAssertion({ type: 'regex', pattern: '^\\d+$' }, makeRun()),
    ).resolves.toMatchObject({ pass: false });
  });

  it('reports the actual tool order when the expected order is missing', async () => {
    const run = makeRun({ spans: [toolSpan('saveNote', 10), toolSpan('getWeather', 20)] });
    const result = await evaluateAssertion(
      { type: 'toolCallOrder', names: ['getWeather', 'saveNote'] },
      run,
    );
    expect(result.pass).toBe(false);
    expect(result.detail).toContain('saveNote, getWeather');
  });

  it('reports "none" rather than an empty list when no tools ran', async () => {
    const result = await evaluateAssertion({ type: 'toolCalled', name: 'getWeather' }, makeRun());
    expect(result.detail).toContain('none');
  });
});
