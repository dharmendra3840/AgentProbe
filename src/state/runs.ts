/**
 * Run orchestration for the UI (PRD FR-1.2, FR-1.5, FR-2.4, FR-3.6).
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
import { BreakerRegistry, type BreakerSnapshot } from '@/core/reliability/circuit-breaker';
import { ChaosEngine, findProfile } from '@/core/chaos/engine';
import { newRunId } from '@/core/ids';
import type { Run, RunStatus } from '@/core/types';
import {
  createAgentConfig,
  createToolContext,
  createTransport,
} from '@/runtime/agent';
import { setActiveRunId } from '@/runtime/crash-log';
import {
  countRunsByStatus,
  dequeueRun,
  enqueueRun,
  listQueuedRuns,
  listRuns,
  saveRun,
  type QueuedRun,
} from '@/runtime/db';

import { settingsForRun, useSettings } from './settings';

export interface RunsState {
  liveRun: Run | null;
  isRunning: boolean;
  /**
   * Text of the model turn currently streaming, before it is committed to
   * `liveRun.output`. Rendered as it arrives (FR-1.2) — a live model can take
   * many seconds to finish a turn, and until then there is otherwise nothing
   * on screen but a spinner.
   */
  streamingText: string;
  history: Run[];
  /** Run counts per status across all stored history, for the filter chips. */
  statusCounts: Partial<Record<RunStatus, number>>;
  queued: QueuedRun[];
  /** True while queued runs are being dispatched after a reconnect. */
  isFlushing: boolean;
  filter: RunStatus | null;
  lastError: string | null;
  /** Traces pasted in from elsewhere this session. Never written to disk. */
  imported: Record<string, Run>;
  /** The Agent tab's per-tool circuit breakers, as of the last change (FR-3.3). */
  breakers: BreakerSnapshot[];

  /** `replayOf` marks the run as a replay of that run (FR-2.6). */
  startRun: (input: string, options?: { replayOf?: string }) => Promise<Run | null>;
  cancel: () => void;
  loadHistory: (filter?: RunStatus | null) => Promise<void>;
  refreshQueue: () => Promise<void>;
  flushQueue: () => Promise<void>;
  discardQueued: (id: string) => Promise<void>;
  addImported: (run: Run) => void;
  clearLive: () => void;
  /** Closes every breaker, e.g. after fixing whatever made a tool fail. */
  resetBreakers: () => void;
}

let abortController: AbortController | null = null;

/**
 * Shared by every Agent run in this app session. A breaker that only lived for
 * one run could never matter: the model rarely calls a failing tool three
 * times in one run, and its 30s cooldown outlasts most runs.
 */
const agentBreakers = new BreakerRegistry();

/**
 * Module-level rather than store state on purpose: these guard the gap between
 * a call starting and the first `await` resolving, where two calls can both
 * read `isRunning === false`. A double tap — or two reconnect events, which
 * arrive in pairs on most networks — would otherwise each start a run.
 */
let starting = false;
let flushing = false;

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

/**
 * Streamed text arrives in fragments of a few characters, far faster than it
 * is worth re-rendering a screen. Deltas are coalesced into at most one store
 * update per frame-ish interval.
 */
const STREAM_FLUSH_MS = 50;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useRuns = create<RunsState>((set, get) => ({
  liveRun: null,
  isRunning: false,
  streamingText: '',
  history: [],
  statusCounts: {},
  queued: [],
  isFlushing: false,
  filter: null,
  lastError: null,
  imported: {},
  breakers: [],

  startRun: async (input: string, options?: { replayOf?: string }) => {
    if (starting || get().isRunning || flushing) return null;
    starting = true;

    try {
      const settings = useSettings.getState();
      const chaosProfileId = settings.chaosProfileId;

      // The mock model never touches the network, so an offline device can
      // still demo the full loop; only a live model call needs to be queued.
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
          lastError: 'You are offline. This run is queued and will start when you reconnect.',
          liveRun: null,
          streamingText: '',
        });
        return null;
      }

      // Ask the proxy what it really runs before labelling, pricing and
      // budgeting this run after it.
      const runSettings = await settingsForRun();

      const controller = new AbortController();
      abortController = controller;
      const runId = newRunId();
      setActiveRunId(runId);
      set({ isRunning: true, lastError: null, liveRun: null, streamingText: '' });

      // -- streamed text ----------------------------------------------------
      let pendingText = '';
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const publishText = () => {
        flushTimer = null;
        set({ streamingText: pendingText });
      };
      const resetText = () => {
        pendingText = '';
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = null;
      };

      try {
        const run = await runAgent({
          config: createAgentConfig(runSettings),
          input,
          runId,
          replayOf: options?.replayOf,
          transport: createTransport(runSettings),
          toolContext: createToolContext(),
          chaos: new ChaosEngine(findProfile(chaosProfileId)),
          breakers: agentBreakers,
          signal: controller.signal,
          onTextDelta: (text) => {
            pendingText += text;
            if (!flushTimer) flushTimer = setTimeout(publishText, STREAM_FLUSH_MS);
          },
          onUpdate: (snapshot) => {
            // Partial text belongs to the model call that is open right now.
            // Once that call closes it is either committed to `output` (and
            // would be shown twice) or it failed and is about to be retried
            // (and would be glued to the front of the retry's answer).
            const modelCallOpen = snapshot.spans.some(
              (span) => span.type === 'llm_call' && span.endedAt === null,
            );
            if (!modelCallOpen) {
              resetText();
              set({ liveRun: snapshot, streamingText: '', breakers: agentBreakers.snapshots() });
              return;
            }
            set({ liveRun: snapshot });
          },
        });

        resetText();
        set({ liveRun: run, isRunning: false, streamingText: '', breakers: agentBreakers.snapshots() });

        // Persisting is separate from running: if the write fails, the run
        // still happened and its trace is still on screen. Say so instead of
        // discarding the result.
        try {
          await saveRun(run);
          await get().loadHistory(get().filter);
        } catch (err) {
          set({
            lastError: `This run finished but could not be saved to history: ${messageOf(err)}`,
          });
        }
        return run;
      } catch (err) {
        // runAgent is total — it returns a failed Run rather than throwing — so
        // reaching here means something outside the loop broke (config, tools).
        resetText();
        set({ isRunning: false, streamingText: '', lastError: messageOf(err) });
        return null;
      } finally {
        if (abortController === controller) abortController = null;
        setActiveRunId(null);
      }
    } catch (err) {
      set({ isRunning: false, lastError: messageOf(err) });
      return null;
    } finally {
      starting = false;
    }
  },

  cancel: () => {
    abortController?.abort();
  },

  loadHistory: async (filter) => {
    const nextFilter = filter === undefined ? get().filter : filter;
    const [history, statusCounts] = await Promise.all([
      listRuns({ status: nextFilter, limit: 100 }),
      countRunsByStatus(),
    ]);
    set({ history, statusCounts, filter: nextFilter });
  },

  refreshQueue: async () => {
    set({ queued: await listQueuedRuns() });
  },

  flushQueue: async () => {
    // Re-entrancy guard. Connectivity listeners fire more than once per
    // reconnect, and boot calls this too; without the lock each caller reads
    // the same queue and dispatches every entry again — re-running the user's
    // request and repeating its side effects.
    if (flushing || starting || get().isRunning) return;
    flushing = true;

    try {
      const queued = await listQueuedRuns();
      if (queued.length === 0) return;
      if (!(await isOnline())) return;

      const settings = await settingsForRun();
      set({ isFlushing: true, lastError: null });

      for (const entry of queued) {
        // Claim the entry before running it. If the app dies mid-run, a run
        // that is lost is recoverable by the user; a run that executes twice
        // (two notes, two charges) is not.
        await dequeueRun(entry.id);
        set({ queued: get().queued.filter((item) => item.id !== entry.id) });

        const controller = new AbortController();
        abortController = controller;
        setActiveRunId(entry.id);
        set({ isRunning: true, liveRun: null, streamingText: '' });

        try {
          const run = await runAgent({
            config: createAgentConfig(settings),
            input: entry.input,
            transport: createTransport(settings),
            toolContext: createToolContext(),
            chaos: new ChaosEngine(findProfile(entry.chaosProfileId)),
            breakers: agentBreakers,
            runId: entry.id,
            signal: controller.signal,
            onUpdate: (snapshot) => set({ liveRun: snapshot, breakers: agentBreakers.snapshots() }),
          });
          set({ liveRun: run, isRunning: false });
          await saveRun(run);
        } catch (err) {
          set({
            isRunning: false,
            lastError: `A queued run could not be completed: ${messageOf(err)}`,
          });
        } finally {
          if (abortController === controller) abortController = null;
          setActiveRunId(null);
        }

        // Stop was pressed: leave the rest queued for the next reconnect.
        if (controller.signal.aborted) break;
      }
    } catch (err) {
      set({ lastError: `Could not dispatch queued runs: ${messageOf(err)}` });
    } finally {
      flushing = false;
      set({ isFlushing: false, isRunning: false });
      await get().refreshQueue().catch(() => {});
      await get().loadHistory(get().filter).catch(() => {});
    }
  },

  discardQueued: async (id) => {
    await dequeueRun(id);
    await get().refreshQueue();
  },

  addImported: (run) => set({ imported: { ...get().imported, [run.id]: run } }),

  clearLive: () => set({ liveRun: null, lastError: null, streamingText: '' }),

  resetBreakers: () => {
    agentBreakers.resetAll();
    set({ breakers: agentBreakers.snapshots() });
  },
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
