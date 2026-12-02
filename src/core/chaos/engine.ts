/**
 * Chaos Lab (PRD FR-5.1 - FR-5.4).
 *
 * Every injector is consulted through this one object, and every decision
 * returns the injector id that fired so the tracer can stamp it on the span.
 * That stamp is the whole point: it turns "the agent recovered" from a claim
 * into a fact you can point at in the trace.
 *
 * Injectors are probabilistic on purpose. A tool that is always down is easy;
 * the failures that actually reach users are the intermittent ones.
 */

import { AgentError } from '../taxonomy';
import type { ChaosProfile, InjectorConfig, InjectorId } from '../types';

export class ChaosError extends AgentError {
  readonly injector: InjectorId;

  constructor(injector: InjectorId, taxonomyMessage: string, status?: number) {
    super(status === 429 ? 'rate_limit' : 'network', taxonomyMessage, { status });
    this.name = 'ChaosError';
    this.injector = injector;
  }
}

export class ChaosEngine {
  private readonly byId: Map<InjectorId, InjectorConfig>;
  private readonly random: () => number;

  constructor(
    readonly profile: ChaosProfile | null,
    random: () => number = Math.random,
  ) {
    this.random = random;
    this.byId = new Map(
      (profile?.injectors ?? []).map((injector) => [injector.id, injector]),
    );
  }

  get profileId(): string | null {
    return this.profile?.id ?? null;
  }

  get isActive(): boolean {
    return [...this.byId.values()].some(
      (injector) => injector.enabled && injector.probability > 0,
    );
  }

  /**
   * Integer in `[0, maxExclusive)` from the engine's own generator. Anything
   * chaos decides goes through here, so a seeded engine is reproducible end to
   * end instead of reproducible except for the parts that called Math.random.
   */
  randomInt(maxExclusive: number): number {
    return Math.min(maxExclusive - 1, Math.floor(this.random() * maxExclusive));
  }

  /** Rolls the dice for one injector. */
  fire(id: InjectorId): boolean {
    const injector = this.byId.get(id);
    if (!injector?.enabled) return false;
    if (injector.probability >= 1) return true;
    if (injector.probability <= 0) return false;
    return this.random() < injector.probability;
  }

  /**
   * Decided before a request leaves the device. Ordered by severity: being
   * offline makes the other network faults moot.
   */
  networkFault(): ChaosError | null {
    if (this.fire('offline')) {
      return new ChaosError('offline', 'Network request failed: device is offline');
    }
    if (this.fire('http-429')) {
      const err = new ChaosError('http-429', 'Rate limited by chaos injector', 429);
      return err;
    }
    if (this.fire('http-500')) {
      return new ChaosError('http-500', 'Upstream 500 from chaos injector', 500);
    }
    return null;
  }

  /** Extra latency in ms to simulate a degraded connection. */
  addedLatencyMs(): number {
    return this.fire('slow-3g') ? 2_000 : 0;
  }

  /** Cut the SSE stream mid-message. */
  shouldTruncateStream(): boolean {
    return this.fire('stream-truncate');
  }

  /**
   * Corrupt the arguments the model produced, so the schema guard (FR-3.1) is
   * exercised even when the model behaves perfectly.
   */
  shouldCorruptToolArgs(): boolean {
    return this.fire('malformed-tool-args');
  }

  shouldStallTool(): boolean {
    return this.fire('tool-timeout');
  }

  shouldEmptyToolResult(): boolean {
    return this.fire('empty-tool-result');
  }
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

const injector = (
  id: InjectorId,
  probability: number,
  enabled = probability > 0,
): InjectorConfig => ({ id, enabled, probability });

export const ALL_INJECTOR_IDS: InjectorId[] = [
  'offline',
  'slow-3g',
  'http-500',
  'http-429',
  'stream-truncate',
  'malformed-tool-args',
  'tool-timeout',
  'empty-tool-result',
];

export const INJECTOR_LABELS: Record<InjectorId, string> = {
  offline: 'Offline',
  'slow-3g': 'Slow 3G (+2s)',
  'http-500': 'HTTP 500',
  'http-429': 'HTTP 429',
  'stream-truncate': 'Stream truncation',
  'malformed-tool-args': 'Malformed tool args',
  'tool-timeout': 'Tool timeout',
  'empty-tool-result': 'Empty tool result',
};

export const INJECTOR_DESCRIPTIONS: Record<InjectorId, string> = {
  offline: 'Drops every request as if the device lost connectivity.',
  'slow-3g': 'Adds two seconds of latency to every model call.',
  'http-500': 'Returns an upstream server error.',
  'http-429': 'Returns a rate limit, exercising retry-after handling.',
  'stream-truncate': 'Cuts the SSE stream mid-message.',
  'malformed-tool-args': 'Corrupts tool arguments to exercise the schema guard.',
  'tool-timeout': 'Stalls a tool past its 10s timeout.',
  'empty-tool-result': 'Returns a null-valued tool payload.',
};

export function emptyProfile(id: string, name: string): ChaosProfile {
  return {
    id,
    name,
    injectors: ALL_INJECTOR_IDS.map((injectorId) => injector(injectorId, 0, false)),
  };
}

export const CHAOS_PROFILES: ChaosProfile[] = [
  emptyProfile('none', 'No chaos'),
  {
    id: 'offline',
    name: 'Offline',
    injectors: [injector('offline', 1)],
  },
  {
    id: 'flaky-network',
    name: 'Flaky network',
    injectors: [injector('http-500', 0.3), injector('slow-3g', 0.4)],
  },
  {
    id: 'brownout',
    name: 'Brownout',
    injectors: [
      injector('http-500', 0.4),
      injector('http-429', 0.2),
      injector('stream-truncate', 0.2),
    ],
  },
  {
    id: 'hostile-tools',
    name: 'Hostile tools',
    injectors: [
      injector('malformed-tool-args', 0.4),
      injector('empty-tool-result', 0.3),
      injector('tool-timeout', 0.2),
    ],
  },
  {
    id: 'everything',
    name: 'Everything (30%)',
    injectors: ALL_INJECTOR_IDS.filter((id) => id !== 'offline').map((id) =>
      injector(id, 0.3),
    ),
  },
];

/** One line on what each preset is for — what you would say when picking it. */
export const PROFILE_DESCRIPTIONS: Record<string, string> = {
  none: 'Requests and tools behave normally.',
  custom: 'Your own mix: set how often each fault fires.',
  offline: 'Every model request fails as if the device had no connection.',
  'flaky-network': 'Intermittent server errors on a slow link — a train through a tunnel.',
  brownout: 'A provider having a bad day: errors, rate limits and streams cut mid-message.',
  'hostile-tools':
    'The network is fine but the tools are not: bad arguments, null results, stalls.',
  everything: 'Every injector except offline, each firing 30% of the time.',
};

/** The injectors of a profile that can actually fire. */
export function activeInjectors(profile: ChaosProfile | null): InjectorConfig[] {
  return (profile?.injectors ?? []).filter(
    (injector) => injector.enabled && injector.probability > 0,
  );
}

// ---------------------------------------------------------------------------
// Custom profile (FR-5.2): any probability per injector
// ---------------------------------------------------------------------------

export const CUSTOM_PROFILE_ID = 'custom';

export type InjectorProbabilities = Partial<Record<InjectorId, number>>;

/** Builds the custom profile from per-injector probabilities, clamped to 0..1. */
export function customProfile(probabilities: InjectorProbabilities): ChaosProfile {
  return {
    id: CUSTOM_PROFILE_ID,
    name: 'Custom',
    injectors: ALL_INJECTOR_IDS.map((id) => {
      const raw = Number(probabilities[id] ?? 0);
      const probability = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
      return injector(id, probability);
    }),
  };
}

/**
 * The app's current custom settings. Kept here so that `findProfile('custom')`
 * works everywhere a profile id does — the agent loop, the eval harness, the
 * per-case runner — without threading the probabilities through each of them.
 */
let currentCustom: ChaosProfile = customProfile({});

export function setCustomProbabilities(probabilities: InjectorProbabilities): void {
  currentCustom = customProfile(probabilities);
}

export function getCustomProfile(): ChaosProfile {
  return currentCustom;
}

/**
 * Parses the command-line form `custom:http-500=0.3,slow-3g=40%`. Throws with
 * a message naming the bad part, so a typo cannot silently run without chaos.
 */
export function parseCustomSpec(spec: string): ChaosProfile {
  const body = spec.replace(/^custom:?/, '').trim();
  if (!body) throw new Error('Give at least one injector, e.g. custom:http-500=0.3');
  const probabilities: InjectorProbabilities = {};
  for (const part of body.split(',')) {
    const [rawId, rawValue] = part.split('=').map((piece) => piece?.trim());
    if (!ALL_INJECTOR_IDS.includes(rawId as InjectorId)) {
      throw new Error(`Unknown injector "${rawId}". Known: ${ALL_INJECTOR_IDS.join(', ')}`);
    }
    const percent = rawValue?.endsWith('%');
    const value = Number(percent ? rawValue.slice(0, -1) : rawValue) / (percent ? 100 : 1);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`${rawId}: "${rawValue}" is not a probability between 0 and 1 (or 0% and 100%)`);
    }
    probabilities[rawId as InjectorId] = value;
  }
  return customProfile(probabilities);
}

/**
 * Pure form of `findProfile`: the custom mix is an argument, not module state.
 * Screens use this (via `useChaosProfile`) so they recompute when the mix
 * changes; the React Compiler would memoise `findProfile` on the id alone.
 */
export function resolveProfile(
  id: string | null | undefined,
  custom: InjectorProbabilities | ChaosProfile,
): ChaosProfile | null {
  if (!id || id === 'none') return null;
  if (id === CUSTOM_PROFILE_ID) {
    const profile = 'injectors' in custom ? (custom as ChaosProfile) : customProfile(custom as InjectorProbabilities);
    // A custom profile with every injector at zero injects nothing: treating it
    // as "no chaos" keeps a meaningless resilience score off the results.
    return activeInjectors(profile).length > 0 ? profile : null;
  }
  return CHAOS_PROFILES.find((profile) => profile.id === id) ?? null;
}

export function findProfile(id: string | null | undefined): ChaosProfile | null {
  return resolveProfile(id, currentCustom);
}
