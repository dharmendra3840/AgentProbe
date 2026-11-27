import { describe, expect, it } from 'vitest';

import { Tracer } from './tracer';
import { MAX_TRACE_IMPORT_CHARS, parseRunExport, serializeRun, TraceImportError } from './trace-io';

function sampleRun() {
  const tracer = new Tracer({
    runId: 'run_1',
    agentId: 'default',
    agentVersion: 1,
    input: "What's the weather in Delhi?",
    chaosProfileId: 'brownout',
  });
  tracer.incrementIterations();
  const llm = tracer.startSpan({ type: 'llm_call', name: 'messages.create #1', model: 'claude-opus-5' });
  llm.markChaos('http-500');
  llm.end({ error: new Error('Network request failed') });
  tracer.startSpan({ type: 'tool_call', name: 'getWeather', request: { location: 'Delhi' } }).end({
    status: 'ok',
    response: { temperature: 36 },
  });
  return tracer.finish('ok', { stopReason: 'end_turn', output: 'Delhi: 36C.' });
}

describe('trace export / import', () => {
  it('round-trips a run without losing anything', () => {
    const run = sampleRun();
    expect(parseRunExport(serializeRun(run))).toEqual(run);
  });

  it('accepts surrounding whitespace from a paste', () => {
    const run = sampleRun();
    expect(parseRunExport(`\n\n  ${serializeRun(run)}  \n`).id).toBe('run_1');
  });

  it('fills in fields an older export did not have', () => {
    const minimal = {
      id: 'run_old',
      input: 'hi',
      status: 'ok',
      startedAt: 1_000,
      spans: [
        {
          id: 'spn_1',
          type: 'tool_call',
          name: 'calculate',
          startedAt: 1_000,
          endedAt: 1_005,
          status: 'ok',
        },
      ],
    };

    const run = parseRunExport(JSON.stringify(minimal));
    // Every screen dereferences these without checking, so they must exist.
    expect(run.output).toBe('');
    expect(run.totalCostUsd).toBe(0);
    expect(run.chaosProfileId).toBeNull();
    expect(run.spans[0].attempt).toBe(1);
    expect(run.spans[0].parentId).toBeNull();
  });

  it.each([
    ['empty clipboard', '   ', /empty/i],
    ['plain text', 'hello there', /does not contain JSON/i],
    ['unrelated JSON', '{"name":"package","version":"1.0.0"}', /not a trace export/i],
    ['a JSON array', '[1,2,3]', /not a trace export/i],
    ['spans that are not a list', '{"id":"r","input":"x","status":"ok","startedAt":1,"spans":{}}', /spans/],
    [
      'a span with an unknown type',
      '{"id":"r","input":"x","status":"ok","startedAt":1,"spans":[{"id":"s","type":"mystery","name":"n","startedAt":1,"endedAt":2,"status":"ok"}]}',
      /spans\.0\.type/,
    ],
    [
      'a status the app has no colour for',
      '{"id":"r","input":"x","status":"exploded","startedAt":1,"spans":[]}',
      /status/,
    ],
  ])('rejects %s with a message that says why', (_label, text, pattern) => {
    expect(() => parseRunExport(text)).toThrow(TraceImportError);
    expect(() => parseRunExport(text)).toThrow(pattern);
  });

  it('refuses a payload far too large to be one trace', () => {
    expect(() => parseRunExport('x'.repeat(MAX_TRACE_IMPORT_CHARS + 1))).toThrow(/too large/i);
  });
});
