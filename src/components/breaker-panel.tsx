/**
 * Per-tool circuit breakers for one run (PRD FR-3.3).
 *
 * A breaker that opened is the reason a later tool call failed in 2 ms instead
 * of hanging for ten seconds. Without this panel that looks like a bug; with it
 * the trace says "saveNote failed three times, so the next two calls were
 * refused" — the mechanism working, not misbehaving.
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { Badge, Button, Card, StatusDot } from '@/components/ui/primitives';
import { space, type, useTheme, type Theme } from '@/constants/design';
import { plural } from '@/core/format';
import { breakerNow, type ToolBreakerSummary } from '@/core/reliability/breaker-summary';
import type { BreakerSnapshot } from '@/core/reliability/circuit-breaker';
import type { BreakerState } from '@/core/types';

export const BREAKER_LABELS: Record<BreakerState, string> = {
  CLOSED: 'Closed',
  OPEN: 'Open',
  HALF_OPEN: 'Half-open',
};

const BREAKER_MEANING: Record<BreakerState, string> = {
  CLOSED: 'calls go through',
  OPEN: 'calls fail fast for 30s',
  HALF_OPEN: 'the next call is a probe',
};

export function breakerColor(state: BreakerState, theme: Theme): string {
  if (state === 'OPEN') return theme.danger;
  if (state === 'HALF_OPEN') return theme.warning;
  return theme.success;
}

/** "3 calls, 3 failed · opened once · refused 2" — only the parts that happened. */
export function describeBreaker(entry: ToolBreakerSummary): string {
  const parts = [plural(entry.calls, 'call')];
  if (entry.failedCalls > 0) parts[0] += `, ${entry.failedCalls} failed`;
  if (entry.trips > 0) parts.push(entry.trips === 1 ? 'opened once' : `opened ${entry.trips}×`);
  if (entry.blocked > 0) parts.push(`refused ${plural(entry.blocked, 'call')}`);
  if (entry.recoveries > 0) parts.push(entry.recoveries === 1 ? 'recovered' : `recovered ${entry.recoveries}×`);
  if (entry.state === 'CLOSED' && entry.failures > 0) {
    parts.push(`${entry.failures} of 3 failures in a row`);
  }
  return parts.join(' · ');
}

export function BreakerPanel({ breakers }: { breakers: ToolBreakerSummary[] }) {
  const theme = useTheme();
  return (
    <Card style={{ gap: space.md }}>
      {breakers.map((entry) => {
        const color = breakerColor(entry.state, theme);
        const detail = describeBreaker(entry);
        return (
          <View
            key={entry.tool}
            accessible
            accessibilityLabel={`${entry.tool} breaker ${BREAKER_LABELS[entry.state]}, ${BREAKER_MEANING[entry.state]}. ${detail}`}
            style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <StatusDot color={color} />
              <Text style={[type.mono, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                {entry.tool}
              </Text>
              <Badge label={BREAKER_LABELS[entry.state]} color={color} />
            </View>
            <Text style={[type.caption, { color: theme.textMuted, paddingLeft: space.sm + 8 }]}>
              {detail}
            </Text>
          </View>
        );
      })}
    </Card>
  );
}

/**
 * The Agent tab's breakers right now. They are shared across runs, so an open
 * one explains why the next run's tool call fails at once.
 */
export function CurrentBreakers({
  breakers,
  onReset,
}: {
  breakers: BreakerSnapshot[];
  onReset: () => void;
}) {
  const theme = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const anyOpen = breakers.some((entry) => entry.state === 'OPEN');
  useEffect(() => {
    if (!anyOpen) return;
    // The first tick lands within a second; until then the count is clamped.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyOpen, breakers]);

  return (
    <Card style={{ gap: space.md }}>
      {breakers.map((entry) => {
        const { state, remainingMs } = breakerNow(entry, now);
        const color = breakerColor(state, theme);
        const detail =
          state === 'OPEN'
            ? `Calls fail at once for ${Math.ceil(remainingMs / 1000)}s more`
            : state === 'HALF_OPEN'
              ? 'Cooldown over: the next call is a probe'
              : `${entry.consecutiveFailures} of 3 failures in a row`;
        return (
          <View
            key={entry.name}
            accessible
            accessibilityLabel={`${entry.name} breaker ${BREAKER_LABELS[state]}. ${detail}`}
            style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <StatusDot color={color} />
              <Text style={[type.mono, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                {entry.name}
              </Text>
              <Badge label={BREAKER_LABELS[state]} color={color} />
            </View>
            <Text
              style={[
                type.caption,
                { color: theme.textMuted, paddingLeft: space.sm + 8, fontVariant: ['tabular-nums'] },
              ]}>
              {detail}
            </Text>
          </View>
        );
      })}
      <Button
        label="Reset breakers"
        variant="ghost"
        size="sm"
        icon="refresh"
        onPress={onReset}
        style={{ alignSelf: 'flex-start' }}
      />
    </Card>
  );
}
