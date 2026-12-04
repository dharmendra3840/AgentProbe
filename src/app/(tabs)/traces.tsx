/**
 * Run history (PRD FR-2.4, FR-2.5).
 *
 * Filterable by status because the only rows anyone opens on purpose are the
 * ones that went wrong. `failed` and `aborted` are separated deliberately: a
 * failure is breakage, an abort is a limit we set, and merging them would hide
 * real bugs behind our own caps.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, RefreshControl, Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  Chip,
  ChipScroller,
  EmptyState,
  Note,
  ScreenHeader,
  StatusDot,
  screenContentStyle,
  useScreenPadding,
} from '@/components/ui/primitives';
import { STATUS_LABELS, space, statusColor, type, useTheme } from '@/constants/design';
import { formatDuration, formatWhen, plural } from '@/core/format';
import { formatCost } from '@/core/pricing';
import { parseRunExport, TraceImportError } from '@/core/trace-io';
import type { Run, RunStatus } from '@/core/types';
import { MAX_STORED_RUNS, clearRuns } from '@/runtime/db';
import { useRuns } from '@/state/runs';

const FILTERS: { label: string; value: RunStatus | null }[] = [
  { label: 'All', value: null },
  { label: 'OK', value: 'ok' },
  { label: 'Failed', value: 'failed' },
  { label: 'Aborted', value: 'aborted' },
  { label: 'Cancelled', value: 'cancelled' },
];

function TracesScreen() {
  const theme = useTheme();
  const router = useRouter();
  const padding = useScreenPadding('tab');
  const { history, filter, statusCounts, loadHistory, addImported } = useRuns();
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(
    async (nextFilter?: RunStatus | null) => {
      try {
        await loadHistory(nextFilter);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoaded(true);
      }
    },
    [loadHistory],
  );

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  /**
   * Import pastes a trace exported from another device (FR-2.5). This is the
   * "send me the trace" workflow: a reviewer or tester hands over JSON and the
   * run renders here as if it had happened locally. It is held in memory for
   * this session only — someone else's run should not pollute your history.
   */
  const importTrace = useCallback(async () => {
    setImporting(true);
    try {
      const run = parseRunExport(await Clipboard.getStringAsync());
      addImported(run);
      router.push({ pathname: '/trace/[id]', params: { id: run.id, source: 'import' } });
    } catch (err) {
      toast(
        err instanceof TraceImportError
          ? err.message
          : 'Could not read the clipboard. Copy a trace export and try again.',
        'danger',
      );
    } finally {
      setImporting(false);
    }
  }, [addImported, router]);

  const confirmClear = useCallback(async () => {
    const ok = await confirm({
      title: 'Clear all traces?',
      message: 'Every stored run on this device will be deleted. This cannot be undone.',
      confirmLabel: 'Delete all',
      destructive: true,
    });
    if (!ok) return;
    try {
      await clearRuns();
      await reload();
      toast('Run history cleared');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not clear history.', 'danger');
    }
  }, [reload]);

  const total = Object.values(statusCounts).reduce((sum, count) => sum + (count ?? 0), 0);
  const activeFilter = FILTERS.find((entry) => entry.value === filter);

  const header = (
    <View>
      <ScreenHeader
        title="Traces"
        sub="Every run is stored on this device and replayable."
        right={
          <Button
            label="Import"
            icon="clipboard-outline"
            variant="secondary"
            size="sm"
            loading={importing}
            accessibilityHint="Opens a trace export copied to the clipboard"
            onPress={() => void importTrace()}
          />
        }
      />

      <ChipScroller>
        {FILTERS.map((entry) => (
          <Chip
            key={entry.label}
            label={entry.label}
            count={entry.value === null ? total : (statusCounts[entry.value] ?? 0)}
            selected={filter === entry.value}
            onPress={() => void reload(entry.value)}
            color={entry.value ? statusColor(entry.value, theme) : undefined}
          />
        ))}
      </ChipScroller>

      {loadError ? (
        <Note tone="danger" title="Could not load run history">
          {loadError}
        </Note>
      ) : null}

      <View style={{ height: space.md }} />
    </View>
  );

  const empty = !loaded ? null : filter && total > 0 ? (
    <EmptyState
      icon="filter-outline"
      title={`No ${activeFilter?.label.toLowerCase() ?? ''} runs`}
      body={`None of the ${plural(total, 'stored run')} ended with this status.`}
      action={<Button label="Show all runs" variant="secondary" onPress={() => void reload(null)} />}
    />
  ) : (
    <EmptyState
      icon="git-branch-outline"
      title="No runs yet"
      body="Run the agent from the Agent tab. Every run lands here with its full trace."
      action={<Button label="Go to Agent" icon="chatbubbles-outline" onPress={() => router.push('/')} />}
    />
  );

  const footer =
    history.length > 0 ? (
      <View style={{ marginTop: space.lg, gap: space.sm }}>
        <Button label="Clear history" icon="trash-outline" variant="danger" onPress={() => void confirmClear()} />
        <Text style={[type.caption, { color: theme.textFaint, textAlign: 'center' }]}>
          The newest {MAX_STORED_RUNS} runs are kept; this list shows up to 100. Traces never leave
          the device unless you export one yourself.
        </Text>
      </View>
    ) : null;

  return (
    <FlatList
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[padding, screenContentStyle]}
      data={history}
      keyExtractor={(run) => run.id}
      renderItem={({ item }) => (
        <RunRow run={item} onPress={() => router.push(`/trace/${item.id}`)} />
      )}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      initialNumToRender={10}
      windowSize={7}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={theme.accent}
          colors={[theme.accent]}
          onRefresh={() => {
            setRefreshing(true);
            void reload().finally(() => setRefreshing(false));
          }}
        />
      }
    />
  );
}

function RunRow({ run, onPress }: { run: Run; onPress: () => void }) {
  const theme = useTheme();
  const color = statusColor(run.status, theme);
  const errorCount = run.spans.filter((span) => span.status === 'error').length;
  const retries = run.spans.filter((span) => span.type === 'retry').length;
  const fellBack = run.spans.some((span) => span.type === 'fallback');
  const chaos = run.spans.some((span) => span.chaosInjected);

  return (
    <Card
      onPress={onPress}
      accessibilityLabel={
        `${STATUS_LABELS[run.status]} run, ${formatWhen(run.startedAt)}: ${run.input}. ` +
        `${formatDuration(run.durationMs)}, ${plural(run.spans.length, 'span')}.`
      }
      accessibilityHint="Opens the trace"
      style={{ marginBottom: space.sm, padding: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <View style={{ paddingTop: 7 }}>
          <StatusDot color={color} />
        </View>

        <View style={{ flex: 1, gap: 6 }}>
          <Text style={[type.body, { color: theme.text }]} numberOfLines={2}>
            {run.input}
          </Text>

          <Text style={[type.caption, { color: theme.textFaint, fontVariant: ['tabular-nums'] }]}>
            {formatWhen(run.startedAt)} · {formatDuration(run.durationMs)} ·{' '}
            {formatCost(run.totalCostUsd, run.unpriced)} · {plural(run.spans.length, 'span')}
          </Text>

          <View style={{ flexDirection: 'row', gap: space.xs, flexWrap: 'wrap' }}>
            <Badge label={STATUS_LABELS[run.status]} color={color} />
            {retries > 0 ? (
              <Badge label={plural(retries, 'retry', 'retries')} color={theme.warning} tone="soft" />
            ) : null}
            {fellBack ? <Badge label="Fell back" color={theme.warning} tone="soft" /> : null}
            {chaos ? <Badge label="Chaos" color={theme.danger} tone="soft" icon="flash" /> : null}
            {errorCount > 0 ? (
              <Badge label={plural(errorCount, 'error')} color={theme.danger} tone="soft" />
            ) : null}
          </View>
        </View>

        <Ionicons
          name="chevron-forward"
          size={18}
          color={theme.textFaint}
          style={{ marginTop: 2 }}
        />
      </View>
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
