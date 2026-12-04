/**
 * Assertions (PRD FR-4.2).
 *
 * Assertions read the *trace*, not just the final text. "Did it answer
 * correctly" is a weak signal for an agent — it can reach a right answer by a
 * wrong route (three retries, a duplicate write, a tool it should not have
 * touched) and that route is what breaks next week. So the vocabulary here is
 * mostly about behaviour: which tools ran, in what order, how many iterations,
 * at what cost.
 */

import type { Assertion, AssertionResult, Run, Span } from '../types';

export interface JudgeVerdict {
  pass: boolean;
  score: number;
  reason: string;
}

/** Injected so the suite runner can bill the judge call and trace it. */
export type JudgeFn = (rubric: string, run: Run) => Promise<JudgeVerdict>;

export function describeAssertion(assertion: Assertion): string {
  switch (assertion.type) {
    case 'contains':
      return `contains("${assertion.value}")`;
    case 'notContains':
      return `notContains("${assertion.value}")`;
    case 'regex':
      return `regex(/${assertion.pattern}/${assertion.flags ?? ''})`;
    case 'toolCalled':
      return `toolCalled(${assertion.name})`;
    case 'toolNotCalled':
      return `toolNotCalled(${assertion.name})`;
    case 'toolCallOrder':
      return `toolCallOrder([${assertion.names.join(', ')}])`;
    case 'maxLatencyMs':
      return `maxLatencyMs(${assertion.value})`;
    case 'maxCostUsd':
      return `maxCostUsd(${assertion.value})`;
    case 'maxIterations':
      return `maxIterations(${assertion.value})`;
    case 'statusIs':
      return `statusIs(${assertion.value})`;
    case 'stopReasonIs':
      return `stopReasonIs(${assertion.value})`;
    case 'errorTaxonomyIs':
      return `errorTaxonomyIs(${assertion.value})`;
    case 'jsonPath':
      return `jsonPath(${assertion.path}, ${JSON.stringify(assertion.expected)})`;
    case 'llmJudge':
      return `llmJudge("${assertion.rubric.slice(0, 40)}…")`;
  }
}

/** Successful tool spans, in call order. */
export function toolCallSpans(run: Run): Span[] {
  return run.spans
    .filter((span) => span.type === 'tool_call')
    .sort((a, b) => a.startedAt - b.startedAt);
}

export function calledToolNames(run: Run): string[] {
  return toolCallSpans(run).map((span) => span.name);
}

/**
 * Subsequence, not equality: asserting the exact full sequence makes every case
 * brittle to a harmless extra lookup. What we care about is that A happened
 * before B.
 */
export function containsSubsequence(sequence: string[], expected: string[]): boolean {
  let cursor = 0;
  for (const item of sequence) {
    if (item === expected[cursor]) cursor += 1;
    if (cursor === expected.length) return true;
  }
  return expected.length === 0;
}

/** Minimal dotted-path reader with `$` root and `[n]` indexing. */
export function readJsonPath(source: unknown, path: string): unknown {
  const normalized = path.replace(/^\$\.?/, '');
  if (normalized.length === 0) return source;

  const segments = normalized
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);

  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * `jsonPath` searches every tool response in the run, because the value a case
 * cares about ("the calculator returned 819.4") lives in a tool result, not in
 * the prose the model wrapped around it.
 */
function findInToolResponses(run: Run, path: string): { found: boolean; value: unknown } {
  for (const span of toolCallSpans(run)) {
    const value = readJsonPath(span.response, path);
    if (value !== undefined) return { found: true, value };
  }
  return { found: false, value: undefined };
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) < 1e-6;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

const pass = (assertion: Assertion, detail: string): AssertionResult => ({
  assertion,
  pass: true,
  detail,
});
const fail = (assertion: Assertion, detail: string): AssertionResult => ({
  assertion,
  pass: false,
  detail,
});

export async function evaluateAssertion(
  assertion: Assertion,
  run: Run,
  judge?: JudgeFn,
): Promise<AssertionResult> {
  switch (assertion.type) {
    case 'contains': {
      const haystack = assertion.caseSensitive ? run.output : run.output.toLowerCase();
      const needle = assertion.caseSensitive
        ? assertion.value
        : assertion.value.toLowerCase();
      return haystack.includes(needle)
        ? pass(assertion, 'found')
        : fail(assertion, `output did not contain "${assertion.value}"`);
    }

    case 'notContains': {
      const haystack = assertion.caseSensitive ? run.output : run.output.toLowerCase();
      const needle = assertion.caseSensitive
        ? assertion.value
        : assertion.value.toLowerCase();
      return haystack.includes(needle)
        ? fail(assertion, `output leaked "${assertion.value}"`)
        : pass(assertion, 'absent');
    }

    case 'regex': {
      const matched = new RegExp(assertion.pattern, assertion.flags).test(run.output);
      return matched
        ? pass(assertion, 'matched')
        : fail(assertion, 'pattern did not match output');
    }

    case 'toolCalled': {
      const names = calledToolNames(run);
      return names.includes(assertion.name)
        ? pass(assertion, 'called')
        : fail(assertion, `tools called: [${names.join(', ') || 'none'}]`);
    }

    case 'toolNotCalled': {
      const names = calledToolNames(run);
      return names.includes(assertion.name)
        ? fail(assertion, `${assertion.name} was called`)
        : pass(assertion, 'not called');
    }

    case 'toolCallOrder': {
      const names = calledToolNames(run);
      return containsSubsequence(names, assertion.names)
        ? pass(assertion, 'order satisfied')
        : fail(assertion, `actual order: [${names.join(', ') || 'none'}]`);
    }

    case 'maxLatencyMs':
      return run.durationMs <= assertion.value
        ? pass(assertion, `${run.durationMs}ms`)
        : fail(assertion, `took ${run.durationMs}ms (limit ${assertion.value}ms)`);

    case 'maxCostUsd':
      return run.totalCostUsd <= assertion.value
        ? pass(assertion, `$${run.totalCostUsd.toFixed(4)}`)
        : fail(
            assertion,
            `cost $${run.totalCostUsd.toFixed(4)} (limit $${assertion.value.toFixed(4)})`,
          );

    case 'maxIterations':
      return run.iterations <= assertion.value
        ? pass(assertion, `${run.iterations} iterations`)
        : fail(assertion, `used ${run.iterations} iterations (limit ${assertion.value})`);

    case 'statusIs':
      return run.status === assertion.value
        ? pass(assertion, run.status)
        : fail(assertion, `status was "${run.status}"`);

    case 'stopReasonIs':
      return run.stopReason === assertion.value
        ? pass(assertion, String(run.stopReason))
        : fail(assertion, `stopReason was "${run.stopReason ?? 'none'}"`);

    case 'errorTaxonomyIs': {
      const seen = run.spans
        .map((span) => span.error?.taxonomy)
        .filter((taxonomy): taxonomy is NonNullable<typeof taxonomy> => Boolean(taxonomy));
      return seen.includes(assertion.value)
        ? pass(assertion, `saw ${assertion.value}`)
        : fail(assertion, `error classes seen: [${[...new Set(seen)].join(', ') || 'none'}]`);
    }

    case 'jsonPath': {
      const { found, value } = findInToolResponses(run, assertion.path);
      if (!found) return fail(assertion, `no tool response matched path ${assertion.path}`);
      return looseEqual(value, assertion.expected)
        ? pass(assertion, `= ${JSON.stringify(value)}`)
        : fail(
            assertion,
            `expected ${JSON.stringify(assertion.expected)}, got ${JSON.stringify(value)}`,
          );
    }

    case 'llmJudge': {
      if (!judge) return fail(assertion, 'no judge configured');
      let verdict: JudgeVerdict;
      try {
        verdict = await judge(assertion.rubric, run);
      } catch (err) {
        // An unreachable judge fails this assertion, not the whole suite.
        return fail(assertion, `judge unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
      const threshold = assertion.threshold ?? 0.7;
      return verdict.pass && verdict.score >= threshold
        ? pass(assertion, `score ${verdict.score.toFixed(2)}: ${verdict.reason}`)
        : fail(
            assertion,
            `score ${verdict.score.toFixed(2)} < ${threshold}: ${verdict.reason}`,
          );
    }
  }
}

export async function evaluateAssertions(
  assertions: Assertion[],
  run: Run,
  judge?: JudgeFn,
): Promise<AssertionResult[]> {
  const results: AssertionResult[] = [];
  for (const assertion of assertions) {
    results.push(await evaluateAssertion(assertion, run, judge));
  }
  return results;
}
