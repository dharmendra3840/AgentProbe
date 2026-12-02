import { describe, expect, it } from 'vitest';

import type { EvalCase, EvalSuite } from '../types';
import {
  ASSERTION_CATALOG,
  assertionProblems,
  caseProblems,
  newSuiteId,
  nextCaseId,
  parseSuite,
  parseSuiteJson,
  serializeSuite,
  SuiteFormatError,
} from './suite-io';
import { GOLDEN_SUITE } from './suites/golden';

const goodCase = (patch: Partial<EvalCase> = {}): EvalCase => ({
  id: 'C-01',
  input: 'What is 2 + 2?',
  tags: ['happy-path'],
  assertions: [{ type: 'statusIs', value: 'ok' }],
  ...patch,
});

const suite = (cases: EvalCase[], patch: Partial<EvalSuite> = {}): EvalSuite => ({
  id: 'custom',
  name: 'Custom',
  repetitions: 3,
  cases,
  ...patch,
});

const problemsOf = (value: unknown): string[] => {
  try {
    parseSuite(value);
    return [];
  } catch (err) {
    if (err instanceof SuiteFormatError) return err.problems;
    throw err;
  }
};

describe('suite format', () => {
  it('round-trips the built-in golden suite unchanged', () => {
    // The editor's "Duplicate" starts from this, and eval:ci --suite reads
    // what the editor exports: the format must hold every real case exactly.
    expect(parseSuiteJson(serializeSuite(GOLDEN_SUITE))).toEqual(GOLDEN_SUITE);
  });

  it('accepts a minimal suite and fills defaults', () => {
    const parsed = parseSuite({ id: 'x', name: 'X', cases: [{ id: 'a', input: 'hi', assertions: [{ type: 'statusIs', value: 'ok' }] }] });
    expect(parsed.repetitions).toBe(3);
    expect(parsed.cases[0].tags).toEqual([]);
  });

  it('says where each problem is, by case id and assertion number', () => {
    const problems = problemsOf(
      suite([
        goodCase(),
        goodCase({
          id: 'C-02',
          assertions: [
            { type: 'statusIs', value: 'ok' },
            { type: 'regex', pattern: '([unclosed' },
          ],
        }),
      ]),
    );
    expect(problems).toEqual(['C-02 → assertion 2: Pattern is not a valid regular expression']);
  });

  it.each([
    ['an empty prompt', suite([goodCase({ input: '   ' })]), /Prompt is empty/],
    ['no assertions', suite([goodCase({ assertions: [] })]), /at least one assertion/],
    ['a tool that does not exist', suite([goodCase({ assertions: [{ type: 'toolCalled', name: 'deleteAll' }] })]), /assertion 1/],
    ['a one-tool order', suite([goodCase({ assertions: [{ type: 'toolCallOrder', names: ['calculate'] }] })]), /at least two tools/],
    ['a negative budget', suite([goodCase({ assertions: [{ type: 'maxCostUsd', value: -1 }] })]), /above 0/],
    ['an unknown chaos profile', suite([goodCase({ chaosProfileId: 'tornado' })]), /chaosProfileId/],
    ['a jsonPath without $', suite([goodCase({ assertions: [{ type: 'jsonPath', path: 'result', expected: 4 }] })]), /starts with \$/],
    ['duplicate case ids', suite([goodCase(), goodCase()]), /two cases share this id/],
    ['no cases', suite([]), /at least one case/],
    ['a bad suite id', suite([goodCase()], { id: 'has spaces' }), /Suite id/],
  ])('rejects %s', (_label, value, pattern) => {
    const problems = problemsOf(value);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toMatch(pattern);
  });

  it('explains non-JSON input instead of throwing a parser error', () => {
    expect(() => parseSuiteJson('not json')).toThrow(/not JSON/);
  });
});

describe('messages a person can act on', () => {
  it('asks for a number when a number field is cleared or mistyped', () => {
    expect(assertionProblems({ type: 'maxIterations', value: undefined as unknown as number })).toEqual([
      'Enter a number',
    ]);
    expect(assertionProblems({ type: 'maxCostUsd', value: Number('abc') })).toEqual(['Must be a number']);
    expect(assertionProblems({ type: 'maxIterations', value: 2.5 })).toEqual(['Must be a whole number']);
    expect(assertionProblems({ type: 'llmJudge', rubric: 'x', threshold: 3 })).toEqual(['Between 0 and 1']);
  });

  it('requires an expected value for a tool-result check', () => {
    // An empty expectation used to save, then fail every run with a
    // confusing "expected \"\", got 360".
    for (const expected of ['', '   ', undefined]) {
      expect(assertionProblems({ type: 'jsonPath', path: '$.result', expected })).toEqual([
        'Enter the expected value, e.g. 444 or "Delhi"',
      ]);
    }
    for (const expected of [0, false, null, 'Delhi', [1, 2], { a: 1 }]) {
      expect(assertionProblems({ type: 'jsonPath', path: '$.result', expected })).toEqual([]);
    }
  });
});

describe('editor helpers', () => {
  it('continues the suite’s own numbering for new cases', () => {
    expect(nextCaseId(GOLDEN_SUITE)).toBe('EC-21');
    expect(nextCaseId({ cases: [goodCase({ id: 'C-1' }), goodCase({ id: 'C-7' })] })).toBe('C-8');
    expect(nextCaseId({ cases: [] })).toBe('C-01');
    // Never longer than the 24-character id limit.
    const long = nextCaseId({ cases: [goodCase({ id: 'ABCDEFGHIJKLMNOPQRSTUV99' })] });
    expect(long.length).toBeLessThanOrEqual(24);
    expect(caseProblems(goodCase({ id: long }))).toEqual([]);
  });

  it('makes a unique suite id that never claims golden', () => {
    expect(newSuiteId('My Weather Checks!', [])).toBe('my-weather-checks');
    expect(newSuiteId('Golden', [])).toBe('golden-copy');
    expect(newSuiteId('Smoke', ['smoke', 'smoke-2'])).toBe('smoke-3');
  });

  it('reports a case problem the editor can show before saving', () => {
    expect(caseProblems(goodCase())).toEqual([]);
    expect(caseProblems(goodCase(), [goodCase()])).toContain('Another case already uses this id');
    expect(caseProblems(goodCase({ input: '' })).join()).toMatch(/Prompt is empty/);
  });

  it('gives every assertion type a valid starting value, except fields the person must fill', () => {
    for (const [type, spec] of Object.entries(ASSERTION_CATALOG)) {
      const created = spec.create();
      expect(created.type).toBe(type);
      // Text fields start empty on purpose (nothing sensible to guess), and an
      // order needs the person to pick tools; everything else is ready to run.
      const needsInput = ['contains', 'notContains', 'regex', 'toolCallOrder', 'jsonPath', 'llmJudge'];
      expect(assertionProblems(created).length === 0).toBe(!needsInput.includes(type));
    }
  });
});
