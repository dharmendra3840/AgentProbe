/**
 * App settings (PRD FR-1.8, FR-5.3, NFR-2).
 *
 * Persisted to SQLite rather than held in memory so the chaos profile you set
 * before backgrounding the app is still set when you come back — a chaos
 * toggle that silently resets makes every subsequent measurement a lie.
 */

import { create } from 'zustand';

import type { EffortLevel, ModelId } from '@/core/types';
import { getSetting, setSetting } from '@/runtime/db';

export interface SettingsState {
  /** Where the app sends model traffic. Never contains a key. */
  baseUrl: string;
  /** Use the bundled scripted model instead of a live one. */
  useMockModel: boolean;
  model: ModelId;
  effort: EffortLevel;
  /** Active chaos profile id, or null for none. */
  chaosProfileId: string | null;
  /** Repetitions per eval case; >= 3 is what makes flake detection possible. */
  repetitions: number;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  set: <K extends keyof PersistedSettings>(key: K, value: PersistedSettings[K]) => void;
}

type PersistedSettings = Pick<
  SettingsState,
  'baseUrl' | 'useMockModel' | 'model' | 'effort' | 'chaosProfileId' | 'repetitions'
>;

const DEFAULTS: PersistedSettings = {
  // localhost works for an emulator; a physical device needs the LAN address of
  // the machine running the proxy. Surfaced in the UI rather than buried here.
  baseUrl: 'http://localhost:8787',
  // Mock by default: the app must be fully demonstrable with no key and no
  // network, and a first launch should never silently spend money.
  useMockModel: true,
  model: 'claude-opus-5',
  effort: 'medium',
  chaosProfileId: null,
  repetitions: 3,
};

const KEY_PREFIX = 'settings.';

function parse<K extends keyof PersistedSettings>(
  key: K,
  raw: string | null,
): PersistedSettings[K] {
  if (raw === null) return DEFAULTS[key];
  try {
    return JSON.parse(raw) as PersistedSettings[K];
  } catch {
    return DEFAULTS[key];
  }
}

export const useSettings = create<SettingsState>((set, get) => ({
  ...DEFAULTS,
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const keys = Object.keys(DEFAULTS) as (keyof PersistedSettings)[];
      const entries = await Promise.all(
        keys.map(async (key) => [key, parse(key, await getSetting(KEY_PREFIX + key))] as const),
      );
      set({ ...Object.fromEntries(entries), hydrated: true } as Partial<SettingsState>);
    } catch {
      // Settings are a convenience, not a prerequisite. Failing to read them
      // must not stop the app from starting.
      set({ hydrated: true });
    }
  },

  set: (key, value) => {
    set({ [key]: value } as unknown as Partial<SettingsState>);
    void setSetting(KEY_PREFIX + key, JSON.stringify(value));
  },
}));
