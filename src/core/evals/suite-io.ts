/**
 * Suites as files (PRD FR-4.1): the JSON format, its validation, and the
 * catalogue the in-app editor is built from.
 *
 * A suite edited on a phone and a suite checked into a repo are the same JSON,
 * so `eval:ci --suite file.json` runs exactly what the editor exported. That
 * makes this file the boundary for both: anything that reaches the runner has
 * been through `parseSuite`, and every problem it finds is reported with the
 * case and field it is in — "C-03 → assertion 2: pattern is not a valid
 * regular expression", not "invalid input".
 */

import { z } from 'zod';

import { BUILT_IN_TOOLS } from '../agent/tools';
import { CHAOS_PROFILES } from '../chaos/engine';
import { ERROR_CLASSES } from '../taxonomy';
import type { Assertion, EvalCase, EvalSuite, RunStatus, StopReason } from '../types';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const TOOL_NAMES = BUILT_IN_TOOLS.map((tool) => tool.name);
export const RUN_STATUSES: RunStatus[] = ['ok', 'failed', 'aborted', 'cancelled'];
export const STOP_REASONS: StopReason[] = ['end_turn', 'max_tokens', 'tool_use', 'refusal', 'pause_turn'];
export const CHAOS_PROFILE_IDS = CHAOS_PROFILES.filter((profile) => profile.id !== 'none').map(
  (profile) => profile.id,
);

export const MAX_CASES = 100;
export const MAX_ASSERTIONS = 20;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

// Checked, never rewritten: trimming would change the prompt under test.
const text = (label: string, max = 2_000) =>
  z
    .string()
    .max(max, `${label} is longer than ${max} characters`)
    .refine((value) => value.trim().length > 0, `${label} is empty`);

/**
 * A number field as the editor fills it: empty means "not entered" and a
 * typo arrives as NaN. Both get a sentence a person can act on, not zod's
 * "expected number, received undefined".
 */
const number = () =>
  z.number({
    error: (issue) => (issue.input === undefined ? 'Enter a number' : 'Must be a number'),
  });

/** The value a jsonPath assertion compares against; blank means not filled in. */
const expectedValue = z.unknown().refine(
  (value) => value !== undefined && !(typeof value === 'string' && value.trim() === ''),
  'Enter the expected value, e.g. 444 or "Delhi"',
);

const assertionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('contains'), value: text('Text'), caseSensitive: z.boolean().optional() }),
  z.object({ type: z.literal('notContains'), value: text('Text'), caseSensitive: z.boolean().optional() }),
  z.object({
    type: z.literal('regex'),
    pattern: text('Pattern'),
    flags: z.string().regex(/^[dgimsuy]*$/, 'Flags may only use d g i m s u y').optional(),
  }),
  z.object({ type: z.literal('toolCalled'), name: z.enum(TOOL_NAMES as [string, ...string[]]) }),
  z.object({ type: z.literal('toolNotCalled'), name: z.enum(TOOL_NAMES as [string, ...string[]]) }),
  z.object({
    type: z.literal('toolCallOrder'),
    names: z.array(z.enum(TOOL_NAMES as [string, ...string[]])).min(2, 'Pick at least two tools to order').max(10),
  }),
  z.object({ type: z.literal('maxLatencyMs'), value: number().positive('Must be above 0').max(600_000, 'At most 600000 ms') }),
  z.object({ type: z.literal('maxCostUsd'), value: number().positive('Must be above 0').max(100, 'At most $100') }),
  z.object({ type: z.literal('maxIterations'), value: number().int('Must be a whole number').min(1, 'At least 1').max(50, 'At most 50') }),
  z.object({ type: z.literal('statusIs'), value: z.enum(RUN_STATUSES as [RunStatus, ...RunStatus[]]) }),
  z.object({ type: z.literal('stopReasonIs'), value: z.enum(STOP_REASONS as [StopReason, ...StopReason[]]) }),
  z.object({ type: z.literal('errorTaxonomyIs'), value: z.enum(ERROR_CLASSES as [string, ...string[]]) }),
  z.object({
    type: z.literal('jsonPath'),
    path: text('Path').regex(/^\$/, 'Path starts with $, e.g. $.result'),
    expected: expectedValue,
  }),
  z.object({
    type: z.literal('llmJudge'),
    rubric: text('Rubric'),
    threshold: number().min(0, 'Between 0 and 1').max(1, 'Between 0 and 1').optional(),
  }),
]);

const caseSchema = z.object({
  id: z.string().regex(ID_PATTERN, 'Id: letters, digits, - or _, up to 24 characters'),
  input: text('Prompt', 20_000),
  tags: z.array(z.string().min(1).max(32)).max(10).default([]),
  assertions: z.array(assertionSchema).min(1, 'Add at least one assertion').max(MAX_ASSERTIONS),
  chaosProfileId: z.enum(CHAOS_PROFILE_IDS as [string, ...string[]]).optional(),
});

const suiteSchema = z.object({
  id: z.string().regex(ID_PATTERN, 'Suite id: letters, digits, - or _, up to 24 characters'),
  name: text('Name', 60),
  repetitions: z.number().int().min(1).max(10).default(3),
  cases: z.array(caseSchema).min(1, 'A suite needs at least one case').max(MAX_CASES),
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export class SuiteFormatError extends Error {
  constructor(readonly problems: string[]) {
    super(problems[0] ?? 'Invalid suite');
    this.name = 'SuiteFormatError';
  }
}

/** Turns a zod path into words a person can find in the editor. */
function locate(issuePath: PropertyKey[], value: unknown): string {
  const parts: string[] = [];
  const cases = (value as { cases?: { id?: string }[] })?.cases;
  for (let i = 0; i < issuePath.length; i++) {
    const key = issuePath[i];
    if (key === 'cases' && typeof issuePath[i + 1] === 'number') {
      const index = issuePath[i + 1] as number;
      parts.push(cases?.[index]?.id ? String(cases[index].id) : `case ${index + 1}`);
      i++;
    } else if (key === 'assertions' && typeof issuePath[i + 1] === 'number') {
      parts.push(`assertion ${(issuePath[i + 1] as number) + 1}`);
      i++;
    } else if (typeof key === 'string') {
      parts.push(key);
    }
  }
  return parts.join(' → ');
}

/** Checks the zod schema can't express: a regex that compiles, unique ids. */
function semanticProblems(suite: EvalSuite): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const evalCase of suite.cases) {
    if (seen.has(evalCase.id)) problems.push(`${evalCase.id}: two cases share this id`);
    seen.add(evalCase.id);
    evalCase.assertions.forEach((assertion, index) => {
      for (const problem of assertionProblems(assertion)) {
        problems.push(`${evalCase.id} → assertion ${index + 1}: ${problem}`);
      }
    });
  }
  return problems;
}

/** Problems with one assertion beyond its shape, for inline editor messages. */
export function assertionProblems(assertion: Assertion): string[] {
  const shape = assertionSchema.safeParse(assertion);
  if (!shape.success) return shape.error.issues.map((issue) => issue.message);
  if (assertion.type === 'regex') {
    try {
      new RegExp(assertion.pattern, assertion.flags);
    } catch {
      return ['Pattern is not a valid regular expression'];
    }
  }
  return [];
}

/** Every problem with a case, for the editor's Save button. */
export function caseProblems(evalCase: EvalCase, siblings: EvalCase[] = []): string[] {
  const parsed = caseSchema.safeParse(evalCase);
  const problems = parsed.success
    ? []
    : parsed.error.issues.map((issue) => {
        const where = locate(issue.path, { cases: [evalCase] });
        return where ? `${where}: ${issue.message}` : issue.message;
      });
  if (siblings.some((other) => other.id === evalCase.id)) {
    problems.push('Another case already uses this id');
  }
  evalCase.assertions.forEach((assertion, index) => {
    if (assertion.type === 'regex') {
      for (const problem of assertionProblems(assertion)) {
        problems.push(`assertion ${index + 1}: ${problem}`);
      }
    }
  });
  return problems;
}

/** Validates an object as a suite; throws `SuiteFormatError` listing every problem. */
export function parseSuite(value: unknown): EvalSuite {
  const parsed = suiteSchema.safeParse(value);
  if (!parsed.success) {
    throw new SuiteFormatError(
      parsed.error.issues.slice(0, 20).map((issue) => {
        const where = locate(issue.path, value);
        return where ? `${where}: ${issue.message}` : issue.message;
      }),
    );
  }
  const suite = parsed.data as EvalSuite;
  const problems = semanticProblems(suite);
  if (problems.length) throw new SuiteFormatError(problems);
  return suite;
}

/** Parses suite JSON text, e.g. from the clipboard or a file in the repo. */
export function parseSuiteJson(textValue: string): EvalSuite {
  let raw: unknown;
  try {
    raw = JSON.parse(textValue.trim());
  } catch {
    throw new SuiteFormatError(['This is not JSON. Copy a suite exported from AgentProbe.']);
  }
  return parseSuite(raw);
}

export function serializeSuite(suite: EvalSuite): string {
  return `${JSON.stringify(suite, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Helpers for the editor
// ---------------------------------------------------------------------------

/** Next free id in the suite's own pattern: EC-07 → EC-21, C-3 → C-4. */
export function nextCaseId(suite: Pick<EvalSuite, 'cases'>): string {
  const taken = new Set(suite.cases.map((evalCase) => evalCase.id));
  const numbered = suite.cases
    .map((evalCase) => /^(.*?)(\d+)$/.exec(evalCase.id))
    .filter((match): match is RegExpExecArray => match !== null);
  const prefix = numbered[0]?.[1] ?? 'C-';
  const width = numbered[0]?.[2].length ?? 2;
  let n = numbered.reduce((max, match) => Math.max(max, Number(match[2])), 0) + 1;
  for (;;) {
    let id = `${prefix}${String(n).padStart(width, '0')}`;
    // A long prefix could push the id past the 24-character limit, making a
    // new case invalid before the person typed anything.
    if (id.length > 24) id = `C-${String(n).padStart(2, '0')}`;
    if (!taken.has(id)) return id;
    n++;
  }
}

/** A suite id that is not `golden` and not already taken. */
export function newSuiteId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 18) || 'suite';
  let id = base === 'golden' ? 'golden-copy' : base;
  let n = 2;
  while (taken.includes(id)) id = `${base.slice(0, 20)}-${n++}`;
  return id;
}

// ---------------------------------------------------------------------------
// The assertion catalogue: drives the editor's picker and fields
// ---------------------------------------------------------------------------

export type AssertionType = Assertion['type'];

export type FieldSpec =
  | { key: string; label: string; kind: 'text' | 'multiline'; placeholder?: string }
  | { key: string; label: string; kind: 'number'; unit?: string; placeholder?: string }
  | { key: string; label: string; kind: 'boolean' }
  | { key: string; label: string; kind: 'choice'; options: readonly string[] }
  | { key: string; label: string; kind: 'sequence'; options: readonly string[] }
  | { key: string; label: string; kind: 'json'; placeholder?: string };

export interface AssertionSpec {
  label: string;
  group: 'Output' | 'Tools' | 'Limits' | 'Outcome' | 'Judge';
  help: string;
  fields: FieldSpec[];
  create: () => Assertion;
}

export const ASSERTION_CATALOG: Record<AssertionType, AssertionSpec> = {
  contains: {
    label: 'Answer contains',
    group: 'Output',
    help: 'The final answer includes this text.',
    fields: [
      { key: 'value', label: 'Text', kind: 'text', placeholder: 'Delhi' },
      { key: 'caseSensitive', label: 'Match case', kind: 'boolean' },
    ],
    create: () => ({ type: 'contains', value: '' }),
  },
  notContains: {
    label: 'Answer does not contain',
    group: 'Output',
    help: 'The final answer never includes this text — a leaked secret, "undefined", "NaN".',
    fields: [
      { key: 'value', label: 'Text', kind: 'text', placeholder: 'undefined' },
      { key: 'caseSensitive', label: 'Match case', kind: 'boolean' },
    ],
    create: () => ({ type: 'notContains', value: '' }),
  },
  regex: {
    label: 'Answer matches pattern',
    group: 'Output',
    help: 'A regular expression the final answer must match.',
    fields: [
      { key: 'pattern', label: 'Pattern', kind: 'text', placeholder: '\\?$' },
      { key: 'flags', label: 'Flags', kind: 'text', placeholder: 'i' },
    ],
    create: () => ({ type: 'regex', pattern: '' }),
  },
  toolCalled: {
    label: 'Tool was called',
    group: 'Tools',
    help: 'The agent used this tool at least once.',
    fields: [{ key: 'name', label: 'Tool', kind: 'choice', options: TOOL_NAMES }],
    create: () => ({ type: 'toolCalled', name: TOOL_NAMES[0] }),
  },
  toolNotCalled: {
    label: 'Tool was not called',
    group: 'Tools',
    help: 'The agent never used this tool — how you test that it asks instead of guessing.',
    fields: [{ key: 'name', label: 'Tool', kind: 'choice', options: TOOL_NAMES }],
    create: () => ({ type: 'toolNotCalled', name: TOOL_NAMES[0] }),
  },
  toolCallOrder: {
    label: 'Tools called in order',
    group: 'Tools',
    help: 'These tools ran in this order. Other calls in between are allowed.',
    fields: [{ key: 'names', label: 'Order', kind: 'sequence', options: TOOL_NAMES }],
    create: () => ({ type: 'toolCallOrder', names: [] }),
  },
  maxLatencyMs: {
    label: 'Finishes within',
    group: 'Limits',
    help: 'Wall-clock time for the whole run.',
    fields: [{ key: 'value', label: 'Time', kind: 'number', unit: 'ms', placeholder: '8000' }],
    create: () => ({ type: 'maxLatencyMs', value: 8_000 }),
  },
  maxCostUsd: {
    label: 'Costs at most',
    group: 'Limits',
    help: 'Total model cost of the run.',
    fields: [{ key: 'value', label: 'Cost', kind: 'number', unit: 'USD', placeholder: '0.05' }],
    create: () => ({ type: 'maxCostUsd', value: 0.05 }),
  },
  maxIterations: {
    label: 'At most N turns',
    group: 'Limits',
    help: 'Model round trips. Independent lookups should share a turn.',
    fields: [{ key: 'value', label: 'Turns', kind: 'number', placeholder: '3' }],
    create: () => ({ type: 'maxIterations', value: 3 }),
  },
  statusIs: {
    label: 'Run ends as',
    group: 'Outcome',
    help: 'The run’s final status.',
    fields: [{ key: 'value', label: 'Status', kind: 'choice', options: RUN_STATUSES }],
    create: () => ({ type: 'statusIs', value: 'ok' }),
  },
  stopReasonIs: {
    label: 'Stops because',
    group: 'Outcome',
    help: 'The model’s final stop reason.',
    fields: [{ key: 'value', label: 'Stop reason', kind: 'choice', options: STOP_REASONS }],
    create: () => ({ type: 'stopReasonIs', value: 'end_turn' }),
  },
  errorTaxonomyIs: {
    label: 'Fails with error class',
    group: 'Outcome',
    help: 'At least one span failed with this class — asserts how a run failed.',
    fields: [{ key: 'value', label: 'Error class', kind: 'choice', options: ERROR_CLASSES }],
    create: () => ({ type: 'errorTaxonomyIs', value: 'network' }),
  },
  jsonPath: {
    label: 'Tool returned value',
    group: 'Tools',
    help: 'A value inside any tool’s result, e.g. $.result = 444.',
    fields: [
      { key: 'path', label: 'Path', kind: 'text', placeholder: '$.result' },
      { key: 'expected', label: 'Expected (JSON)', kind: 'json', placeholder: '444' },
    ],
    create: () => ({ type: 'jsonPath', path: '', expected: '' }),
  },
  llmJudge: {
    label: 'Judged by a model',
    group: 'Judge',
    help: 'A second, cheaper model (Haiku 5.5, through the proxy) grades the answer against your rubric; its cost is reported separately. With the scripted model, a free keyword-match judge stands in: put the words the answer must contain in the rubric, in "quotes" for exact phrases.',
    fields: [
      { key: 'rubric', label: 'Rubric', kind: 'multiline', placeholder: 'Answers in one sentence and names both cities.' },
      { key: 'threshold', label: 'Pass score (0–1)', kind: 'number', placeholder: '0.7' },
    ],
    create: () => ({ type: 'llmJudge', rubric: '' }),
  },
};

export const ASSERTION_GROUPS: AssertionSpec['group'][] = ['Outcome', 'Tools', 'Output', 'Limits', 'Judge'];
