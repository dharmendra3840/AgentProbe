import { afterEach, describe, expect, it } from 'vitest';

import { BudgetGuard } from './reliability/budget';
import { computeCostUsd, formatCost, isPriced, registerUpstreamModel } from './pricing';
import { runSuite } from './evals/runner';
import { Tracer } from './tracer';
import type { ModelId, Run, Usage } from './types';
import { describeUpstream, fallbackLadder, parsePriceSpec, parseUpstream } from './upstream';

const DEEPSEEK = 'deepseek-v4-1-flash-1017' as ModelId;
const usage = (input: number, output: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});

afterEach(() => registerUpstreamModel(null));

describe('parseUpstream', () => {
  it('reads the model, price and judge the proxy reports', () => {
    expect(
      parseUpstream({
        ok: true,
        upstream: { model: 'deepseek-x', pricing: { input: 0.14, output: 0.28 }, judgeModel: 'judge-y' },
      }),
    ).toEqual({ model: 'deepseek-x', pricing: { input: 0.14, output: 0.28 }, judgeModel: 'judge-y' });
  });

  it('defaults the judge to the model and the price to unknown', () => {
    expect(parseUpstream({ upstream: { model: 'deepseek-x' } })).toEqual({
      model: 'deepseek-x',
      pricing: null,
      judgeModel: 'deepseek-x',
    });
  });

  it('treats an absent or malformed field as no swap', () => {
    expect(parseUpstream({ ok: true })).toBeNull();
    expect(parseUpstream({ upstream: null })).toBeNull();
    expect(parseUpstream({ upstream: { model: '' } })).toBeNull();
    expect(parseUpstream({ upstream: { model: 'x', pricing: { input: -1, output: 1 } } })).toBeNull();
    expect(parseUpstream(null)).toBeNull();
  });
});

describe('parsePriceSpec', () => {
  it('reads "input,output" per million tokens', () => {
    expect(parsePriceSpec('0.14, 0.28')).toEqual({ input: 0.14, output: 0.28 });
  });

  it('rejects anything else rather than price runs at zero', () => {
    for (const bad of ['0.14', '0.14,abc', '-1,2', '1,2,3', '']) {
      expect(() => parsePriceSpec(bad)).toThrow(/PROXY_MODEL_PRICE/);
    }
  });
});

describe('pricing a model the proxy swapped in', () => {
  it('is unpriced until the operator gives a price, and never silently $0', () => {
    expect(isPriced(DEEPSEEK)).toBe(false);
    expect(formatCost(0, true)).toBe('unpriced');
    expect(formatCost(0.0123, true)).toBe('$0.0123 + unpriced');
  });

  it('uses the reported price once registered', () => {
    registerUpstreamModel({ model: DEEPSEEK, pricing: { input: 0.14, output: 0.28 }, judgeModel: DEEPSEEK });
    expect(isPriced(DEEPSEEK)).toBe(true);
    expect(computeCostUsd(DEEPSEEK, usage(1_000_000, 1_000_000))).toBeCloseTo(0.42, 6);
  });

  it('forgets the price when the proxy stops reporting it', () => {
    registerUpstreamModel({ model: DEEPSEEK, pricing: { input: 1, output: 1 }, judgeModel: DEEPSEEK });
    registerUpstreamModel(null);
    expect(isPriced(DEEPSEEK)).toBe(false);
  });
});

describe('the budget cap with an unpriced model', () => {
  it('still trips: unpriced calls are charged at the dearest Claude rates, not $0', () => {
    const guard = new BudgetGuard(1);
    // 100K input tokens: $0.50 at Opus 5's $5/M. Counted as free, the cap
    // would never stop a runaway loop on this model.
    expect(guard.record(DEEPSEEK, usage(100_000, 0))).toBe(0);
    expect(guard.spent).toBeCloseTo(0.5, 6);
    expect(guard.wouldExceed()).toBe(false);
    guard.record(DEEPSEEK, usage(100_000, 0));
    expect(guard.wouldExceed()).toBe(true);
  });

  it('charges the real price once one is known', () => {
    registerUpstreamModel({ model: DEEPSEEK, pricing: { input: 0.14, output: 0.28 }, judgeModel: DEEPSEEK });
    const guard = new BudgetGuard(1);
    guard.record(DEEPSEEK, usage(1_000_000, 0));
    expect(guard.spent).toBeCloseTo(0.14, 6);
  });
});

describe('traces of an unpriced model', () => {
  const tracer = () =>
    new Tracer({ runId: 'run_u', agentId: 'default', agentVersion: 1, input: 'hi', now: () => 1_000 });

  it('flags the span and the run, so no screen shows $0 as the cost', () => {
    const t = tracer();
    t.startSpan({ type: 'llm_call', name: 'call', model: DEEPSEEK }).end({ usage: usage(500, 50) });
    const run = t.snapshot();
    expect(run.spans[0].unpriced).toBe(true);
    expect(run.unpriced).toBe(true);
    expect(run.totalCostUsd).toBe(0);
  });

  it('leaves a priced run unflagged', () => {
    const t = tracer();
    t.startSpan({ type: 'llm_call', name: 'call', model: 'claude-opus-5-5' }).end({ usage: usage(500, 50) });
    expect(t.snapshot().unpriced).toBeUndefined();
  });

  it('carries the flag into a suite result', async () => {
    const result = await runSuite({
      suite: {
        id: 's',
        name: 's',
        repetitions: 1,
        cases: [{ id: 'C-1', input: 'hi', tags: [], assertions: [] }],
      },
      runCase: async (): Promise<Run> => {
        const t = tracer();
        t.startSpan({ type: 'llm_call', name: 'call', model: DEEPSEEK }).end({ usage: usage(10, 1) });
        t.finish('ok', { output: 'hello' });
        return t.snapshot();
      },
      baseline: null,
      chaosProfileId: null,
    });
    expect(result.unpriced).toBe(true);
  });
});

describe('fallbackLadder', () => {
  const upstream = { model: 'deepseek-x', pricing: null, judgeModel: 'deepseek-x' };

  it('keeps the Claude ladder when the proxy runs what the app asks for', () => {
    expect(fallbackLadder(['claude-sonnet-5-5', 'claude-haiku-5-5'], null)).toEqual([
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
  });

  it('has no ladder when every rung would be the same swapped-in model', () => {
    expect(fallbackLadder(['claude-sonnet-5-5', 'claude-haiku-5-5'], upstream)).toEqual([]);
  });

  it('describes the swap honestly, including self-grading', () => {
    const text = describeUpstream(upstream);
    expect(text).toMatch(/every request on deepseek-x/);
    expect(text).toMatch(/unpriced/);
    expect(text).toMatch(/no fallback ladder/);
    expect(text).toMatch(/grades its own answers/);
  });
});
