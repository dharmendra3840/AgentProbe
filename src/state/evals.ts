/**
 * Eval suite orchestration for the UI (PRD FR-4.4 - FR-4.8).
 *
 * Progress is reported per repetition rather than per case, because a 20-case
 * suite at 3 reps is 60 model calls and a progress bar that only moves 20 times
 * looks stuck. On a phone, "looks stuck" and "is stuck" are indistinguishable.
 */

import { create } from 'zustand';

import { findProfile } from '@/core/chaos/engine';
import { createCaseRunner } from '@/core/evals/harness';
import { toMarkdown } from '@/core/evals/report';
import { runSuite as executeSuite, type SuiteProgress } from '@/core/evals/runner';
import type { SuiteResult } from '@/core/types';
import { createJudge } from '@/core/evals/judge';
import { createAgentConfig, createEvalToolContext, createTransport } from '@/runtime/agent';
import { createJudgeClient } from '@/runtime/judge';
import {
  getBaseline,
  listSuiteResults,
  saveBaseline,
  clearBaseline,
  saveSuiteResult,
} from '@/runtime/db';

import { settingsForRun } from './settings';
import { useSuites } from './suites';

/**
 * How a suite run ended, so the screen can acknowledge it. `stopped` means the
 * user stopped it before a single case finished: nothing changes on screen, so
 * without an explicit signal Stop looks like it did nothing.
 */
export type SuiteOutcome = 'completed' | 'partial' | 'stopped' | 'failed' | 'busy';

export interface EvalsState {
  isRunning: boolean;
  progress: SuiteProgress | null;
  result: SuiteResult | null;
  /**
   * True when `result` comes from a suite the user stopped part-way. A partial
   * result is shown, but it is never stored and cannot become a baseline — a
   * baseline covering 7 of 20 cases would mark the other 13 as NEW forever.
   */
  resultIsPartial: boolean;
  baseline: SuiteResult | null;
  history: SuiteResult[];
  lastError: string | null;

  /** Runs the suite selected in Settings (`suiteId`). */
  runSuite: () => Promise<SuiteOutcome>;
  cancel: () => void;
  /** Loads the baseline of the given suite (the one on screen). */
  loadBaseline: (suiteId: string) => Promise<void>;
  loadHistory: () => Promise<void>;
  promoteToBaseline: () => Promise<boolean>;
  dropBaseline: (suiteId: string) => Promise<void>;
  markdown: () => string;
}

let abortController: AbortController | null = null;
/** Closes the gap before `isRunning` is set, where a double tap gets through. */
let starting = false;

export const useEvals = create<EvalsState>((set, get) => ({
  isRunning: false,
  progress: null,
  result: null,
  resultIsPartial: false,
  baseline: null,
  history: [],
  lastError: null,

  runSuite: async () => {
    if (starting || get().isRunning) return 'busy';
    starting = true;

    const controller = new AbortController();
    abortController = controller;
    set({ isRunning: true, progress: null, lastError: null });

    try {
      const settings = await settingsForRun();
      // Never run before the custom suites are loaded: the selection would
      // fall back to golden and run the wrong suite.
      if (!useSuites.getState().loaded) await useSuites.getState().load();
      const suite = { ...useSuites.getState().selected(), repetitions: settings.repetitions };
      const baseline = await getBaseline(suite.id);
      set({ baseline });

      const runCase = createCaseRunner({
        config: createAgentConfig(settings),
        transport: createTransport(settings),
        // Fixture tools, rebuilt per repetition. See createEvalToolContext for
        // why the suite must not run against the app's real notes and weather.
        createToolContext: createEvalToolContext,
        defaultChaosProfileId: settings.chaosProfileId,
        signal: controller.signal,
      });

      const result = await executeSuite({
        suite,
        runCase,
        // Scripted with the scripted model, the proxy's /v1/judge when live.
        judge: createJudge(createJudgeClient(settings)),
        baseline,
        chaosProfileId: settings.chaosProfileId,
        chaosProfile: findProfile(settings.chaosProfileId),
        signal: controller.signal,
        onProgress: (progress) => set({ progress }),
      });

      const stoppedEarly = controller.signal.aborted;

      if (stoppedEarly && result.cases.length === 0) {
        // Stopped before a single case finished: there is nothing to show.
        set({ isRunning: false, progress: null });
        return 'stopped';
      }

      set({ result, resultIsPartial: stoppedEarly, isRunning: false, progress: null });

      if (stoppedEarly) return 'partial';

      await saveSuiteResult(result);
      await get().loadHistory();
      return 'completed';
    } catch (err) {
      set({
        isRunning: false,
        progress: null,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return 'failed';
    } finally {
      if (abortController === controller) abortController = null;
      starting = false;
    }
  },

  cancel: () => abortController?.abort(),

  // The suite id comes from the caller rather than the selection: right after
  // a cold start the custom suites are not loaded yet and the selection falls
  // back to golden, which showed (and dropped) the wrong suite's baseline.
  loadBaseline: async (suiteId) => set({ baseline: await getBaseline(suiteId) }),

  loadHistory: async () => set({ history: await listSuiteResults(30) }),

  promoteToBaseline: async () => {
    const { result, resultIsPartial } = get();
    if (!result || resultIsPartial) return false;
    try {
      await saveBaseline(result);
      await get().loadBaseline(result.suiteId);
      return true;
    } catch (err) {
      set({ lastError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  dropBaseline: async (suiteId) => {
    await clearBaseline(suiteId);
    set({ baseline: null });
  },

  markdown: () => {
    const result = get().result;
    return result ? toMarkdown(result) : '';
  },
}));
