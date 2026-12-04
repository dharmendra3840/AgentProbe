/**
 * In-app update state: is there a newer release, and how far along is
 * getting it. Preferences (auto-check, skipped version, last check) persist;
 * progress does not.
 */

import type { File } from 'expo-file-system';
import { create } from 'zustand';

import { shouldCheckOnLaunch, updateVerdict, type ReleaseInfo } from '@/core/updates';
import { getSetting, setSetting } from '@/runtime/db';
import {
  UpdateError,
  cleanDownloads,
  downloadVerifiedApk,
  fetchLatestRelease,
  installedVersion,
  openInstaller,
  updatesSupported,
} from '@/runtime/updater';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  /** Checked: nothing newer. */
  | 'current'
  | 'available'
  | 'downloading'
  | 'verifying'
  /** Downloaded and verified; waiting on Android's installer. */
  | 'ready'
  | 'error';

export interface UpdatesState {
  status: UpdateStatus;
  release: ReleaseInfo | null;
  /** 0..1 for the current download or verification, null when unknown. */
  progress: number | null;
  error: string | null;
  /** Hidden from the Agent screen until the next version or a manual check. */
  dismissed: boolean;

  autoCheck: boolean;
  skippedVersion: string | null;
  lastCheckedAt: number | null;
  loaded: boolean;

  load: () => Promise<void>;
  /** `manual` ignores the daily limit and a skipped version. */
  check: (manual?: boolean) => Promise<void>;
  download: () => Promise<void>;
  cancel: () => void;
  install: () => Promise<void>;
  skip: () => void;
  dismiss: () => void;
  setAutoCheck: (value: boolean) => void;
}

const KEYS = {
  autoCheck: 'updates.autoCheck',
  skippedVersion: 'updates.skippedVersion',
  lastCheckedAt: 'updates.lastCheckedAt',
  /** A newer version the last check found, so a restart offers it again. */
  pendingVersion: 'updates.pendingVersion',
} as const;

function persist(key: string, value: unknown): void {
  setSetting(key, JSON.stringify(value)).catch(() => {});
}

async function read<T>(key: string, valid: (value: unknown) => value is T, fallback: T): Promise<T> {
  try {
    const raw = await getSetting(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isVersionOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value));
const isTimeOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value));

let controller: AbortController | null = null;
let verifiedApk: File | null = null;

export const useUpdates = create<UpdatesState>((set, get) => ({
  status: 'idle',
  release: null,
  progress: null,
  error: null,
  dismissed: false,
  autoCheck: true,
  skippedVersion: null,
  lastCheckedAt: null,
  loaded: false,

  load: async () => {
    if (get().loaded) return;
    const [autoCheck, skippedVersion, lastCheckedAt, pendingVersion] = await Promise.all([
      read(KEYS.autoCheck, isBoolean, true),
      read(KEYS.skippedVersion, isVersionOrNull, null),
      read(KEYS.lastCheckedAt, isTimeOrNull, null),
      read(KEYS.pendingVersion, isVersionOrNull, null),
    ]);
    set({ autoCheck, skippedVersion, lastCheckedAt, loaded: true });
    // An APK from an earlier session was verified then, not now; start clean.
    cleanDownloads();
    const launchCheck = shouldCheckOnLaunch({
      lastCheckedAt,
      now: Date.now(),
      pendingVersion,
      skippedVersion,
      installed: installedVersion(),
    });
    if (updatesSupported && autoCheck && launchCheck) {
      await get().check(false);
    }
  },

  check: async (manual = false) => {
    if (!updatesSupported) return;
    const busy = get().status;
    if (busy === 'checking' || busy === 'downloading' || busy === 'verifying') return;

    set({ status: 'checking', error: null });
    try {
      const release = await fetchLatestRelease();
      const now = Date.now();
      persist(KEYS.lastCheckedAt, now);
      if (!release) {
        persist(KEYS.pendingVersion, null);
        set({ status: 'current', release: null, lastCheckedAt: now });
        return;
      }
      const verdict = updateVerdict(release, installedVersion(), manual ? null : get().skippedVersion);
      persist(KEYS.pendingVersion, verdict === 'current' ? null : release.version);
      set({
        status: verdict === 'available' ? 'available' : 'current',
        release,
        lastCheckedAt: now,
        // A manual check always shows what it found.
        dismissed: manual ? false : get().dismissed,
      });
    } catch (err) {
      // A silent automatic check that fails stays silent; a manual one says why.
      set({
        status: manual ? 'error' : 'idle',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  download: async () => {
    const { release, status } = get();
    if (!release || !updatesSupported) return;
    if (status === 'downloading' || status === 'verifying') return;

    controller = new AbortController();
    const signal = controller.signal;
    set({ status: 'downloading', progress: 0, error: null });
    try {
      const apk = await downloadVerifiedApk(
        release,
        {
          onDownload: (written, total) =>
            set({ status: 'downloading', progress: total > 0 ? Math.min(1, written / total) : null }),
          onVerify: (hashed, total) =>
            set({ status: 'verifying', progress: total > 0 ? Math.min(1, hashed / total) : null }),
        },
        signal,
      );
      verifiedApk = apk;
      set({ status: 'ready', progress: 1 });
      await get().install();
    } catch (err) {
      if (signal.aborted) {
        set({ status: 'available', progress: null, error: null });
        return;
      }
      set({
        status: 'error',
        progress: null,
        error: err instanceof UpdateError ? err.message : `Update failed: ${String(err)}`,
      });
    } finally {
      controller = null;
    }
  },

  cancel: () => {
    controller?.abort();
  },

  install: async () => {
    if (!verifiedApk) {
      set({ status: 'available', error: 'The verified download is gone. Download it again.' });
      return;
    }
    try {
      await openInstaller(verifiedApk);
      // Back from the installer without being replaced: the user cancelled
      // it or Android blocked it. Leave the button there to try again.
      set({ status: 'ready' });
    } catch (err) {
      set({
        status: 'error',
        error: `Android could not open the installer: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  },

  skip: () => {
    const version = get().release?.version ?? null;
    persist(KEYS.skippedVersion, version);
    set({ skippedVersion: version, status: 'current', dismissed: true });
  },

  dismiss: () => set({ dismissed: true }),

  setAutoCheck: (value) => {
    persist(KEYS.autoCheck, value);
    set({ autoCheck: value });
  },
}));
