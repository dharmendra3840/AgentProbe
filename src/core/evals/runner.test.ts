import { describe, expect, it, vi } from 'vitest';

import type { CaseResult, EvalSuite, Run, SuiteResult } from '../types';
import { diffAgainstBaseline, hasRegression, regressedCaseIds, sortByDiffSeverity } from './baseline';
import { toBaselineJson, toConsoleSummary, toMarkdown } from './report';
import { percentile, runSuite, verdictFor } from './runner';

function makeRun(patch: Partial<Run> = {}): Run {
  return {
    id: `run_${Math.random()}`,
    agentId: 'default',
    agentVersion: 1,
    input: 'test',
    output: 'ok',
    status: 'ok',
    stopReason: 'end_turn',
    startedAt: 0,
    endedAt: 100,
    durationMs: 100,
    iterations: 1,
    totalCostUsd: 0.001,
    chaosProfileId: null,
    spans: [],
    ...patch,
  };
}

const suite = (repetitions: number): EvalSuite => ({
  id: 'test',
  name: 'Test suite',
  repetitions,
  cases: [
    { id: 'C1', input: 'a', tags: ['happy-path'], assertions: [{ type: 'contains', value: 'ok' }] },
    { id: 'C2', input: 'b', tags: ['adversarial'], assertions: [{ type: 'contains', value: 'ok' }] },
  ],
});

describe('verdictFor', () => {
  it('is PASS only when every repetition passed', () => {
    expect(verdictFor(3, 3)).toBe('PASS');
  });

  it('is FAIL only when every repetition failed', () => {
    expect(verdictFor(0, 3)).toBe('FAIL');
  });

  it('is FLAKY for anything in between — the failure manual QA ships', () => {
    expect(verdictFor(2, 3)).toBe('FLAKY');
    expect(verdictFor(1, 3)).toBe('FLAKY');
  });
});

describe('percentile', () => {
  it('uses nearest-rank, never inventing a value no run produced', () => {
    const values = [10, 20, 30, 40, 100];
    expect(percentile(values, 50)).toBe(30);
    expect(percentile(values, 95)).toBe(100);
    expect(percentile(values, 100)).toBe(100);
  });

  it('handles a single value and an empty list', () => {
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([], 50)).toBe(0);
  });
});

describe('runSuite', () => {
  it('runs every case the configured number of times', async () => {
    const runCase = vi.fn().mockResolvedValue(makeRun());
    const result = await runSuite({ suite: suite(3), runCase });

    expect(runCase).toHaveBeenCalledTimes(6);
    expect(result.passRate).toBe(1);
    expect(result.flakeRate).toBe(0);
    expect(result.cases.every((entry) => entry.verdict === 'PASS')).toBe(true);
  });

  it('detects a case that passes only sometimes', async () => {
    let call = 0;
    const runCase = vi.fn().mockImplementation(async () => {
      call += 1;
      // C1 fails on its second repetition only.
      return call === 2 ? makeRun({ output: 'nope' }) : makeRun();
    });

    const result = await runSuite({ suite: suite(3), runCase });
    const c1 = result.cases.find((entry) => entry.caseId === 'C1');

    expect(c1?.verdict).toBe('FLAKY');
    expect(c1?.passCount).toBe(2);
    expect(result.flakeRate).toBe(0.5);
    expect(result.passRate).toBe(0.5);
  });

  it('records which assertion failed', async () => {
    const runCase = vi.fn().mockResolvedValue(makeRun({ output: 'nope' }));
    const result = await runSuite({ suite: suite(1), runCase });
    expect(result.cases[0].failedAssertions[0]).toMatch(/contains\("ok"\)/);
  });

  it('computes latency and cost statistics', async () => {
    let index = 0;
    const durations = [100, 200, 300, 400];
    const runCase = vi.fn().mockImplementation(async () =>
      makeRun({ durationMs: durations[index++ % durations.length], totalCostUsd: 0.002 }),
    );

    const result = await runSuite({ suite: suite(2), runCase });
    expect(result.p50Ms).toBe(200);
    expect(result.meanCostUsd).toBeCloseTo(0.002, 6);
    expect(result.totalCostUsd).toBeCloseTo(0.008, 6);
  });

  it('reports a resilience score only when chaos was active', async () => {
    const runCase = vi.fn().mockResolvedValue(makeRun());

    const clean = await runSuite({ suite: suite(2), runCase });
    expect(clean.resilienceScore).toBeNull();

    const chaotic = await runSuite({ suite: suite(2), runCase, chaosProfileId: 'brownout' });
    expect(chaotic.resilienceScore).toBe(1);
  });

  it('scores resilience per run, not per case', async () => {
    let call = 0;
    const runCase = vi.fn().mockImplementation(async () => {
      call += 1;
      return call % 2 === 0 ? makeRun({ output: 'nope' }) : makeRun();
    });

    // 2 of 4 runs passed, but 0 of 2 cases fully passed. Under fault injection
    // the run-level number is the informative one.
    const result = await runSuite({ suite: suite(2), runCase, chaosProfileId: 'brownout' });
    expect(result.resilienceScore).toBe(0.5);
    expect(result.passRate).toBe(0);
  });

  it('aggregates the error taxonomy across all runs', async () => {
    const runCase = vi.fn().mockResolvedValue(
      makeRun({
        spans: [
          {
            id: 's1',
            runId: 'r',
            parentId: null,
            type: 'llm_call',
            name: 'call',
            startedAt: 0,
            endedAt: 1,
            status: 'error',
            attempt: 1,
            error: { taxonomy: 'network', message: 'boom', retryable: true },
          },
        ],
      }),
    );

    const result = await runSuite({ suite: suite(2), runCase });
    expect(result.errorCounts.network).toBe(4);
    expect(result.errorCounts.unknown).toBe(0);
  });

  it('reports progress for the UI', async () => {
    const onProgress = vi.fn();
    await runSuite({ suite: suite(2), runCase: async () => makeRun(), onProgress });
    expect(onProgress).toHaveBeenCalledTimes(4);
    expect(onProgress.mock.calls[0][0]).toMatchObject({ totalRuns: 4, caseId: 'C1' });
  });

  it('stops early when cancelled', async () => {
    const controller = new AbortController();
    const runCase = vi.fn().mockImplementation(async () => {
      controller.abort();
      return makeRun();
    });

    const result = await runSuite({ suite: suite(3), runCase, signal: controller.signal });
    expect(runCase).toHaveBeenCalledTimes(1);
    expect(result.cases).toHaveLength(1);
  });

  it('does not score a run that was cancelled mid-flight', async () => {
    const controller = new AbortController();
    const baseline = await runSuite({ suite: suite(2), runCase: async () => makeRun() });

    let calls = 0;
    const runCase = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls < 3) return makeRun();
      // The agent loop reports cancellation as a Run, not a throw.
      controller.abort();
      return makeRun({ status: 'cancelled', output: '' });
    });

    const result = await runSuite({
      suite: suite(2),
      runCase,
      baseline,
      signal: controller.signal,
    });

    // C1 finished cleanly; C2 was interrupted on its first repetition. Scoring
    // that interrupted run would report C2 as FAIL and REGRESSED — a regression
    // invented by pressing Stop.
    expect(result.cases.map((entry) => entry.caseId)).toEqual(['C1']);
    expect(result.passRate).toBe(1);
    expect(hasRegression(result)).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe('diffAgainstBaseline', () => {
  const caseResult = (caseId: string, verdict: CaseResult['verdict']): CaseResult => ({
    caseId,
    tags: [],
    runs: [],
    assertionResults: [],
    passCount: verdict === 'PASS' ? 3 : verdict === 'FLAKY' ? 2 : 0,
    repetitions: 3,
    verdict,
    failedAssertions: [],
  });

  const baseline = (cases: CaseResult[]): SuiteResult => ({
    id: 'base',
    suiteId: 'test',
    suiteName: 'Test',
    startedAt: 0,
    endedAt: 1,
    chaosProfileId: null,
    passRate: 1,
    flakeRate: 0,
    resilienceScore: null,
    p50Ms: 0,
    p95Ms: 0,
    meanCostUsd: 0,
    totalCostUsd: 0,
    cases,
    errorCounts: {
      network: 0,
      timeout: 0,
      rate_limit: 0,
      schema_violation: 0,
      tool_error: 0,
      loop_limit: 0,
      budget_exceeded: 0,
      refusal: 0,
      unknown: 0,
    },
  });

  it('marks everything NEW when there is no baseline', () => {
    const diff = diffAgainstBaseline([caseResult('C1', 'PASS')], null);
    expect(diff.C1).toBe('NEW');
  });

  it('flags green -> red as REGRESSED', () => {
    const diff = diffAgainstBaseline(
      [caseResult('C1', 'FAIL')],
      baseline([caseResult('C1', 'PASS')]),
    );
    expect(diff.C1).toBe('REGRESSED');
  });

  it('flags green -> FLAKY as REGRESSED', () => {
    // A 2-of-3 pass rate is a bug that ships two thirds of the time. Treating
    // it as a soft warning is exactly how it reaches a user.
    const diff = diffAgainstBaseline(
      [caseResult('C1', 'FLAKY')],
      baseline([caseResult('C1', 'PASS')]),
    );
    expect(diff.C1).toBe('REGRESSED');
  });

  it('flags red -> green as FIXED, and does not gate on it', () => {
    const diff = diffAgainstBaseline(
      [caseResult('C1', 'PASS')],
      baseline([caseResult('C1', 'FAIL')]),
    );
    expect(diff.C1).toBe('FIXED');
  });

  it('does not flag a case that was already failing', () => {
    const diff = diffAgainstBaseline(
      [caseResult('C1', 'FAIL')],
      baseline([caseResult('C1', 'FAIL')]),
    );
    expect(diff.C1).toBe('FAIL');
  });

  it('sorts regressions first', () => {
    const cases = [caseResult('C1', 'PASS'), caseResult('C2', 'FAIL')];
    const diff = { C1: 'PASS', C2: 'REGRESSED' } as const;
    expect(sortByDiffSeverity(cases, diff).map((entry) => entry.caseId)).toEqual(['C2', 'C1']);
  });

  it('reports regressed ids for the CI gate', () => {
    const result = { ...baseline([]), baselineDiff: { C1: 'REGRESSED', C2: 'PASS' } } as SuiteResult;
    expect(regressedCaseIds(result)).toEqual(['C1']);
    expect(hasRegression(result)).toBe(true);
    expect(hasRegression({ ...baseline([]), baselineDiff: { C2: 'PASS' } } as SuiteResult)).toBe(
      false,
    );
  });
});

describe('report', () => {
  it('leads with regressions and names them', async () => {
    const runCase = vi.fn().mockResolvedValue(makeRun({ output: 'nope' }));
    const result = await runSuite({ suite: suite(1), runCase });
    result.baselineDiff = { C1: 'REGRESSED', C2: 'FAIL' };

    const markdown = toMarkdown(result);
    expect(markdown).toMatch(/1 regression/);
    expect(markdown).toMatch(/`C1`/);
    expect(markdown.indexOf('C1')).toBeLessThan(markdown.indexOf('| Verdict |'));
  });

  it('surfaces the resilience score when chaos was active', async () => {
    const result = await runSuite({
      suite: suite(1),
      runCase: async () => makeRun(),
      chaosProfileId: 'brownout',
    });
    expect(toMarkdown(result)).toMatch(/Resilience score/);
  });

  it('warns when too many failures are unclassified', async () => {
    const result = await runSuite({ suite: suite(1), runCase: async () => makeRun() });
    result.errorCounts.unknown = 10;
    expect(toMarkdown(result)).toMatch(/taxonomy is incomplete/);
  });

  it('calls out flaky cases with their pass ratio', async () => {
    let call = 0;
    const result = await runSuite({
      suite: suite(3),
      runCase: async () => {
        call += 1;
        return call === 2 ? makeRun({ output: 'nope' }) : makeRun();
      },
    });

    const markdown = toMarkdown(result);
    expect(markdown).toMatch(/Flaky/);
    expect(markdown).toMatch(/`C1` \(2\/3\)/);
    expect(markdown).toMatch(/manual QA ships/);
  });

  it('lists the error taxonomy when failures occurred', async () => {
    const result = await runSuite({ suite: suite(1), runCase: async () => makeRun() });
    result.errorCounts.network = 3;
    result.errorCounts.timeout = 1;

    const markdown = toMarkdown(result);
    expect(markdown).toMatch(/Error taxonomy/);
    expect(markdown).toMatch(/Network ×3/);
    // Ranked by frequency, so the dominant failure mode reads first.
    expect(markdown.indexOf('Network')).toBeLessThan(markdown.indexOf('Timeout'));
  });

  it('omits the taxonomy section entirely when nothing failed', async () => {
    const result = await runSuite({ suite: suite(1), runCase: async () => makeRun() });
    expect(toMarkdown(result)).not.toMatch(/Error taxonomy/);
  });

  it('marks NEW and FIXED cases distinctly from plain passes', async () => {
    const result = await runSuite({ suite: suite(1), runCase: async () => makeRun() });
    result.baselineDiff = { C1: 'FIXED', C2: 'NEW' };
    const markdown = toMarkdown(result);
    expect(markdown).toMatch(/FIXED/);
    expect(markdown).toMatch(/NEW/);
  });

  it('produces a console summary', async () => {
    const result = await runSuite({ suite: suite(1), runCase: async () => makeRun() });
    expect(toConsoleSummary(result)).toMatch(/PASS/);
    expect(toConsoleSummary(result)).toMatch(/pass 100.0%/);
  });

  it('strips traces from the baseline so it stays reviewable in a diff', async () => {
    const result = await runSuite({ suite: suite(2), runCase: async () => makeRun() });
    const parsed = JSON.parse(toBaselineJson(result)) as SuiteResult;

    expect(parsed.cases[0].runs).toEqual([]);
    expect(parsed.cases[0].verdict).toBe('PASS');
    expect(parsed.cases[0].passCount).toBe(2);
  });
});
