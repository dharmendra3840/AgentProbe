/**
 * Composition root (PRD section 7).
 *
 * The one place where the RN-free core is wired to real devices: SQLite notes,
 * a live weather API, `expo/fetch` streaming, and the proxy URL. Everything
 * above this file is testable without a phone; everything below it is a
 * platform detail. Keeping the seam here is what lets `eval:ci` reuse the exact
 * same agent loop with different adapters.
 */

import { DEFAULT_AGENT } from '@/core/agent/config';
import { CURRENT_MODELS } from '@/core/pricing';
import { HttpModelTransport, type ModelTransport } from '@/core/agent/transport';
import type { ToolContext } from '@/core/agent/tools';
import { IdempotencyStore } from '@/core/reliability/idempotency';
import type { AgentConfig, EffortLevel, ModelId } from '@/core/types';
import { fallbackLadder, type UpstreamModel } from '@/core/upstream';

import {
  FixtureWeatherProvider,
  InMemoryNoteStore,
  SEED_NOTES,
} from '../../server/mock/fixtures';
import { SqliteNoteStore } from './notes';
import { createInAppMockStreamer } from './mock-transport';
import { expoStreamer } from './streamer';
import { OpenMeteoWeatherProvider } from './weather';

export interface RuntimeSettings {
  baseUrl: string;
  proxyToken?: string;
  useMockModel: boolean;
  model: ModelId;
  effort: EffortLevel;
  /** What the proxy really runs, when it swaps the model (live only). */
  upstream?: UpstreamModel | null;
}

// Shared across runs on purpose: geocoding results and note storage are app
// state, not per-run state.
const noteStore = new SqliteNoteStore();
const weatherProvider = new OpenMeteoWeatherProvider();

export function getNoteStore(): SqliteNoteStore {
  return noteStore;
}

/**
 * A fresh idempotency store per run. Keys are only meaningful inside the run
 * that generated them; carrying them across runs would make a *user's* second,
 * genuinely-intended "save that note" silently do nothing.
 */
export function createToolContext(): ToolContext {
  return {
    notes: noteStore,
    weather: weatherProvider,
    idempotency: new IdempotencyStore(),
  };
}

/**
 * Tool context for eval runs: fixture weather and a throwaway in-memory note
 * store, rebuilt for every repetition — the same backends `eval:ci` uses.
 *
 * Running the suite against the app's real tools breaks it three ways at once.
 * Each repetition writes its test notes ("Groceries", "Tip") into the user's
 * actual note store, a dozen per run, forever. Repetitions see each other's
 * writes, which is the state bleed the harness is documented to prevent. And
 * the weather cases hit a live API, so the verdict depends on signal strength
 * and on Mumbai's forecast — a flake detector measuring the network instead of
 * the agent. With fixtures the suite is hermetic, works in airplane mode, and
 * scores the phone and CI against identical inputs (FR-4.8).
 */
export function createEvalToolContext(): ToolContext {
  return {
    notes: new InMemoryNoteStore(SEED_NOTES),
    weather: new FixtureWeatherProvider(),
    idempotency: new IdempotencyStore(),
  };
}

export function createTransport(settings: RuntimeSettings): ModelTransport {
  const streamer = settings.useMockModel ? createInAppMockStreamer() : expoStreamer;
  // The mock never leaves the device, so its base URL is a placeholder.
  const baseUrl = settings.useMockModel ? 'http://mock.local' : settings.baseUrl;
  const token = settings.useMockModel ? '' : (settings.proxyToken ?? '').trim();
  return new HttpModelTransport(
    baseUrl,
    streamer,
    token ? { authorization: `Bearer ${token}` } : {},
  );
}

/** Ordered most to least capable; the fallback ladder only ever walks down it. */
export const MODEL_LADDER: ModelId[] = CURRENT_MODELS;

export function fallbacksFor(model: ModelId): ModelId[] {
  const index = MODEL_LADDER.indexOf(model);
  // Strictly cheaper models only. Filtering the default list instead would let
  // a Haiku user fall back *up* onto Opus pricing during an outage — a
  // reliability mechanism quietly becoming a billing surprise.
  return index === -1 ? [] : MODEL_LADDER.slice(index + 1);
}

export function createAgentConfig(settings: RuntimeSettings): AgentConfig {
  return {
    ...DEFAULT_AGENT,
    model: settings.model,
    effort: settings.effort,
    fallbackModels: fallbackLadder(
      fallbacksFor(settings.model),
      settings.useMockModel ? null : settings.upstream,
    ) as ModelId[],
  };
}
