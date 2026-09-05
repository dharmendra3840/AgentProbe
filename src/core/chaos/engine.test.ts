import { describe, expect, it } from 'vitest';

import type { ChaosProfile } from '../types';
import {
  ALL_INJECTOR_IDS,
  CHAOS_PROFILES,
  ChaosEngine,
  INJECTOR_DESCRIPTIONS,
  INJECTOR_LABELS,
  emptyProfile,
  findProfile,
} from './engine';

const profile = (id: string, probability: number): ChaosProfile => ({
  id,
  name: id,
  injectors: [{ id: 'http-500', enabled: true, probability }],
});

describe('ChaosEngine', () => {
  it('never fires without a profile', () => {
    const engine = new ChaosEngine(null, () => 0);
    expect(engine.isActive).toBe(false);
    expect(engine.networkFault()).toBeNull();
    expect(engine.addedLatencyMs()).toBe(0);
    expect(engine.profileId).toBeNull();
  });

  it('fires deterministically at probability 1 and never at 0', () => {
    expect(new ChaosEngine(profile('always', 1), () => 0.99).fire('http-500')).toBe(true);
    expect(new ChaosEngine(profile('never', 0), () => 0).fire('http-500')).toBe(false);
  });

  it('respects the probability threshold', () => {
    const engine = new ChaosEngine(profile('p', 0.3), () => 0.29);
    expect(engine.fire('http-500')).toBe(true);

    const engine2 = new ChaosEngine(profile('p', 0.3), () => 0.31);
    expect(engine2.fire('http-500')).toBe(false);
  });

  it('does not fire an injector the profile omits', () => {
    const engine = new ChaosEngine(profile('p', 1), () => 0);
    expect(engine.fire('offline')).toBe(false);
  });

  it('classifies a 429 as rate_limit and a 500 as network', () => {
    const rateLimited = new ChaosEngine(
      { id: 'r', name: 'r', injectors: [{ id: 'http-429', enabled: true, probability: 1 }] },
      () => 0,
    ).networkFault();
    expect(rateLimited).toMatchObject({ taxonomy: 'rate_limit', status: 429 });

    const serverError = new ChaosEngine(profile('s', 1), () => 0).networkFault();
    expect(serverError).toMatchObject({ taxonomy: 'network', status: 500 });
  });

  it('lets offline win over the other network faults', () => {
    const engine = new ChaosEngine(
      {
        id: 'all',
        name: 'all',
        injectors: ALL_INJECTOR_IDS.map((id) => ({ id, enabled: true, probability: 1 })),
      },
      () => 0,
    );
    // Being offline makes a 500 moot; reporting the 500 would be misleading.
    expect(engine.networkFault()?.injector).toBe('offline');
  });

  it('names the injector that fired, so the span can be stamped', () => {
    const fault = new ChaosEngine(profile('s', 1), () => 0).networkFault();
    expect(fault?.injector).toBe('http-500');
  });
});

describe('presets', () => {
  it('ships a profile for every documented scenario', () => {
    const ids = CHAOS_PROFILES.map((p) => p.id);
    expect(ids).toContain('offline');
    expect(ids).toContain('flaky-network');
    expect(ids).toContain('brownout');
    expect(ids).toContain('everything');
  });

  it('resolves a profile by id and treats "none" as no chaos', () => {
    expect(findProfile('brownout')?.name).toBe('Brownout');
    expect(findProfile('none')).toBeNull();
    expect(findProfile(null)).toBeNull();
    expect(findProfile('nonexistent')).toBeNull();
  });

  it('emptyProfile is inert', () => {
    const engine = new ChaosEngine(emptyProfile('x', 'X'), () => 0);
    expect(engine.isActive).toBe(false);
  });

  it('labels and describes every injector, so the Chaos screen is self-explanatory', () => {
    for (const id of ALL_INJECTOR_IDS) {
      expect(INJECTOR_LABELS[id]).toBeTruthy();
      expect(INJECTOR_DESCRIPTIONS[id].length).toBeGreaterThan(20);
    }
  });

  it('the "everything" profile excludes offline, which would mask every other fault', () => {
    const everything = CHAOS_PROFILES.find((p) => p.id === 'everything');
    expect(everything?.injectors.map((i) => i.id)).not.toContain('offline');
  });
});
