import { describe, expect, it } from 'vitest';

import {
  AgentError,
  CancelledError,
  classifyError,
  classifyResponse,
  classifyStatus,
  emptyErrorCounts,
  ERROR_CLASSES,
  ERROR_LABELS,
  isCancellation,
  isRetryable,
  toAgentError,
} from './taxonomy';
import { addUsage, cacheHitRate, computeCostUsd, emptyUsage, formatUsd } from './pricing';

describe('classifyStatus', () => {
  it('maps HTTP statuses onto the taxonomy', () => {
    expect(classifyStatus(429)).toBe('rate_limit');
    expect(classifyStatus(408)).toBe('timeout');
    expect(classifyStatus(504)).toBe('timeout');
    expect(classifyStatus(500)).toBe('network');
    expect(classifyStatus(503)).toBe('network');
    expect(classifyStatus(400)).toBe('unknown');
  });
});

describe('isRetryable', () => {
  it('retries only transient classes', () => {
    expect(isRetryable('network')).toBe(true);
    expect(isRetryable('timeout')).toBe(true);
    expect(isRetryable('rate_limit')).toBe(true);
  });

  it('never retries classes that would fail identically', () => {
    // Retrying these spends money and latency to reach the same outcome.
    expect(isRetryable('schema_violation')).toBe(false);
    expect(isRetryable('refusal')).toBe(false);
    expect(isRetryable('budget_exceeded')).toBe(false);
    expect(isRetryable('loop_limit')).toBe(false);
  });
});

describe('classifyResponse', () => {
  it('reads a filtered prompt as a refusal', () => {
    const body =
      '{"error":{"type":"invalid_request_error","message":"The model provider refused this prompt under its content policy.","code":"content_filtered"}}';
    expect(classifyResponse(400, body)).toBe('refusal');
  });

  it('falls back to the status for anything else', () => {
    expect(classifyResponse(400, '{"error":{"message":"bad schema"}}')).toBe('unknown');
    expect(classifyResponse(429, 'content policy')).toBe('rate_limit');
    expect(classifyResponse(500, 'content_filter')).toBe('network');
  });
});

describe('classifyError', () => {
  it('recognises platform network failures by message', () => {
    expect(classifyError(new Error('Network request failed'))).toBe('network');
    expect(classifyError(new Error('fetch failed'))).toBe('network');
    expect(classifyError(new Error('ECONNRESET'))).toBe('network');
  });

  it('recognises timeouts', () => {
    expect(classifyError(new Error('Request timed out'))).toBe('timeout');
    expect(classifyError(new Error('aborted due to idle stream'))).toBe('timeout');
  });

  it('preserves a taxonomy that is already known', () => {
    expect(classifyError(new AgentError('refusal', 'declined'))).toBe('refusal');
  });

  it('falls back to unknown rather than guessing', () => {
    // An unclassified error is a defect in the taxonomy, and the dashboard
    // flags it. Silently bucketing it as `network` would hide that.
    expect(classifyError(new Error('something odd happened'))).toBe('unknown');
    expect(classifyError('a bare string')).toBe('unknown');
    expect(classifyError(undefined)).toBe('unknown');
  });
});

describe('toAgentError', () => {
  it('passes an AgentError through unchanged', () => {
    const original = new AgentError('timeout', 'slow');
    expect(toAgentError(original)).toBe(original);
  });

  it('wraps anything else with a classification', () => {
    const wrapped = toAgentError(new Error('Network request failed'));
    expect(wrapped).toBeInstanceOf(AgentError);
    expect(wrapped.taxonomy).toBe('network');
    expect(wrapped.retryable).toBe(true);
  });
});

describe('CancelledError', () => {
  it('is never retryable, because the user asked to stop', () => {
    const err = new CancelledError();
    expect(err.retryable).toBe(false);
    expect(isCancellation(err)).toBe(true);
    expect(isCancellation(new AgentError('network', 'x'))).toBe(false);
  });
});

describe('taxonomy completeness', () => {
  it('labels and counters cover every class', () => {
    const counts = emptyErrorCounts();
    for (const errorClass of ERROR_CLASSES) {
      expect(ERROR_LABELS[errorClass]).toBeTruthy();
      expect(counts[errorClass]).toBe(0);
    }
    expect(Object.keys(counts).length).toBe(ERROR_CLASSES.length);
  });
});

describe('pricing', () => {
  it('prices input and output at the published per-MTok rates', () => {
    const cost = computeCostUsd('claude-opus-5', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
    expect(cost).toBeCloseTo(30, 5); // $5 in + $25 out
  });

  it('discounts cache reads and surcharges cache writes', () => {
    const read = computeCostUsd('claude-opus-5', {
      ...emptyUsage(),
      cacheReadInputTokens: 1_000_000,
    });
    const write = computeCostUsd('claude-opus-5', {
      ...emptyUsage(),
      cacheCreationInputTokens: 1_000_000,
    });
    expect(read).toBeCloseTo(0.5, 5); // 0.1x
    expect(write).toBeCloseTo(6.25, 5); // 1.25x
  });

  it('prices the fallback ladder monotonically cheaper', () => {
    const usage = { ...emptyUsage(), inputTokens: 1_000_000, outputTokens: 100_000 };
    const opus = computeCostUsd('claude-opus-5', usage);
    const sonnet = computeCostUsd('claude-sonnet-5', usage);
    const haiku = computeCostUsd('claude-haiku-4-5', usage);
    expect(opus).toBeGreaterThan(sonnet);
    expect(sonnet).toBeGreaterThan(haiku);
  });

  it('sums usage across spans', () => {
    const total = addUsage(
      { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1, cacheCreationInputTokens: 2 },
      { inputTokens: 20, outputTokens: 7, cacheReadInputTokens: 3, cacheCreationInputTokens: 0 },
    );
    expect(total).toEqual({
      inputTokens: 30,
      outputTokens: 12,
      cacheReadInputTokens: 4,
      cacheCreationInputTokens: 2,
    });
  });

  it('reports a cache hit rate, and 0 when nothing was cached', () => {
    expect(cacheHitRate({ ...emptyUsage(), inputTokens: 100, cacheReadInputTokens: 300 })).toBe(
      0.75,
    );
    // A sustained 0 across identical prefixes means something volatile leaked
    // into the cached prefix (FR-3.9).
    expect(cacheHitRate({ ...emptyUsage(), inputTokens: 100 })).toBe(0);
    expect(cacheHitRate(emptyUsage())).toBe(0);
  });

  it('formats sub-cent costs without rounding them to zero', () => {
    expect(formatUsd(0)).toBe('$0.0000');
    expect(formatUsd(0.00004)).toBe('<$0.0001');
    expect(formatUsd(0.0041)).toBe('$0.0041');
  });
});
