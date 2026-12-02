/**
 * Design tokens (PRD NFR-6).
 *
 * A console for reading traces lives or dies on whether colour carries meaning.
 * Span types, run statuses, and eval verdicts each get a fixed hue that never
 * changes between screens, so "orange" always means retry and "red" always
 * means a regression — on the timeline, in the history list, and on the
 * dashboard.
 *
 * Both themes are defined in full; nothing is derived by opacity tricks that
 * collapse to mud on one of them.
 *
 * Brand: AgentProbe is a flight recorder for AI agents. Recorders are painted
 * orange so they can be found after a crash; this app is what you open after
 * an agent run goes wrong. Recorder orange is the brand fill, with ink on top
 * like a recorder's stencil, over warm graphite. Figures and labels are set in
 * IBM Plex Mono — the instrument panel. See assets/brand/ for the mark.
 *
 * Contrast: every text token below measures at least 4.5:1 against `bg`,
 * `surface` and `surfaceAlt` in its own theme, and the semantic colours hold
 * 4.5:1 on their own 14% tint (the badge background). The numbers were
 * computed, not eyeballed.
 */

import { useColorScheme } from 'react-native';

import type { CaseVerdict, ErrorClass, RunStatus, SpanType } from '@/core/types';

export interface Palette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  surfaceRaised: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textFaint: string;
  /** Interactive text and selection: links, the active tab, chosen chips. */
  accent: string;
  /** Text and icons drawn on top of `accent`. */
  onAccent: string;
  accentMuted: string;
  /**
   * Recorder orange — the brand colour, used as a fill (primary buttons, the
   * mark). Never as text on a light surface: it is 2.9:1 there.
   */
  brand: string;
  /** Ink on recorder orange, like the stencil on a flight recorder. 5.9:1. */
  onBrand: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  overlay: string;
}

/**
 * Warm graphite and paper rather than the cool blue-grey every console ships
 * with, so the orange reads as signal rather than decoration.
 */
const light: Palette = {
  bg: '#F5F3EE',
  surface: '#FFFDF9',
  surfaceAlt: '#EDEAE3',
  surfaceRaised: '#FFFFFF',
  border: '#E2DED5',
  borderStrong: '#CBC5B9',
  text: '#17140F',
  textMuted: '#4F4A41',
  textFaint: '#635D52',
  accent: '#9E2F08',
  onAccent: '#FFFFFF',
  accentMuted: '#FBE2D5',
  brand: '#FF5B1F',
  onBrand: '#17140F',
  success: '#17602F',
  warning: '#7A4F00',
  danger: '#B0103A',
  info: '#1C5797',
  overlay: 'rgba(23, 20, 15, 0.45)',
};

const dark: Palette = {
  bg: '#0F0E0C',
  surface: '#181715',
  surfaceAlt: '#211F1C',
  surfaceRaised: '#282622',
  border: '#2E2C28',
  borderStrong: '#45423C',
  text: '#F3EFE8',
  textMuted: '#C4BEB3',
  textFaint: '#A39D91',
  accent: '#FF7A45',
  onAccent: '#17140F',
  accentMuted: '#3A1D10',
  brand: '#FF5B1F',
  onBrand: '#17140F',
  success: '#56D68A',
  warning: '#F2C14E',
  danger: '#FF6F86',
  info: '#7DB4FF',
  overlay: 'rgba(0, 0, 0, 0.62)',
};

export const palettes = { light, dark } as const;

export type Theme = Palette & { scheme: 'light' | 'dark' };

export function useTheme(): Theme {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return { ...palettes[scheme], scheme };
}

/**
 * A translucent wash of a token colour, for badge and note backgrounds.
 * `alpha` is 0..1; tokens are always 6-digit hex.
 */
export function tint(color: string, alpha: number): string {
  const channel = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${color}${channel}`;
}

// ---------------------------------------------------------------------------
// Semantic colour maps
// ---------------------------------------------------------------------------

/**
 * Each span type keeps its hue everywhere it appears. These fill bars rather
 * than set text, so they are tuned for separation from one another.
 */
export const SPAN_COLORS: Record<SpanType, { light: string; dark: string }> = {
  llm_call: { light: '#2F6FCF', dark: '#7DB4FF' },
  tool_call: { light: '#6D3FD0', dark: '#B095FF' },
  validation: { light: '#0F7480', dark: '#3CCFD9' },
  retry: { light: '#A86A00', dark: '#F2C14E' },
  // Magenta, not orange: orange belongs to the brand and must not be mistaken
  // for a span type on the timeline.
  fallback: { light: '#B0358F', dark: '#F07CCF' },
  chaos: { light: '#C8263F', dark: '#FF6F86' },
  error: { light: '#8E0F2E', dark: '#FF4D6A' },
  judge: { light: '#1D7A42', dark: '#56D68A' },
};

export const SPAN_LABELS: Record<SpanType, string> = {
  llm_call: 'Model call',
  tool_call: 'Tool call',
  validation: 'Validation',
  retry: 'Retry',
  fallback: 'Fallback',
  chaos: 'Chaos',
  error: 'Error',
  judge: 'Judge',
};

export function spanColor(type: SpanType, scheme: 'light' | 'dark'): string {
  return SPAN_COLORS[type][scheme];
}

export const STATUS_LABELS: Record<RunStatus, string> = {
  ok: 'OK',
  failed: 'Failed',
  aborted: 'Aborted',
  cancelled: 'Cancelled',
  queued: 'Queued',
  running: 'Running',
};

export function statusColor(status: RunStatus, palette: Palette): string {
  switch (status) {
    case 'ok':
      return palette.success;
    case 'failed':
      return palette.danger;
    case 'aborted':
      return palette.warning;
    case 'cancelled':
      return palette.textFaint;
    case 'queued':
      return palette.info;
    case 'running':
      return palette.accent;
  }
}

export function verdictColor(verdict: CaseVerdict, palette: Palette): string {
  if (verdict === 'PASS') return palette.success;
  if (verdict === 'FLAKY') return palette.warning;
  return palette.danger;
}

export function taxonomyColor(taxonomy: ErrorClass, palette: Palette): string {
  switch (taxonomy) {
    case 'network':
    case 'timeout':
    case 'rate_limit':
      return palette.warning;
    case 'refusal':
    case 'unknown':
      return palette.info;
    case 'budget_exceeded':
    case 'loop_limit':
      return palette.accent;
    default:
      return palette.danger;
  }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
} as const;

/** Smallest comfortable touch target (pt / dp). */
export const HIT_TARGET = 44;

/** Font family names, registered in app/_layout.tsx with `useFonts`. */
export const fonts = {
  display: 'PlexSans-Bold',
  heading: 'PlexSans-SemiBold',
  mono: 'PlexMono-Regular',
  monoMedium: 'PlexMono-Medium',
  monoBold: 'PlexMono-SemiBold',
} as const;

// Custom faces carry their own weight. Pairing one with `fontWeight` makes
// Android look for a bold variant of a family it cannot resolve and fall back
// to the system font, so the families below set no weight.
export const type = {
  title: { fontFamily: fonts.display, fontSize: 28, letterSpacing: -0.6 },
  heading: { fontFamily: fonts.heading, fontSize: 17, letterSpacing: -0.2 },
  body: { fontSize: 15, fontWeight: '400' as const, lineHeight: 21 },
  label: { fontSize: 14, fontWeight: '600' as const },
  caption: { fontSize: 12.5, fontWeight: '500' as const, lineHeight: 17 },
  /** Instrument label: small mono caps above a group of controls or a figure. */
  overline: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    letterSpacing: 0.9,
    textTransform: 'uppercase' as const,
  },
  /** Status tags (OK, FAILED, FLAKY): mono caps, like a stencilled label. */
  tag: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: 'uppercase' as const,
  },
  /** Figures: monospaced, so a column of numbers lines up and never jitters. */
  stat: {
    fontFamily: fonts.monoBold,
    fontSize: 20,
    letterSpacing: -0.5,
  },
  mono: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 17 },
} as const;
