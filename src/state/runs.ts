/**
 * Run orchestration for the UI (PRD FR-1.5, FR-2.4, FR-3.6).
 *
 * Owns the one live run, the persisted history, and the offline queue. The
 * queue is the part worth reading: when the device has no connectivity we do
 * not start a run that is certain to fail after three retries and a full
 * fallback ladder — we record the intent, mark it `queued`, and dispatch it on
 * reconnect. A spinner that cannot resolve is the worst possible answer on a
 * phone, and "failed: network" three seconds later is barely better.
 */

import * as Network from 'expo-network';
import { create } from 'zustand';

import { runAgent } from '@/core/agent/loop';
import { ChaosEngine, findProfile } from '@/core/chaos/engine';
import { newRunId } from '@/core/ids';
import type { Run, RunStatus } from '@/core/types';
import {
  createAgentConfig,
  createToolContext,
  createTransport,
} from '@/runtime/agent';
import {
  dequeueRun,
  enqueueRun,
  listQueuedRuns,
  listRuns,
  saveRun,
  type QueuedRun,
} from '@/runtime/db';

import { useSettings } from './settings';

export interface RunsState {
  liveRun: Run | null;
  isRunning: boolean;
  history: Run[];
  queued: QueuedRun[];
  filter: RunStatus | null;
  lastError: string | null;

  startRun: (input: string) => Promise<Run | null>;
  cancel: () => void;
  loadHistory: (filter?: RunStatus | null) => Promise<void>;
  refreshQueue: () => Promise<void>;
  flushQueue: () => Promise<void>;
  clearLive: () => void;
}

let abortController: AbortController | null = null;

async function isOnline(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    // `isInternetReachable` is undefined on some platforms; only a definite
    // `false` counts as offline, or we would queue everything on a good link.
    return state.isInternetReachable !== false && state.isConnected !== false;
  } catch {
    return true;
  }
}

export const useRuns = create<RunsState>((set, get) => ({
  liveRun: null,
  isRunning: false,
  history: [],
  queued: [],
  filter: null,
  lastError: null,

  startRun: async (input: string) => {
    if (get().isRunning) return null;

    const settings = useSettings.getState();
    const chaosProfileId = settings.chaosProfileId;

    // The mock model never touches the network, so an offline device can still
    // demo the full loop; only a live model call needs to be queued.
    if (!settings.useMockModel && !(await isOnline())) {
      const entry: QueuedRun = {
        id: newRunId(),
        input,
        chaosProfileId,
        createdAt: Date.now(),
      };
      await enqueueRun(entry);
      await get().refreshQueue();
      set({
        lastError: 'Offline — run queued and will dispatch on reconnect.',
        liveRun: null,
      });
      return null;
    }

    abortController = new AbortController();
    set({ isRunning: true, lastError: null, liveRun: null });

    try {
      const run = await runAgent({
        config: createAgentConfig(settings),
        input,
        transport: createTransport(settings),
        toolContext: createToolContext(),
        chaos: new ChaosEngine(findProfile(chaosProfileId)),
        signal: abortController.signal,
        onUpdate: (snapshot) => set({ liveRun: snapshot }),
      });

      await saveRun(run);
      set({ liveRun: run, isRunning: false });
      await get().loadHistory(get().filter);
      return run;
    } catch (err) {
      // runAgent is total — it returns a failed Run rather than throwing — so
      // reaching here means something outside the loop broke (storage, config).
      set({
        isRunning: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      abortController = null;
    }
  },

  cancel: () => {
    abortController?.abort();
  },

  loadHistory: async (filter) => {
    const nextFilter = filter === undefined ? get().filter : filter;
    const history = await listRuns({ status: nextFilter, limit: 100 });
    set({ history, filter: nextFilter });
  },

  refreshQueue: async () => {
    set({ queued: await listQueuedRuns() });
  },

  flushQueue: async () => {
    if (get().isRunning) return;
    const queued = await listQueuedRuns();
    if (queued.length === 0) return;
    if (!(await isOnline())) return;

    const settings = useSettings.getState();

    for (const entry of queued) {
      const run = await runAgent({
        config: createAgentConfig(settings),
        input: entry.input,
        transport: createTransport(settings),
        toolContext: createToolContext(),
        chaos: new ChaosEngine(findProfile(entry.chaosProfileId)),
        runId: entry.id,
      });
      await saveRun(run);
      await dequeueRun(entry.id);
    }

    await get().refreshQueue();
    await get().loadHistory(get().filter);
  },

  clearLive: () => set({ liveRun: null, lastError: null }),
}));

/**
 * Dispatches queued runs when connectivity returns. Registered once from the
 * root layout; a queue that only drains when the user happens to open the app
 * and press something is not a queue.
 */
export function watchConnectivity(): () => void {
  const subscription = Network.addNetworkStateListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) {
      void useRuns.getState().flushQueue();
    }
  });
  return () => subscription.remove();
}
