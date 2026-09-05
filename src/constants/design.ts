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
  accent: string;
  accentMuted: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  overlay: string;
}

const light: Palette = {
  bg: '#F6F7F9',
  surface: '#FFFFFF',
  surfaceAlt: '#EFF1F5',
  surfaceRaised: '#FFFFFF',
  border: '#E1E4EA',
  borderStrong: '#C9CED8',
  text: '#12151A',
  textMuted: '#5B6472',
  textFaint: '#8C95A4',
  accent: '#2563EB',
  accentMuted: '#DBE7FE',
  success: '#15803D',
  warning: '#B45309',
  danger: '#BE123C',
  info: '#0E7490',
  overlay: 'rgba(9, 12, 18, 0.45)',
};

const dark: Palette = {
  bg: '#0B0D11',
  surface: '#14171D',
  surfaceAlt: '#1B1F27',
  surfaceRaised: '#1F242D',
  border: '#262B35',
  borderStrong: '#39404D',
  text: '#EDF0F5',
  textMuted: '#9AA4B4',
  textFaint: '#6B7484',
  accent: '#60A5FA',
  accentMuted: '#1E2B44',
  success: '#4ADE80',
  warning: '#FBBF24',
  danger: '#FB7185',
  info: '#22D3EE',
  overlay: 'rgba(0, 0, 0, 0.6)',
};

export const palettes = { light, dark } as const;

export function useTheme(): Palette & { scheme: 'light' | 'dark' } {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return { ...palettes[scheme], scheme };
}

// ---------------------------------------------------------------------------
// Semantic colour maps
// ---------------------------------------------------------------------------

/** Each span type keeps its hue everywhere it appears. */
export const SPAN_COLORS: Record<SpanType, { light: string; dark: string }> = {
  llm_call: { light: '#2563EB', dark: '#60A5FA' },
  tool_call: { light: '#7C3AED', dark: '#A78BFA' },
  validation: { light: '#0E7490', dark: '#22D3EE' },
  retry: { light: '#B45309', dark: '#FBBF24' },
  fallback: { light: '#C2410C', dark: '#FB923C' },
  chaos: { light: '#BE123C', dark: '#FB7185' },
  error: { light: '#9F1239', dark: '#F43F5E' },
  judge: { light: '#15803D', dark: '#4ADE80' },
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

export const type = {
  title: { fontSize: 26, fontWeight: '700' as const, letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '650' as const, letterSpacing: -0.2 },
  body: { fontSize: 15, fontWeight: '400' as const },
  label: { fontSize: 13, fontWeight: '600' as const },
  caption: { fontSize: 12, fontWeight: '500' as const },
  mono: { fontSize: 12, fontFamily: 'monospace' as const },
} as const;
