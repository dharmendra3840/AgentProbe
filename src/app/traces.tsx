/**
 * Run history (PRD FR-2.4, FR-2.5).
 *
 * Filterable by status because the only rows anyone opens on purpose are the
 * ones that went wrong. `failed` and `aborted` are separated deliberately: a
 * failure is breakage, an abort is a limit we set, and merging them would hide
 * real bugs behind our own caps.
 */

import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import {
  Badge,
  Button,
  Card,
  Chip,
  ChipRow,
  EmptyState,
  Note,
  SectionHeader,
  Screen,
  Title,
} from '@/components/ui/primitives';
import { formatDuration } from '@/components/span-timeline';
import { space, statusColor, type, useTheme } from '@/constants/design';
import { formatUsd } from '@/core/pricing';
import type { Run, RunStatus } from '@/core/types';
import { clearRuns } from '@/runtime/db';
import { useRuns } from '@/state/runs';

const FILTERS: { label: string; value: RunStatus | null }[] = [
  { label: 'All', value: null },
  { label: 'OK', value: 'ok' },
  { label: 'Failed', value: 'failed' },
  { label: 'Aborted', value: 'aborted' },
  { label: 'Cancelled', value: 'cancelled' },
];

function TracesScreen() {
  const router = useRouter();
  const { history, filter, loadHistory } = useRuns();
  const [importing, setImporting] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void loadHistory();
    }, [loadHistory]),
  );

  /**
   * Import pastes a trace exported from another device (FR-2.5). This is the
   * "send me the trace" workflow: a reviewer or tester hands over JSON and the
   * run renders here as if it had happened locally.
   */
  const importTrace = useCallback(async () => {
    setImporting(true);
    try {
      const text = await Clipboard.getStringAsync();
      const parsed = JSON.parse(text) as Run;
      if (!parsed?.id || !Array.isArray(parsed.spans)) {
        throw new Error('Clipboard does not contain a trace export.');
      }
      router.push({ pathname: '/trace/[id]', params: { id: parsed.id, imported: text } });
    } catch (err) {
      Alert.alert(
        'Could not import',
        err instanceof Error ? err.message : 'Clipboard did not contain valid trace JSON.',
      );
    } finally {
      setImporting(false);
    }
  }, [router]);

  const confirmClear = useCallback(() => {
    Alert.alert('Clear all traces?', 'Local run history will be deleted. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await clearRuns();
          await loadHistory();
        },
      },
    ]);
  }, [loadHistory]);

  return (
    <Screen>
      <Title sub="Every run is stored on device and replayable.">Traces</Title>

      <ChipRow>
        {FILTERS.map((entry) => (
          <Chip
            key={entry.label}
            label={entry.label}
            selected={filter === entry.value}
            onPress={() => void loadHistory(entry.value)}
          />
        ))}
      </ChipRow>

      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
        <Button
          label="Import from clipboard"
          variant="secondary"
          onPress={importTrace}
          loading={importing}
          style={{ flex: 1 }}
        />
      </View>

      {history.length === 0 ? (
        <EmptyState
          title="No runs yet"
          body="Run the agent from the Agent tab. Every run lands here with its full trace."
        />
      ) : (
        <>
          <SectionHeader>{history.length} runs</SectionHeader>
          {history.map((run) => (
            <RunRow key={run.id} run={run} onPress={() => router.push(`/trace/${run.id}`)} />
          ))}
          <Button
            label="Clear history"
            variant="danger"
            onPress={confirmClear}
            style={{ marginTop: space.lg }}
          />
          <Note>Traces never leave the device unless you export one yourself.</Note>
        </>
      )}
    </Screen>
  );
}

function RunRow({ run, onPress }: { run: Run; onPress: () => void }) {
  const theme = useTheme();
  const errorCount = run.spans.filter((span) => span.status === 'error').length;
  const retries = run.spans.filter((span) => span.type === 'retry').length;
  const fellBack = run.spans.some((span) => span.type === 'fallback');
  const chaos = run.spans.some((span) => span.chaosInjected);

  return (
    <Card onPress={onPress} style={{ marginBottom: space.sm, padding: space.md }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: space.sm,
        }}>
        <Text style={[type.body, { color: theme.text, flex: 1 }]} numberOfLines={2}>
          {run.input}
        </Text>
        <Badge label={run.status} color={statusColor(run.status, theme)} />
      </View>

      <Text style={[type.caption, { color: theme.textFaint, marginTop: space.xs }]}>
        {new Date(run.startedAt).toLocaleString()} · {formatDuration(run.durationMs)} ·{' '}
        {formatUsd(run.totalCostUsd)} · {run.spans.length} spans
      </Text>

      {errorCount || retries || fellBack || chaos ? (
        <View style={{ flexDirection: 'row', gap: space.xs, marginTop: space.sm, flexWrap: 'wrap' }}>
          {retries > 0 ? <Badge label={`${retries} retries`} color={theme.warning} tone="soft" /> : null}
          {fellBack ? <Badge label="fell back" color={theme.warning} tone="soft" /> : null}
          {chaos ? <Badge label="chaos" color={theme.danger} tone="soft" /> : null}
          {errorCount > 0 ? (
            <Badge label={`${errorCount} errors`} color={theme.danger} tone="soft" />
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Traces">
      <TracesScreen />
    </ErrorBoundary>
  );
}
