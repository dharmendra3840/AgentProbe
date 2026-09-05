/**
 * Eval suite orchestration for the UI (PRD FR-4.4 - FR-4.7).
 *
 * Progress is reported per repetition rather than per case, because a 20-case
 * suite at 3 reps is 60 model calls and a progress bar that only moves 20 times
 * looks stuck. On a phone, "looks stuck" and "is stuck" are indistinguishable.
 */

import { create } from 'zustand';

import { createCaseRunner } from '@/core/evals/harness';
import { toMarkdown } from '@/core/evals/report';
import { runSuite, type SuiteProgress } from '@/core/evals/runner';
import { GOLDEN_SUITE } from '@/core/evals/suites/golden';
import type { SuiteResult } from '@/core/types';
import { createAgentConfig, createToolContext, createTransport } from '@/runtime/agent';
import {
  getBaseline,
  listSuiteResults,
  saveBaseline,
  clearBaseline,
  saveSuiteResult,
} from '@/runtime/db';

import { useSettings } from './settings';

export interface EvalsState {
  isRunning: boolean;
  progress: SuiteProgress | null;
  result: SuiteResult | null;
  baseline: SuiteResult | null;
  history: SuiteResult[];
  lastError: string | null;

  runGolden: () => Promise<void>;
  cancel: () => void;
  loadBaseline: () => Promise<void>;
  loadHistory: () => Promise<void>;
  promoteToBaseline: () => Promise<void>;
  dropBaseline: () => Promise<void>;
  markdown: () => string;
}

let abortController: AbortController | null = null;

export const useEvals = create<EvalsState>((set, get) => ({
  isRunning: false,
  progress: null,
  result: null,
  baseline: null,
  history: [],
  lastError: null,

  runGolden: async () => {
    if (get().isRunning) return;

    const settings = useSettings.getState();
    const suite = { ...GOLDEN_SUITE, repetitions: settings.repetitions };
    const baseline = await getBaseline(suite.id);

    abortController = new AbortController();
    set({ isRunning: true, progress: null, lastError: null, baseline });

    try {
      const runCase = createCaseRunner({
        config: createAgentConfig(settings),
        transport: createTransport(settings),
        createToolContext,
        defaultChaosProfileId: settings.chaosProfileId,
        signal: abortController.signal,
      });

      const result = await runSuite({
        suite,
        runCase,
        baseline,
        chaosProfileId: settings.chaosProfileId,
        signal: abortController.signal,
        onProgress: (progress) => set({ progress }),
      });

      await saveSuiteResult(result);
      set({ result, isRunning: false, progress: null });
      await get().loadHistory();
    } catch (err) {
      set({
        isRunning: false,
        progress: null,
        lastError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      abortController = null;
    }
  },

  cancel: () => abortController?.abort(),

  loadBaseline: async () => set({ baseline: await getBaseline(GOLDEN_SUITE.id) }),

  loadHistory: async () => set({ history: await listSuiteResults(30) }),

  promoteToBaseline: async () => {
    const result = get().result;
    if (!result) return;
    await saveBaseline(result);
    await get().loadBaseline();
  },

  dropBaseline: async () => {
    await clearBaseline(GOLDEN_SUITE.id);
    set({ baseline: null });
  },

  markdown: () => {
    const result = get().result;
    return result ? toMarkdown(result) : '';
  },
}));
