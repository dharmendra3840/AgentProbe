/**
 * App settings (PRD FR-1.8, FR-5.3, NFR-2).
 *
 * Persisted to SQLite rather than held in memory so the chaos profile you set
 * before backgrounding the app is still set when you come back — a chaos
 * toggle that silently resets makes every subsequent measurement a lie.
 */

import { create } from 'zustand';

import {
  ALL_INJECTOR_IDS,
  CHAOS_PROFILES,
  CUSTOM_PROFILE_ID,
  resolveProfile,
  setCustomProbabilities,
  type InjectorProbabilities,
} from '@/core/chaos/engine';
import { CURRENT_MODELS, registerUpstreamModel } from '@/core/pricing';
import { parseUpstream, type UpstreamModel } from '@/core/upstream';
import type { EffortLevel, ModelId } from '@/core/types';
import { getSetting, setSetting } from '@/runtime/db';

export const EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Offered in Settings. An older stored id falls back to the default. */
export const MODEL_IDS: ModelId[] = CURRENT_MODELS;
export const REPETITION_OPTIONS = [1, 3, 5];

export interface SettingsState {
  /** Where the app sends model traffic. Never contains a key. */
  baseUrl: string;
  /**
   * Shared secret the proxy checks (its PROXY_TOKEN). Not the API key: it only
   * lets this device use the proxy, and can be changed there at any time.
   */
  proxyToken: string;
  /** Use the bundled scripted model instead of a live one. */
  useMockModel: boolean;
  model: ModelId;
  effort: EffortLevel;
  /** Active chaos profile id, or null for none. */
  chaosProfileId: string | null;
  /** Fire probability per injector for the `custom` profile (FR-5.2). */
  customChaos: InjectorProbabilities;
  /** The suite the Evals tab runs: `golden` or the id of one the user made. */
  suiteId: string;
  /** Repetitions per eval case; >= 3 is what makes flake detection possible. */
  repetitions: number;
  hydrated: boolean;
  /** Set when a change could not be written, so it is not silently lost. */
  persistError: string | null;
  /**
   * The model the proxy really runs, when it swaps the app's choice
   * (PROXY_MODEL). Read from the proxy, never stored: it is the proxy's
   * setting, and a stale copy would mislabel every run after a restart.
   */
  upstream: UpstreamModel | null;

  hydrate: () => Promise<void>;
  /** Asks the proxy what it runs. Keeps the last answer if it cannot be reached. */
  refreshUpstream: () => Promise<UpstreamModel | null>;
  setUpstream: (upstream: UpstreamModel | null) => void;
  set: <K extends keyof PersistedSettings>(key: K, value: PersistedSettings[K]) => void;
  reset: () => void;
}

export type PersistedSettings = Pick<
  SettingsState,
  | 'baseUrl'
  | 'proxyToken'
  | 'useMockModel'
  | 'model'
  | 'effort'
  | 'chaosProfileId'
  | 'customChaos'
  | 'suiteId'
  | 'repetitions'
>;

export const DEFAULT_SETTINGS: PersistedSettings = {
  // localhost works for an emulator; a physical device needs the LAN address of
  // the machine running the proxy. Surfaced in the UI rather than buried here.
  baseUrl: 'http://localhost:8787',
  proxyToken: '',
  // Mock by default: the app must be fully demonstrable with no key and no
  // network, and a first launch should never silently spend money.
  useMockModel: true,
  model: 'claude-opus-5-5',
  effort: 'medium',
  chaosProfileId: null,
  customChaos: {},
  suiteId: 'golden',
  repetitions: 3,
};

const KEY_PREFIX = 'settings.';

/**
 * What a stored value must look like to be trusted. A setting written by an
 * older build — a model id since removed, a chaos profile since renamed — would
 * otherwise be loaded verbatim and fail later, somewhere far from the cause.
 */
const VALIDATORS: { [K in keyof PersistedSettings]: (value: unknown) => boolean } = {
  baseUrl: (value) => typeof value === 'string' && /^https?:\/\/\S+$/i.test(value),
  proxyToken: (value) => typeof value === 'string' && value.length <= 256,
  useMockModel: (value) => typeof value === 'boolean',
  model: (value) => MODEL_IDS.includes(value as ModelId),
  effort: (value) => EFFORT_LEVELS.includes(value as EffortLevel),
  chaosProfileId: (value) =>
    value === null ||
    value === CUSTOM_PROFILE_ID ||
    CHAOS_PROFILES.some((profile) => profile.id === value),
  customChaos: (value) =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([id, p]) =>
        (ALL_INJECTOR_IDS as string[]).includes(id) && typeof p === 'number' && p >= 0 && p <= 1,
    ),
  suiteId: (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(value),
  repetitions: (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10,
};

function parse<K extends keyof PersistedSettings>(
  key: K,
  raw: string | null,
): PersistedSettings[K] {
  if (raw === null) return DEFAULT_SETTINGS[key];
  try {
    const value: unknown = JSON.parse(raw);
    return VALIDATORS[key](value) ? (value as PersistedSettings[K]) : DEFAULT_SETTINGS[key];
  } catch {
    return DEFAULT_SETTINGS[key];
  }
}

/** Trims and drops a trailing slash so `${baseUrl}/v1/...` never doubles it. */
/**
 * The profile that is actually injecting faults, or null. Subscribes to both
 * the id and the custom mix, so editing the mix updates every badge.
 */
export function useChaosProfile() {
  const id = useSettings((state) => state.chaosProfileId);
  const custom = useSettings((state) => state.customChaos);
  return resolveProfile(id, custom);
}

/**
 * Settings for a run that is about to start. A live run first asks the proxy
 * what it really runs, so the run's label, price, budget and fallback ladder
 * describe that model and not the one picked in Settings.
 */
export async function settingsForRun(): Promise<SettingsState> {
  const state = useSettings.getState();
  if (!state.useMockModel) await state.refreshUpstream();
  return useSettings.getState();
}

export function normalizeBaseUrl(input: string): string {
  return input.trim().replace(/\/+$/, '');
}

export function isValidBaseUrl(input: string): boolean {
  return VALIDATORS.baseUrl(normalizeBaseUrl(input));
}

const UPSTREAM_TIMEOUT_MS = 3_000;

export const useSettings = create<SettingsState>((set, get) => ({
  ...DEFAULT_SETTINGS,
  hydrated: false,
  persistError: null,
  upstream: null,

  setUpstream: (upstream) => {
    // Rates first: a run that starts on the next line must price correctly.
    registerUpstreamModel(upstream);
    set({ upstream });
  },

  refreshUpstream: async () => {
    const { useMockModel, baseUrl, proxyToken } = get();
    if (useMockModel) {
      get().setUpstream(null);
      return null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const token = proxyToken.trim();
      const response = await fetch(`${baseUrl}/health`, {
        signal: controller.signal,
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) return get().upstream;
      const upstream = parseUpstream(await response.json());
      get().setUpstream(upstream);
      return upstream;
    } catch {
      // Unreachable: the run will say so itself. Keep what was last known.
      return get().upstream;
    } finally {
      clearTimeout(timer);
    }
  },

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const keys = Object.keys(DEFAULT_SETTINGS) as (keyof PersistedSettings)[];
      const entries = await Promise.all(
        keys.map(async (key) => [key, parse(key, await getSetting(KEY_PREFIX + key))] as const),
      );
      set({ ...Object.fromEntries(entries), hydrated: true } as Partial<SettingsState>);
      setCustomProbabilities(get().customChaos);
      // The label on the Agent screen must name what live runs really use
      // from the start, not only after the first run asks the proxy.
      if (!get().useMockModel) void get().refreshUpstream();
    } catch {
      // Settings are a convenience, not a prerequisite. Failing to read them
      // must not stop the app from starting.
      set({ hydrated: true });
    }
  },

  set: (key, value) => {
    set({ [key]: value, persistError: null } as unknown as Partial<SettingsState>);
    // The engine resolves `custom` from its own copy; keep it in step.
    if (key === 'customChaos') setCustomProbabilities(value as InjectorProbabilities);
    // Where model traffic goes decides what really runs it; ask again.
    if (key === 'useMockModel' || key === 'baseUrl' || key === 'proxyToken') {
      void get().refreshUpstream();
    }
    setSetting(KEY_PREFIX + key, JSON.stringify(value)).catch((err: unknown) => {
      // The in-memory value stands for this session; say that it will not
      // survive a restart rather than let it revert without explanation.
      set({
        persistError: `Could not save this setting (${
          err instanceof Error ? err.message : String(err)
        }). It applies until the app restarts.`,
      });
    });
  },

  reset: () => {
    set({ ...DEFAULT_SETTINGS, persistError: null });
    get().setUpstream(null);
    setCustomProbabilities(DEFAULT_SETTINGS.customChaos);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      setSetting(KEY_PREFIX + key, JSON.stringify(value)).catch(() => {});
    }
  },
}));
