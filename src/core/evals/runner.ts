/**
 * Suite runner with flakiness detection (PRD FR-4.4, FR-4.5, FR-4.8).
 *
 * The reason every case runs N times: a single green run tells you almost
 * nothing about a non-deterministic system. A case that passes 2 of 3 is not a
 * pass with noise, it is a bug with a 33% hit rate — and it is invisible to
 * every workflow that runs a prompt once and eyeballs the answer.
 *
 * `runCase` is injected rather than importing the agent loop, so the runner is
 * testable without a model and the CI entrypoint can drive it against fixtures.
 */

import { newSuiteResultId } from '../ids';
import { emptyErrorCounts, isCancellation } from '../taxonomy';
import type {
  AssertionResult,
  ChaosProfile,
  CaseResult,
  CaseVerdict,
  ErrorClass,
  EvalCase,
  EvalSuite,
  Run,
  SuiteResult,
} from '../types';
import { describeAssertion, evaluateAssertions, type JudgeFn } from './assertions';
import { judgeCostUsd } from './judge';
import { diffAgainstBaseline } from './baseline';

export interface SuiteProgress {
  caseIndex: number;
  caseCount: number;
  caseId: string;
  repetition: number;
  repetitions: number;
  completedRuns: number;
  totalRuns: number;
}

export interface RunSuiteParams {
  suite: EvalSuite;
  /** Executes one repetition of one case and returns the finished Run. */
  runCase: (evalCase: EvalCase, repetition: number) => Promise<Run>;
  judge?: JudgeFn;
  baseline?: SuiteResult | null;
  chaosProfileId?: string | null;
  /** The profile itself, recorded on the result so a custom mix is reproducible. */
  chaosProfile?: ChaosProfile | null;
  onProgress?: (progress: SuiteProgress) => void;
  onCaseComplete?: (result: CaseResult) => void;
  signal?: AbortSignal;
  now?: () => number;
}

export function verdictFor(passCount: number, repetitions: number): CaseVerdict {
  if (repetitions === 0) return 'FAIL';
  if (passCount === repetitions) return 'PASS';
  if (passCount === 0) return 'FAIL';
  return 'FLAKY';
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank: with 3 repetitions of 20 cases there is no meaningful
  // interpolation to do, and nearest-rank never invents a value that no run
  // actually produced.
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

function collectErrorCounts(runs: Run[]): Record<ErrorClass, number> {
  const counts = emptyErrorCounts();
  for (const run of runs) {
    for (const span of run.spans) {
      if (span.error) counts[span.error.taxonomy] += 1;
    }
  }
  return counts;
}

export async function runSuite(params: RunSuiteParams): Promise<SuiteResult> {
  const { suite, runCase, judge, signal } = params;
  const now = params.now ?? (() => Date.now());
  const startedAt = now();

  const repetitions = Math.max(1, suite.repetitions);
  const totalRuns = suite.cases.length * repetitions;
  const caseResults: CaseResult[] = [];
  const allRuns: Run[] = [];
  let completedRuns = 0;

  for (let caseIndex = 0; caseIndex < suite.cases.length; caseIndex++) {
    const evalCase = suite.cases[caseIndex];
    const runs: Run[] = [];
    const assertionResults: AssertionResult[][] = [];
    let passCount = 0;

    for (let repetition = 1; repetition <= repetitions; repetition++) {
      if (signal?.aborted) break;

      params.onProgress?.({
        caseIndex,
        caseCount: suite.cases.length,
        caseId: evalCase.id,
        repetition,
        repetitions,
        completedRuns,
        totalRuns,
      });

      let run: Run;
      try {
        run = await runCase(evalCase, repetition);
      } catch (err) {
        if (isCancellation(err)) break;
        throw err;
      }

      // The agent loop reports cancellation as a `cancelled` Run rather than
      // by throwing. Scoring that run would fail its assertions and record a
      // FAIL — or a REGRESSED against the baseline — for a case that never
      // finished. A stopped suite must not manufacture a regression.
      if (signal?.aborted && run.status === 'cancelled') break;

      const results = await evaluateAssertions(evalCase.assertions, run, judge);
      const allPassed = results.every((result) => result.pass);
      if (allPassed) passCount += 1;

      runs.push(run);
      allRuns.push(run);
      assertionResults.push(results);
      completedRuns += 1;
    }

    // Cancelled before a single repetition completed: there is nothing to
    // report for this case, and a zero-run entry would read as a failure.
    if (runs.length === 0 && signal?.aborted) break;

    const failedAssertions = [
      ...new Set(
        assertionResults
          .flat()
          .filter((result) => !result.pass)
          .map((result) => `${describeAssertion(result.assertion)} — ${result.detail}`),
      ),
    ];

    const caseResult: CaseResult = {
      caseId: evalCase.id,
      tags: evalCase.tags,
      runs,
      assertionResults,
      passCount,
      repetitions: runs.length,
      verdict: verdictFor(passCount, runs.length),
      failedAssertions,
    };

    caseResults.push(caseResult);
    params.onCaseComplete?.(caseResult);

    if (signal?.aborted) break;
  }

  const passing = caseResults.filter((result) => result.verdict === 'PASS').length;
  const flaky = caseResults.filter((result) => result.verdict === 'FLAKY').length;
  const passingRuns = caseResults.reduce((sum, result) => sum + result.passCount, 0);
  const executedRuns = caseResults.reduce((sum, result) => sum + result.repetitions, 0);

  const durations = allRuns.map((run) => run.durationMs);
  const totalCostUsd = allRuns.reduce((sum, run) => sum + run.totalCostUsd, 0);
  const gradingCostUsd = judgeCostUsd(allRuns);
  const judged = allRuns.some((run) => run.spans.some((span) => span.type === 'judge'));
  const chaosProfileId = params.chaosProfileId ?? null;
  const chaosInjectors = params.chaosProfile
    ? params.chaosProfile.injectors.filter((entry) => entry.enabled && entry.probability > 0)
    : undefined;

  const result: SuiteResult = {
    id: newSuiteResultId(),
    suiteId: suite.id,
    suiteName: suite.name,
    startedAt,
    endedAt: now(),
    chaosProfileId,
    ...(chaosInjectors && chaosInjectors.length ? { chaosInjectors } : {}),
    ...(judged ? { judgeCostUsd: gradingCostUsd } : {}),
    ...(allRuns.some((run) => run.spans.some((span) => span.type === 'judge' && span.unpriced))
      ? { judgeUnpriced: true }
      : {}),
    ...(allRuns.some((run) => run.unpriced) ? { unpriced: true } : {}),
    passRate: caseResults.length ? passing / caseResults.length : 0,
    flakeRate: caseResults.length ? flaky / caseResults.length : 0,
    // Run-level rather than case-level: under 30% fault injection the
    // interesting question is what fraction of attempts survived, and a
    // case-level number rounds that away.
    resilienceScore:
      chaosProfileId && executedRuns > 0 ? passingRuns / executedRuns : null,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    meanCostUsd: executedRuns > 0 ? totalCostUsd / executedRuns : 0,
    totalCostUsd,
    cases: caseResults,
    errorCounts: collectErrorCounts(allRuns),
  };

  result.baselineDiff = diffAgainstBaseline(caseResults, params.baseline);
  return result;
}
