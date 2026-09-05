/**
 * Baseline comparison (PRD FR-4.6).
 *
 * One judgement call worth stating out loud: a case that was PASS and is now
 * FLAKY counts as REGRESSED, not as a soft warning. A 2-of-3 pass rate is a
 * bug that ships two thirds of the time, and treating it as "mostly fine" is
 * exactly how the failure this whole app exists to catch reaches a user.
 */

import type { CaseResult, DiffVerdict, SuiteResult } from '../types';

export function diffAgainstBaseline(
  current: CaseResult[],
  baseline: SuiteResult | null | undefined,
): Record<string, DiffVerdict> {
  const diff: Record<string, DiffVerdict> = {};
  if (!baseline) {
    for (const result of current) diff[result.caseId] = 'NEW';
    return diff;
  }

  const baselineByCase = new Map(
    baseline.cases.map((result) => [result.caseId, result]),
  );

  for (const result of current) {
    const before = baselineByCase.get(result.caseId);
    const nowGreen = result.verdict === 'PASS';

    if (!before) {
      diff[result.caseId] = 'NEW';
      continue;
    }

    const wasGreen = before.verdict === 'PASS';
    if (wasGreen && !nowGreen) diff[result.caseId] = 'REGRESSED';
    else if (!wasGreen && nowGreen) diff[result.caseId] = 'FIXED';
    else diff[result.caseId] = nowGreen ? 'PASS' : 'FAIL';
  }

  return diff;
}

export function regressedCaseIds(result: SuiteResult): string[] {
  if (!result.baselineDiff) return [];
  return Object.entries(result.baselineDiff)
    .filter(([, verdict]) => verdict === 'REGRESSED')
    .map(([caseId]) => caseId);
}

export function hasRegression(result: SuiteResult): boolean {
  return regressedCaseIds(result).length > 0;
}

export const DIFF_ORDER: Record<DiffVerdict, number> = {
  REGRESSED: 0,
  FAIL: 1,
  NEW: 2,
  FIXED: 3,
  PASS: 4,
};

/** Regressions first — the only ordering that matters when a suite goes red. */
export function sortByDiffSeverity(
  cases: CaseResult[],
  diff: Record<string, DiffVerdict> | undefined,
): CaseResult[] {
  if (!diff) return cases;
  return [...cases].sort((a, b) => {
    const rankA = DIFF_ORDER[diff[a.caseId] ?? 'PASS'];
    const rankB = DIFF_ORDER[diff[b.caseId] ?? 'PASS'];
    if (rankA !== rankB) return rankA - rankB;
    return a.caseId.localeCompare(b.caseId);
  });
}
