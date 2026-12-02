/**
 * Eval suites (PRD FR-4.1): the built-in golden suite plus any the user made.
 *
 * The golden suite is read-only — it is the baseline the CI gate checks, and an
 * edit on a phone must not silently change what "golden" means. To change it,
 * duplicate it; the copy is an ordinary suite with its own baseline.
 */

import { create } from 'zustand';

import { newSuiteId, parseSuite, parseSuiteJson } from '@/core/evals/suite-io';
import { GOLDEN_SUITE } from '@/core/evals/suites/golden';
import type { EvalCase, EvalSuite } from '@/core/types';
import {
  deleteSuiteDefinition,
  listSuiteDefinitions,
  saveSuiteDefinition,
} from '@/runtime/db';

import { useSettings } from './settings';

export const BUILT_IN_SUITE_ID = GOLDEN_SUITE.id;

/**
 * Route segment for "add a case". It starts with "_", which no case id can
 * (ids start with a letter or digit), so a real case is never mistaken for
 * it: a case named `new` used to open a blank form instead of itself.
 */
export const NEW_CASE_ROUTE = '_new';

export function isBuiltIn(suiteId: string): boolean {
  return suiteId === BUILT_IN_SUITE_ID;
}

/*
 * Pure lookups over subscribed state, for use in render.
 *
 * Screens must compute suites from values they subscribe to — `custom` and
 * `suiteId` — not by calling the store's own `byId()` / `all()`. Those are
 * stable functions that read the store internally, so the React Compiler sees
 * no changing input and caches their first result: the list stops updating
 * after a save, and a screen opened before the store loaded says "not found"
 * forever. The store methods stay for event handlers, which run once.
 */
export function allSuites(custom: EvalSuite[]): EvalSuite[] {
  return [GOLDEN_SUITE, ...custom];
}

export function findSuite(custom: EvalSuite[], id: string): EvalSuite | undefined {
  return isBuiltIn(id) ? GOLDEN_SUITE : custom.find((suite) => suite.id === id);
}

export function selectedSuite(custom: EvalSuite[], suiteId: string): EvalSuite {
  return findSuite(custom, suiteId) ?? GOLDEN_SUITE;
}

interface SuitesState {
  custom: EvalSuite[];
  loaded: boolean;
  load: () => Promise<void>;
  /** Built-in first, then the user's, newest edited first. */
  all: () => EvalSuite[];
  byId: (id: string) => EvalSuite | undefined;
  /** The suite the Evals tab will run; falls back to golden if it was deleted. */
  selected: () => EvalSuite;
  select: (id: string) => void;
  create: (name: string) => Promise<EvalSuite>;
  duplicate: (id: string) => Promise<EvalSuite>;
  importJson: (text: string) => Promise<EvalSuite>;
  save: (suite: EvalSuite) => Promise<void>;
  saveCase: (suiteId: string, evalCase: EvalCase, previousId?: string) => Promise<void>;
  removeCase: (suiteId: string, caseId: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const STARTER_CASE: EvalCase = {
  id: 'C-01',
  input: "What's the weather in Delhi?",
  tags: ['happy-path'],
  assertions: [
    { type: 'statusIs', value: 'ok' },
    { type: 'toolCalled', name: 'getWeather' },
  ],
};

export const useSuites = create<SuitesState>((set, get) => {
  const takenIds = () => [BUILT_IN_SUITE_ID, ...get().custom.map((suite) => suite.id)];

  const persist = async (suite: EvalSuite) => {
    // Every write goes through the same validation as an import: nothing that
    // reaches the runner skipped it.
    const valid = parseSuite(suite);
    await saveSuiteDefinition(valid);
    const others = get().custom.filter((existing) => existing.id !== valid.id);
    set({ custom: [valid, ...others] });
    return valid;
  };

  return {
    custom: [],
    loaded: false,

    load: async () => {
      set({ custom: await listSuiteDefinitions(), loaded: true });
    },

    all: () => [GOLDEN_SUITE, ...get().custom],

    byId: (id) => (isBuiltIn(id) ? GOLDEN_SUITE : get().custom.find((suite) => suite.id === id)),

    selected: () => get().byId(useSettings.getState().suiteId) ?? GOLDEN_SUITE,

    select: (id) => useSettings.getState().set('suiteId', id),

    create: async (name) =>
      persist({
        id: newSuiteId(name, takenIds()),
        name: name.trim() || 'Untitled suite',
        repetitions: 3,
        cases: [STARTER_CASE],
      }),

    duplicate: async (id) => {
      const source = get().byId(id);
      if (!source) throw new Error('That suite no longer exists.');
      const name = `${source.name} (copy)`.slice(0, 60);
      return persist({
        // A deep copy: the copy's cases must not share objects with the original.
        ...(JSON.parse(JSON.stringify(source)) as EvalSuite),
        id: newSuiteId(isBuiltIn(id) ? 'golden copy' : name, takenIds()),
        name,
      });
    },

    importJson: async (text) => {
      const suite = parseSuiteJson(text);
      // An import never overwrites: a suite with a taken id is added as a copy.
      const id = takenIds().includes(suite.id) ? newSuiteId(suite.name, takenIds()) : suite.id;
      return persist({ ...suite, id });
    },

    save: async (suite) => {
      if (isBuiltIn(suite.id)) throw new Error('The golden suite is built in. Duplicate it to edit.');
      await persist(suite);
    },

    saveCase: async (suiteId, evalCase, previousId) => {
      const suite = get().byId(suiteId);
      if (!suite || isBuiltIn(suiteId)) throw new Error('This suite cannot be edited.');
      const key = previousId ?? evalCase.id;
      const exists = suite.cases.some((existing) => existing.id === key);
      const cases = exists
        ? suite.cases.map((existing) => (existing.id === key ? evalCase : existing))
        : [...suite.cases, evalCase];
      await persist({ ...suite, cases });
    },

    removeCase: async (suiteId, caseId) => {
      const suite = get().byId(suiteId);
      if (!suite || isBuiltIn(suiteId)) throw new Error('This suite cannot be edited.');
      if (suite.cases.length <= 1) throw new Error('A suite needs at least one case.');
      await persist({ ...suite, cases: suite.cases.filter((existing) => existing.id !== caseId) });
    },

    remove: async (id) => {
      if (isBuiltIn(id)) throw new Error('The golden suite cannot be deleted.');
      await deleteSuiteDefinition(id);
      set({ custom: get().custom.filter((suite) => suite.id !== id) });
      if (useSettings.getState().suiteId === id) get().select(BUILT_IN_SUITE_ID);
    },
  };
});
