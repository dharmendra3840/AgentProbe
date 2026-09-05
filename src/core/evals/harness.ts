/**
 * Binds the eval runner to the agent loop (PRD FR-4.8).
 *
 * The one non-obvious rule here: **every repetition gets a fresh tool context.**
 * Sharing a note store across repetitions makes run 2 see run 1's writes, so
 * `searchNotes` returns different results each time and the suite reports
 * flakiness that the harness invented. State bleed between repetitions is the
 * classic way a flake detector ends up measuring itself.
 */

import { runAgent, type RunAgentParams } from '../agent/loop';
import type { ToolContext } from '../agent/tools';
import type { ModelTransport } from '../agent/transport';
import { ChaosEngine, findProfile } from '../chaos/engine';
import type { AgentConfig, EvalCase, Run } from '../types';

export interface HarnessDeps {
  config: AgentConfig;
  transport: ModelTransport;
  /** Called once per repetition — must return isolated state. */
  createToolContext: () => ToolContext;
  /** Applied to cases that do not declare their own profile. */
  defaultChaosProfileId?: string | null;
  sleep?: RunAgentParams['sleep'];
  now?: RunAgentParams['now'];
  random?: RunAgentParams['random'];
  signal?: AbortSignal;
  onUpdate?: RunAgentParams['onUpdate'];
}

export type CaseRunner = (evalCase: EvalCase, repetition: number) => Promise<Run>;

export function createCaseRunner(deps: HarnessDeps): CaseRunner {
  return async (evalCase) => {
    // A case-level profile wins over the suite default: the `offline` cases
    // must be offline even when the rest of the suite is running clean.
    const profileId = evalCase.chaosProfileId ?? deps.defaultChaosProfileId ?? null;
    const chaos = new ChaosEngine(findProfile(profileId), deps.random);

    return runAgent({
      config: deps.config,
      input: evalCase.input,
      transport: deps.transport,
      toolContext: deps.createToolContext(),
      chaos,
      sleep: deps.sleep,
      now: deps.now,
      random: deps.random,
      signal: deps.signal,
      onUpdate: deps.onUpdate,
    });
  };
}

/** Convenience for one-off runs from the UI. */
export function createSingleRunner(
  deps: HarnessDeps,
): (input: string, chaosProfileId?: string | null) => Promise<Run> {
  return (input, chaosProfileId) => {
    const profileId = chaosProfileId ?? deps.defaultChaosProfileId ?? null;
    const chaos = new ChaosEngine(findProfile(profileId), deps.random);

    return runAgent({
      config: deps.config,
      input,
      transport: deps.transport,
      toolContext: deps.createToolContext(),
      chaos,
      sleep: deps.sleep,
      now: deps.now,
      random: deps.random,
      signal: deps.signal,
      onUpdate: deps.onUpdate,
    });
  };
}

export type { ModelTransport, AgentConfig };
