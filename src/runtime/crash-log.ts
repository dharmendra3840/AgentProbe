/**
 * Local crash log (PRD FR-7.2).
 *
 * Three properties make this a log rather than a console message:
 *
 * 1. **It survives a restart.** The crashes worth reading are the ones that
 *    killed the app; a log held only in memory dies with them. Entries are
 *    written through to SQLite, best-effort.
 * 2. **Each entry carries the active run id.** "It crashed" is not actionable;
 *    "it crashed during run_x" opens straight onto the trace that was in flight.
 * 3. **It is observable.** The dashboard subscribes, so a crash shows up
 *    in-app, on a physical device, with no debugger attached.
 *
 * Nothing leaves the device (NFR-3).
 */

import { getSetting, setSetting } from './db';

export interface CrashEntry {
  at: number;
  /** Screen name, or `fatal` / `uncaught` / `unhandled rejection`. */
  label: string;
  message: string;
  stack?: string;
  /** The run in flight when it happened, if any. */
  runId: string | null;
}

const STORAGE_KEY = 'crash.log';
const MAX_ENTRIES = 25;
const MAX_STACK_CHARS = 4_000;

let entries: CrashEntry[] = [];
let activeRunId: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function persist(): void {
  // Deliberately not awaited and never allowed to throw: the crash handler must
  // not become a second crash.
  setSetting(STORAGE_KEY, JSON.stringify(entries)).catch(() => {});
}

/** Called by the run store so a crash can be tied to the run it interrupted. */
export function setActiveRunId(runId: string | null): void {
  activeRunId = runId;
}

export function recordCrash(label: string, error: Error, stack?: string): void {
  entries = [
    {
      at: Date.now(),
      label,
      message: error.message || String(error),
      stack: stack ? stack.slice(0, MAX_STACK_CHARS) : undefined,
      runId: activeRunId,
    },
    ...entries,
  ].slice(0, MAX_ENTRIES);
  persist();
  notify();
}

/** Stable reference between changes, as `useSyncExternalStore` requires. */
export function getCrashLog(): CrashEntry[] {
  return entries;
}

export function subscribeCrashLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearCrashLog(): void {
  entries = [];
  persist();
  notify();
}

/** Loads entries from previous sessions. Safe to call more than once. */
export async function hydrateCrashLog(): Promise<void> {
  try {
    const raw = await getSetting(STORAGE_KEY);
    if (!raw) return;
    const stored = JSON.parse(raw) as CrashEntry[];
    if (!Array.isArray(stored)) return;

    // Anything recorded during this boot is newer than what was on disk.
    const seen = new Set(entries.map((entry) => `${entry.at}:${entry.label}`));
    entries = [
      ...entries,
      ...stored.filter(
        (entry) =>
          entry &&
          typeof entry.at === 'number' &&
          typeof entry.message === 'string' &&
          !seen.has(`${entry.at}:${entry.label}`),
      ),
    ].slice(0, MAX_ENTRIES);
    notify();
  } catch {
    // An unreadable crash log is not worth a crash.
  }
}
