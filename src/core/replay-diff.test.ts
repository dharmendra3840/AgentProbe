import { describe, expect, it } from 'vitest';

import { diffRuns, stepsOf } from './replay-diff';
import type { Run, Span } from './types';

let clock = 0;
let ids = 0;
function span(patch: Partial<Span> & Pick<Span, 'type' | 'name'>): Span {
  clock += 10;
  ids += 1;
  return {
    id: `s${ids}`,
    runId: 'r',
    parentId: null,
    startedAt: clock,
    endedAt: clock + 5,
    status: 'ok',
    attempt: 1,
    ...patch,
  };
}

function run(spans: Span[], output = 'Answer'): Run {
  return {
    id: `run_${ids}`,
    agentId: 'default',
    agentVersion: 1,
    input: 'q',
    output,
    status: 'ok',
    startedAt: 0,
    endedAt: clock + 10,
    durationMs: clock + 10,
    iterations: 2,
    totalCostUsd: 0,
    chaosProfileId: null,
    spans,
  };
}

/** model #1 → tool (with its schema check) → model #2 */
function weatherRun(tool = 'getWeather', input: unknown = { location: 'Delhi' }, toolPatch: Partial<Span> = {}) {
  const m1 = span({ type: 'llm_call', name: 'messages.create #1' });
  const call = span({ type: 'tool_call', name: tool, request: input, ...toolPatch });
  const check = span({ type: 'validation', name: `validate:${tool}`, parentId: call.id });
  const m2 = span({ type: 'llm_call', name: 'messages.create #2' });
  return run([m1, call, check, m2]);
}

describe('stepsOf', () => {
  it('walks the tree and leaves out passing schema checks', () => {
    expect(stepsOf(weatherRun()).map((step) => step.label)).toEqual(['Model #1', 'getWeather', 'Model #2']);
  });

  it('keeps a failing schema check, nested under its tool call', () => {
    const m1 = span({ type: 'llm_call', name: 'messages.create #1' });
    const call = span({ type: 'tool_call', name: 'calculate', status: 'error' });
    const check = span({ type: 'validation', name: 'validate:calculate', parentId: call.id, status: 'error' });
    const steps = stepsOf(run([m1, call, check]));
    expect(steps.map((step) => [step.label, step.depth])).toEqual([
      ['Model #1', 0],
      ['calculate', 0],
      ['validate', 1],
    ]);
  });
});

describe('diffRuns', () => {
  it('calls the same route identical, whatever the timings', () => {
    const result = diffRuns(weatherRun(), weatherRun());
    expect(result.identical).toBe(true);
    expect(result.rows.map((row) => row.kind)).toEqual(['same', 'same', 'same']);
  });

  it('flags changed arguments, status and chaos on an aligned step', () => {
    const result = diffRuns(
      weatherRun(),
      weatherRun('getWeather', { location: 'Mumbai' }, { status: 'error', chaosInjected: 'tool-timeout' }),
    );
    const row = result.rows[1];
    expect(row.kind).toBe('changed');
    expect(row.changes).toEqual(['ok → error', 'different arguments', 'chaos: none → tool-timeout']);
  });

  it('ignores argument key order', () => {
    const result = diffRuns(
      weatherRun('getWeather', { location: 'Delhi', unit: 'c' }),
      weatherRun('getWeather', { unit: 'c', location: 'Delhi' }),
    );
    expect(result.identical).toBe(true);
  });

  it('pairs a swapped tool into one replaced row', () => {
    const result = diffRuns(weatherRun('getWeather'), weatherRun('calculate'));
    expect(result.rows.map((row) => row.kind)).toEqual(['same', 'changed', 'same']);
    expect(result.rows[1].changes).toEqual(['getWeather → calculate']);
    expect(result.counts).toEqual({ same: 2, changed: 1, removed: 0, added: 0 });
  });

  it('shows an extra turn as added, with the shared steps still aligned', () => {
    const original = weatherRun();
    const m1 = span({ type: 'llm_call', name: 'messages.create #1' });
    const a = span({ type: 'tool_call', name: 'getWeather', request: { location: 'Delhi' } });
    const m2 = span({ type: 'llm_call', name: 'messages.create #2' });
    const save = span({ type: 'tool_call', name: 'saveNote', request: { title: 'x' } });
    const m3 = span({ type: 'llm_call', name: 'messages.create #3' });
    const result = diffRuns(original, run([m1, a, m2, save, m3]));
    expect(result.rows.map((row) => [row.kind, row.left?.label ?? '', row.right?.label ?? ''])).toEqual([
      ['same', 'Model #1', 'Model #1'],
      ['same', 'getWeather', 'getWeather'],
      ['same', 'Model #2', 'Model #2'],
      ['added', '', 'saveNote'],
      ['added', '', 'Model #3'],
    ]);
  });

  it('lines parallel calls up by their arguments, not their start order', () => {
    const m1 = span({ type: 'llm_call', name: 'messages.create #1' });
    const delhi = span({ type: 'tool_call', name: 'getWeather', request: { location: 'Delhi' } });
    const mumbai = span({ type: 'tool_call', name: 'getWeather', request: { location: 'Mumbai' } });
    const original = run([m1, delhi, mumbai]);
    const r1 = span({ type: 'llm_call', name: 'messages.create #1' });
    const onlyMumbai = span({ type: 'tool_call', name: 'getWeather', request: { location: 'Mumbai' } });
    const result = diffRuns(original, run([r1, onlyMumbai]));
    expect(result.rows.map((row) => [row.kind, row.left?.span.request, row.right?.span.request])).toEqual([
      ['same', undefined, undefined],
      ['removed', { location: 'Delhi' }, undefined],
      ['same', { location: 'Mumbai' }, { location: 'Mumbai' }],
    ]);
  });

  it('shows a dropped step as removed', () => {
    const m1 = span({ type: 'llm_call', name: 'messages.create #1' });
    const result = diffRuns(weatherRun(), run([m1]));
    expect(result.counts.removed).toBe(2);
    expect(result.identical).toBe(false);
  });

  it('reports whether the final answer changed', () => {
    expect(diffRuns(run([], 'Sunny'), run([], ' Sunny ')).sameOutput).toBe(true);
    expect(diffRuns(run([], 'Sunny'), run([], 'Rain')).sameOutput).toBe(false);
  });
});
