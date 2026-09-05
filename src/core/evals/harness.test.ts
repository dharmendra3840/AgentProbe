import { describe, expect, it, vi } from 'vitest';

import {
  FixtureWeatherProvider,
  InMemoryNoteStore,
  SEED_NOTES,
} from '../../../server/mock/fixtures';
import { createMockStreamer } from '../../../server/mock/streamer';
import { DEFAULT_AGENT } from '../agent/config';
import { HttpModelTransport } from '../agent/transport';
import { IdempotencyStore } from '../reliability/idempotency';
import type { EvalCase } from '../types';
import { createCaseRunner, createSingleRunner, type HarnessDeps } from './harness';

const transport = () => new HttpModelTransport('http://mock.local', createMockStreamer());

function deps(patch: Partial<HarnessDeps> = {}): HarnessDeps {
  return {
    config: DEFAULT_AGENT,
    transport: transport(),
    createToolContext: () => ({
      notes: new InMemoryNoteStore(SEED_NOTES),
      weather: new FixtureWeatherProvider(),
      idempotency: new IdempotencyStore(),
    }),
    sleep: async () => {},
    ...patch,
  };
}

const evalCase = (patch: Partial<EvalCase> = {}): EvalCase => ({
  id: 'C1',
  input: "What's the weather in Delhi?",
  tags: [],
  assertions: [],
  ...patch,
});

describe('createCaseRunner', () => {
  it('runs a case and returns a finished Run', async () => {
    const run = await createCaseRunner(deps())(evalCase(), 1);
    expect(run.status).toBe('ok');
    expect(run.input).toBe("What's the weather in Delhi?");
  });

  it('builds a fresh tool context per repetition', async () => {
    const createToolContext = vi.fn(() => ({
      notes: new InMemoryNoteStore(SEED_NOTES),
      weather: new FixtureWeatherProvider(),
      idempotency: new IdempotencyStore(),
    }));

    const runner = createCaseRunner(deps({ createToolContext }));
    await runner(evalCase(), 1);
    await runner(evalCase(), 2);

    // Sharing state across repetitions makes run 2 see run 1's writes, and the
    // suite then reports flakiness the harness itself invented.
    expect(createToolContext).toHaveBeenCalledTimes(2);
  });

  it('isolates writes between repetitions', async () => {
    const stores: InMemoryNoteStore[] = [];
    const runner = createCaseRunner(
      deps({
        createToolContext: () => {
          const notes = new InMemoryNoteStore(SEED_NOTES);
          stores.push(notes);
          return {
            notes,
            weather: new FixtureWeatherProvider(),
            idempotency: new IdempotencyStore(),
          };
        },
      }),
    );

    const saveCase = evalCase({
      input: 'Save a note titled Groceries with the body: milk and eggs.',
    });
    await runner(saveCase, 1);
    await runner(saveCase, 2);

    expect(stores).toHaveLength(2);
    expect(stores[0].size).toBe(stores[1].size);
  });

  it('lets a case-level chaos profile override the suite default', async () => {
    const runner = createCaseRunner(deps({ defaultChaosProfileId: null }));
    const run = await runner(evalCase({ chaosProfileId: 'offline' }), 1);

    // The offline cases must be offline even when the rest of the suite runs
    // clean, or they silently stop testing anything.
    expect(run.chaosProfileId).toBe('offline');
    expect(run.status).toBe('failed');
  });

  it('applies the suite default when a case declares nothing', async () => {
    const runner = createCaseRunner(deps({ defaultChaosProfileId: 'offline' }));
    const run = await runner(evalCase(), 1);
    expect(run.chaosProfileId).toBe('offline');
  });

  it('runs clean when neither declares a profile', async () => {
    const run = await createCaseRunner(deps())(evalCase(), 1);
    expect(run.chaosProfileId).toBeNull();
    expect(run.status).toBe('ok');
  });
});

describe('createSingleRunner', () => {
  it('runs ad-hoc input from the UI', async () => {
    const run = await createSingleRunner(deps())('What is 12 * 37?');
    expect(run.status).toBe('ok');
    expect(run.output).toContain('444');
  });

  it('accepts a per-run chaos profile', async () => {
    const run = await createSingleRunner(deps())("What's the weather in Delhi?", 'offline');
    expect(run.chaosProfileId).toBe('offline');
    expect(run.status).toBe('failed');
  });

  it('forwards live updates for the timeline', async () => {
    const onUpdate = vi.fn();
    await createSingleRunner(deps({ onUpdate }))('What is 2 + 2?');
    expect(onUpdate).toHaveBeenCalled();
  });
});
