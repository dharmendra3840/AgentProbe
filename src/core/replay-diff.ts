/**
 * Side-by-side replay diff (PRD FR-2.6).
 *
 * Lines the two runs' span trees up step by step, so "the replay called
 * calculate where the original called getWeather" reads as one row with the
 * original on the left and the replay on the right. Alignment is a longest
 * common subsequence over each step's identity (span type + name): a step
 * present in both lines up even when other steps were added around it.
 *
 * The comparison is about shape and outcome, not timing: durations always
 * differ, so they are shown but never make a row "changed".
 */

import { spanLabel } from './timeline';
import type { Run, Span } from './types';

export interface DiffStep {
  span: Span;
  /** Identity used for alignment. Model calls by turn, everything else by name. */
  key: string;
  label: string;
  depth: number;
}

export type DiffKind = 'same' | 'changed' | 'removed' | 'added';

export interface DiffRow {
  kind: DiffKind;
  /** The original run's step; absent when the replay added one. */
  left?: DiffStep;
  /** The replay's step; absent when the replay dropped one. */
  right?: DiffStep;
  /** What differs between two aligned steps, in words. Empty unless `changed`. */
  changes: string[];
}

export interface ReplayDiffResult {
  rows: DiffRow[];
  counts: Record<DiffKind, number>;
  /** True when every row is `same`: the replay took exactly the same route. */
  identical: boolean;
  sameOutput: boolean;
}

/**
 * The run's steps in tree order: each span followed by its children, siblings
 * by start time. A passing schema check is left out — every tool call has
 * one, so it only adds rows that never differ; a failing one is kept.
 */
export function stepsOf(run: Run): DiffStep[] {
  const children = new Map<string | null, Span[]>();
  const ids = new Set(run.spans.map((span) => span.id));
  for (const span of run.spans) {
    // A span whose parent is missing (a cut-short export) hangs off the root.
    const parent = span.parentId && ids.has(span.parentId) ? span.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(span);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.startedAt - b.startedAt);

  const steps: DiffStep[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const span of children.get(parentId) ?? []) {
      const quiet = span.type === 'validation' && span.status === 'ok';
      if (!quiet) {
        steps.push({ span, key: keyOf(span), label: spanLabel(span), depth });
      }
      walk(span.id, quiet ? depth : depth + 1);
    }
  };
  walk(null, 0);
  return steps;
}

function keyOf(span: Span): string {
  if (span.type === 'llm_call') {
    const turn = span.name.match(/#(\d+)/)?.[1] ?? '';
    return `llm_call#${turn}:${span.attempt}`;
  }
  // Arguments are part of a tool call's identity, so with two parallel
  // getWeather calls the Delhi one lines up with Delhi, not with whichever
  // happened to start first.
  if (span.type === 'tool_call') return `tool_call:${span.name}:${canonical(span.request)}`;
  return `${span.type}:${span.name}:${span.attempt}`;
}

/** Stable JSON for comparing tool arguments regardless of key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export function changesBetween(left: Span, right: Span): string[] {
  const changes: string[] = [];
  if (left.status !== right.status) changes.push(`${left.status} → ${right.status}`);
  if (left.error?.taxonomy !== right.error?.taxonomy && (left.error || right.error)) {
    changes.push(`error: ${left.error?.taxonomy ?? 'none'} → ${right.error?.taxonomy ?? 'none'}`);
  }
  if (left.type === 'tool_call' && canonical(left.request) !== canonical(right.request)) {
    changes.push('different arguments');
  }
  if (left.model && right.model && left.model !== right.model) {
    changes.push(`model ${left.model} → ${right.model}`);
  }
  if ((left.chaosInjected ?? null) !== (right.chaosInjected ?? null)) {
    changes.push(`chaos: ${left.chaosInjected ?? 'none'} → ${right.chaosInjected ?? 'none'}`);
  }
  const leftEvent = left.breaker?.event ?? null;
  const rightEvent = right.breaker?.event ?? null;
  if (leftEvent !== rightEvent) {
    changes.push(`breaker: ${leftEvent ?? 'quiet'} → ${rightEvent ?? 'quiet'}`);
  }
  return changes;
}

export function diffRuns(original: Run, replay: Run): ReplayDiffResult {
  const a = stepsOf(original);
  const b = stepsOf(replay);

  // LCS table over step keys, filled from the end so the walk below is forward.
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i].key === b[j].key ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].key === b[j].key) {
      const changes = changesBetween(a[i].span, b[j].span);
      rows.push({ kind: changes.length ? 'changed' : 'same', left: a[i], right: b[j], changes });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      // On a tie the removal goes first, so a swapped step pairs up below.
      rows.push({ kind: 'removed', left: a[i], changes: [] });
      i++;
    } else {
      rows.push({ kind: 'added', right: b[j], changes: [] });
      j++;
    }
  }
  const paired = pairReplacements(rows);

  const counts: Record<DiffKind, number> = { same: 0, changed: 0, removed: 0, added: 0 };
  for (const row of paired) counts[row.kind] += 1;
  return {
    rows: paired,
    counts,
    identical: counts.changed + counts.removed + counts.added === 0,
    sameOutput: original.output.trim() === replay.output.trim(),
  };
}

/**
 * Pairs a removed step with an added one right after it when both are the
 * same kind of span, e.g. getWeather replaced by calculate. Reads as one
 * "replaced" row instead of a removal and an addition several rows apart.
 */
export function pairReplacements(rows: DiffRow[]): DiffRow[] {
  const out: DiffRow[] = [];
  for (let k = 0; k < rows.length; k++) {
    const row = rows[k];
    const next = rows[k + 1];
    if (
      row.kind === 'removed' &&
      next?.kind === 'added' &&
      row.left!.span.type === next.right!.span.type &&
      row.left!.depth === next.right!.depth
    ) {
      const renamed = row.left!.label !== next.right!.label;
      out.push({
        kind: 'changed',
        left: row.left,
        right: next.right,
        changes: [
          ...(renamed ? [`${row.left!.label} → ${next.right!.label}`] : []),
          ...changesBetween(row.left!.span, next.right!.span).filter(
            (change) => !renamed || change !== 'different arguments',
          ),
        ],
      });
      k++;
      continue;
    }
    out.push(row);
  }
  return out;
}
