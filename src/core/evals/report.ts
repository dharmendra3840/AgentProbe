/**
 * Suite reporting (PRD FR-4.7).
 *
 * Markdown rather than a screenshot, because the destination is a pull request
 * comment where a reviewer needs to see *which* case regressed without opening
 * anything. Regressions are listed first and named; a summary that buries the
 * one red case under a green pass-rate headline is a summary that gets skimmed.
 */

import { formatCost } from '../pricing';
import { ERROR_LABELS } from '../taxonomy';
import type { CaseResult, DiffVerdict, ErrorClass, SuiteResult } from '../types';
import { sortByDiffSeverity } from './baseline';

const VERDICT_ICON: Record<string, string> = {
  PASS: '✅',
  FAIL: '❌',
  FLAKY: '⚠️',
  REGRESSED: '🔴',
  FIXED: '🟢',
  NEW: '🆕',
};

export function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function caseLine(result: CaseResult, diff: DiffVerdict | undefined): string {
  const marker = diff && diff !== 'PASS' && diff !== 'FAIL' ? diff : result.verdict;
  const icon = VERDICT_ICON[marker] ?? '•';
  const ratio = `${result.passCount}/${result.repetitions}`;
  const tags = result.tags.length ? ` _(${result.tags.join(', ')})_` : '';
  const reason = result.failedAssertions.length
    ? ` — ${result.failedAssertions[0]}`
    : '';
  return `| ${icon} ${marker} | \`${result.caseId}\` | ${ratio} |${tags} ${reason} |`;
}

export function toMarkdown(result: SuiteResult): string {
  const diff = result.baselineDiff;
  const ordered = sortByDiffSeverity(result.cases, diff);

  const regressed = ordered.filter((entry) => diff?.[entry.caseId] === 'REGRESSED');
  const flaky = result.cases.filter((entry) => entry.verdict === 'FLAKY');

  const lines: string[] = [];

  lines.push(`## ${result.suiteName} — ${percent(result.passRate)} pass`);
  lines.push('');

  if (regressed.length > 0) {
    lines.push(
      `> 🔴 **${regressed.length} regression${regressed.length === 1 ? '' : 's'} vs. baseline:** ${regressed
        .map((entry) => `\`${entry.caseId}\``)
        .join(', ')}`,
    );
    lines.push('');
  }

  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Pass rate | ${percent(result.passRate)} |`);
  lines.push(`| Flake rate | ${percent(result.flakeRate)} |`);
  if (result.resilienceScore !== null) {
    lines.push(`| **Resilience score** | **${percent(result.resilienceScore)}** |`);
    lines.push(`| Chaos profile | \`${result.chaosProfileId}\` |`);
    if (result.chaosInjectors?.length) {
      lines.push(
        `| Injectors | ${result.chaosInjectors
          .map((entry) => `${entry.id} ${Math.round(entry.probability * 100)}%`)
          .join(', ')} |`,
      );
    }
  }
  lines.push(`| p50 latency | ${Math.round(result.p50Ms)}ms |`);
  lines.push(`| p95 latency | ${Math.round(result.p95Ms)}ms |`);
  lines.push(`| Mean cost / run | ${formatCost(result.meanCostUsd, result.unpriced)} |`);
  lines.push(`| Total cost | ${formatCost(result.totalCostUsd, result.unpriced)} |`);
  if (result.judgeCostUsd !== undefined) {
    lines.push(`| Judge cost | ${formatCost(result.judgeCostUsd, result.judgeUnpriced)} (not in the total above) |`);
  }
  lines.push('');

  lines.push('| Verdict | Case | Runs | Detail |');
  lines.push('| --- | --- | --- | --- |');
  for (const entry of ordered) lines.push(caseLine(entry, diff?.[entry.caseId]));
  lines.push('');

  if (flaky.length > 0) {
    lines.push(
      `⚠️ **Flaky:** ${flaky
        .map((entry) => `\`${entry.caseId}\` (${entry.passCount}/${entry.repetitions})`)
        .join(', ')} — these pass sometimes, which is the failure mode manual QA ships.`,
    );
    lines.push('');
  }

  const errors = (Object.entries(result.errorCounts) as [ErrorClass, number][])
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);

  if (errors.length > 0) {
    lines.push('**Error taxonomy:** ' + errors
      .map(([taxonomy, count]) => `${ERROR_LABELS[taxonomy]} ×${count}`)
      .join(' · '));
    lines.push('');

    const total = errors.reduce((sum, [, count]) => sum + count, 0);
    const unknown = result.errorCounts.unknown;
    if (total > 0 && unknown / total > 0.05) {
      lines.push(
        `> ⚠️ ${percent(unknown / total)} of failures are unclassified — the taxonomy is incomplete.`,
      );
      lines.push('');
    }
  }

  return lines.join('\n');
}

/** Terminal output for `eval:ci`. */
export function toConsoleSummary(result: SuiteResult): string {
  const diff = result.baselineDiff ?? {};
  const lines: string[] = [];
  const ordered = sortByDiffSeverity(result.cases, result.baselineDiff);

  for (const entry of ordered) {
    const marker = diff[entry.caseId] === 'REGRESSED' ? 'REGRESSED' : entry.verdict;
    const icon = VERDICT_ICON[marker] ?? '•';
    const detail = entry.failedAssertions.length ? `  ↳ ${entry.failedAssertions[0]}` : '';
    lines.push(
      `${icon} ${marker.padEnd(9)} ${entry.caseId.padEnd(6)} ${entry.passCount}/${entry.repetitions}${detail ? `\n${detail}` : ''}`,
    );
  }

  lines.push('');
  lines.push(
    `pass ${percent(result.passRate)} · flake ${percent(result.flakeRate)} · ` +
      (result.resilienceScore !== null
        ? `resilience ${percent(result.resilienceScore)} · `
        : '') +
      `p95 ${Math.round(result.p95Ms)}ms · ${formatCost(result.totalCostUsd, result.unpriced)}`,
  );

  return lines.join('\n');
}

/**
 * Baselines store verdicts, not full traces. A baseline with every span in it
 * would be megabytes per run and unreviewable in a diff; what a regression check
 * needs is only "was this case green".
 */
export function toBaselineJson(result: SuiteResult): string {
  const slim: SuiteResult = {
    ...result,
    cases: result.cases.map((entry) => ({
      ...entry,
      runs: [],
      assertionResults: [],
    })),
  };
  return `${JSON.stringify(slim, null, 2)}\n`;
}
