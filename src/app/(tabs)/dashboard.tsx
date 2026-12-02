/**
 * Reliability dashboard (PRD FR-6.1 - FR-6.4, FR-7.2).
 *
 * Answers one question — is this agent getting more or less reliable? — from
 * history that is already on the device. Every figure says what it was
 * computed from, and a figure with no data behind it shows a dash rather than
 * a zero: "0% resilience" and "resilience was never measured" are different
 * facts, and the first one is alarming.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useState, useSyncExternalStore } from 'react';
import { RefreshControl, Text, View } from 'react-native';

import { BarList, TrendLine, type BarDatum } from '@/components/charts';
import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Button,
  Card,
  Collapsible,
  Divider,
  EmptyState,
  Note,
  Screen,
  ScreenHeader,
  SectionHeader,
  StatRow,
  StatTile,
} from '@/components/ui/primitives';
import { space, taxonomyColor, type, useTheme } from '@/constants/design';
import { percentile } from '@/core/evals/runner';
import { formatDuration, formatPercent, formatWhen, plural } from '@/core/format';
import { formatUsd } from '@/core/pricing';
import { ERROR_CLASSES, ERROR_LABELS, emptyErrorCounts } from '@/core/taxonomy';
import type { ErrorClass, Run, SuiteResult } from '@/core/types';
import {
  clearCrashLog,
  getCrashLog,
  subscribeCrashLog,
  type CrashEntry,
} from '@/runtime/crash-log';
import { listRunMetrics, listRuns, listSuiteResults, type RunMetric } from '@/runtime/db';
import { useSettings } from '@/state/settings';
import { selectedSuite, useSuites } from '@/state/suites';

const SUITES_CHARTED = 20;
const RUNS_SCANNED_FOR_ERRORS = 100;

interface DashboardData {
  /** Oldest first, so a trend reads left to right. */
  suites: SuiteResult[];
  metrics: RunMetric[];
  recentRuns: Run[];
}

/** "+2.5 pts" between the last two points of a rate series, or null. */
function pointsDelta(series: number[]): { text: string; direction: 'up' | 'down' | 'flat' } | null {
  if (series.length < 2) return null;
  const delta = (series[series.length - 1] - series[series.length - 2]) * 100;
  if (Math.abs(delta) < 0.05) return { text: 'no change', direction: 'flat' };
  return {
    text: `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} pts vs. previous`,
    direction: delta > 0 ? 'up' : 'down',
  };
}

function DashboardScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const crashes = useSyncExternalStore(subscribeCrashLog, getCrashLog, getCrashLog);

  const load = useCallback(async () => {
    try {
      // The trend header names the selected suite, which may be a custom one.
      if (!useSuites.getState().loaded) await useSuites.getState().load();
      const [suites, metrics, recentRuns] = await Promise.all([
        // Read deeper than we chart: the results are filtered to one suite below.
        listSuiteResults(SUITES_CHARTED * 4),
        listRunMetrics(),
        listRuns({ limit: RUNS_SCANNED_FOR_ERRORS }),
      ]);
      setData({ suites: [...suites].reverse(), metrics, recentRuns });
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      tintColor={theme.accent}
      colors={[theme.accent]}
      onRefresh={() => {
        setRefreshing(true);
        void load().finally(() => setRefreshing(false));
      }}
    />
  );

  // Suite figures describe one suite at a time — the one selected on Evals.
  // Averaging a 20-case golden run with a 3-case smoke suite into one trend
  // line would describe neither.
  const suiteId = useSettings((state) => state.suiteId);
  const custom = useSuites((state) => state.custom);
  const suiteName = selectedSuite(custom, suiteId).name;
  const suites = (data?.suites ?? []).filter((suite) => suite.suiteId === suiteId).slice(-SUITES_CHARTED);
  const metrics = data?.metrics ?? [];
  const recentRuns = data?.recentRuns ?? [];

  // -- suites ---------------------------------------------------------------
  const latest = suites.at(-1);
  const passRates = suites.map((suite) => suite.passRate);
  const costs = suites.map((suite) => suite.meanCostUsd);
  // Only suites that actually ran under chaos have a resilience score. Plotting
  // the others as 0 would draw a cliff every time someone ran a clean suite.
  const chaosSuites = suites.filter((suite) => suite.resilienceScore !== null);
  const resilience = chaosSuites.map((suite) => suite.resilienceScore ?? 0);
  const latestChaos = chaosSuites.at(-1);
  const passDelta = pointsDelta(passRates);

  // -- agent runs -----------------------------------------------------------
  const finished = metrics.filter(
    (metric) => metric.status === 'ok' || metric.status === 'failed' || metric.status === 'aborted',
  );
  const okCount = finished.filter((metric) => metric.status === 'ok').length;
  const runDurations = finished.map((metric) => metric.durationMs);
  // No agent runs yet: fall back to the repetitions of the latest suite, so the
  // latency panel is not blank for someone who has only used Evals.
  const durations =
    runDurations.length > 0
      ? runDurations
      : (latest?.cases.flatMap((entry) => entry.runs.map((run) => run.durationMs)) ?? []);
  const durationSource =
    runDurations.length > 0
      ? `${plural(runDurations.length, 'agent run')}`
      : latest
        ? `${plural(durations.length, 'repetition')} of the latest suite`
        : '';

  const latencyData: BarDatum[] = durations.length
    ? [50, 90, 95, 99].map((p) => ({ label: `p${p}`, value: percentile(durations, p) }))
    : [];

  // -- error taxonomy -------------------------------------------------------
  const errorCounts = emptyErrorCounts();
  for (const run of recentRuns) {
    for (const span of run.spans) {
      if (span.error) errorCounts[span.error.taxonomy] += 1;
    }
  }
  for (const suite of suites) {
    for (const errorClass of ERROR_CLASSES) {
      errorCounts[errorClass] += suite.errorCounts?.[errorClass] ?? 0;
    }
  }
  const totalErrors = ERROR_CLASSES.reduce((sum, errorClass) => sum + errorCounts[errorClass], 0);
  const unknownRate = totalErrors > 0 ? errorCounts.unknown / totalErrors : 0;
  const taxonomyData: BarDatum[] = (Object.entries(errorCounts) as [ErrorClass, number][]).map(
    ([errorClass, count]) => ({
      label: ERROR_LABELS[errorClass],
      value: count,
      color: taxonomyColor(errorClass, theme),
      hint: totalErrors > 0 && count > 0 ? formatPercent(count / totalErrors) : undefined,
    }),
  );

  // -- failing cases --------------------------------------------------------
  const caseFailures = new Map<string, number>();
  for (const suite of suites) {
    for (const entry of suite.cases) {
      if (entry.verdict !== 'PASS') {
        caseFailures.set(entry.caseId, (caseFailures.get(entry.caseId) ?? 0) + 1);
      }
    }
  }
  const topFailing: BarDatum[] = [...caseFailures.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([caseId, count]) => ({
      label: caseId,
      value: count,
      color: theme.danger,
      hint: `Not green in ${count} of ${plural(suites.length, 'suite run')}`,
    }));

  const hasAnyData = suites.length > 0 || metrics.length > 0;

  return (
    <Screen refreshControl={refreshControl}>
      <ScreenHeader
        title="Dashboard"
        sub="Reliability over time, from the history stored on this device."
      />

      {loadError ? (
        <Note
          tone="danger"
          title="Could not load history"
          action={<Button label="Try again" variant="secondary" size="sm" onPress={() => void load()} />}>
          {loadError}
        </Note>
      ) : null}

      {data && !hasAnyData ? (
        <EmptyState
          icon="stats-chart-outline"
          title="Nothing to chart yet"
          body="Run the golden suite a couple of times, or run the agent, and the trends appear here."
          action={
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <Button
                label="Run evals"
                icon="checkmark-done-outline"
                onPress={() => router.push('/evals')}
              />
              <Button
                label="Run agent"
                variant="secondary"
                icon="chatbubbles-outline"
                onPress={() => router.push('/')}
              />
            </View>
          }
        />
      ) : null}

      {hasAnyData ? (
        <>
          <StatRow>
            <StatTile
              label="Pass rate"
              value={latest ? formatPercent(latest.passRate) : '—'}
              hint={latest ? 'latest suite' : 'no suite yet'}
              tone={
                latest ? (latest.passRate >= 0.95 ? theme.success : theme.danger) : theme.textFaint
              }
            />
            <StatTile
              label="Resilience"
              value={latestChaos ? formatPercent(latestChaos.resilienceScore ?? 0) : '—'}
              hint={latestChaos ? `under ${latestChaos.chaosProfileId}` : 'no chaos suite yet'}
              tone={
                latestChaos
                  ? (latestChaos.resilienceScore ?? 0) >= 0.8
                    ? theme.success
                    : theme.danger
                  : theme.textFaint
              }
            />
          </StatRow>
          <StatRow style={{ marginTop: space.sm }}>
            <StatTile
              label="Agent runs"
              value={String(metrics.length)}
              hint={
                finished.length > 0
                  ? `${formatPercent(okCount / finished.length)} ended OK`
                  : 'none finished yet'
              }
            />
            <StatTile
              label="Flake rate"
              value={latest ? formatPercent(latest.flakeRate) : '—'}
              hint={latest ? 'latest suite' : 'no suite yet'}
              tone={latest && latest.flakeRate > 0 ? theme.warning : undefined}
            />
          </StatRow>

          <SectionHeader caption={suites.length ? `${suiteName} · last ${plural(suites.length, 'run')}` : suiteName}>
            Trends
          </SectionHeader>
          <Card style={{ gap: space.lg }}>
            <TrendBlock
              label="Pass rate"
              value={latest ? formatPercent(latest.passRate, 1) : '—'}
              delta={passDelta}
              goodDirection="up">
              <TrendLine
                values={passRates}
                max={1}
                color={theme.success}
                formatValue={(value) => formatPercent(value)}
                accessibilityLabel="Pass rate trend"
              />
            </TrendBlock>

            <TrendBlock
              label="Resilience under chaos"
              value={latestChaos ? formatPercent(latestChaos.resilienceScore ?? 0, 1) : '—'}
              delta={pointsDelta(resilience)}
              goodDirection="up">
              <TrendLine
                values={resilience}
                max={1}
                color={theme.accent}
                formatValue={(value) => formatPercent(value)}
                emptyLabel="Run the suite with a chaos profile on to measure resilience."
                accessibilityLabel="Resilience trend"
              />
            </TrendBlock>

            <TrendBlock
              label="Mean cost per run"
              value={latest ? formatUsd(latest.meanCostUsd) : '—'}
              delta={null}
              goodDirection="down">
              <TrendLine
                values={costs}
                color={theme.info}
                formatValue={formatUsd}
                accessibilityLabel="Cost per run trend"
              />
            </TrendBlock>
          </Card>

          <SectionHeader caption={durationSource || undefined}>Latency</SectionHeader>
          <Card>
            <BarList
              data={latencyData}
              ranked={false}
              formatValue={formatDuration}
              emptyLabel="No finished runs yet."
            />
          </Card>

          <SectionHeader caption={totalErrors ? plural(totalErrors, 'error') : undefined}>
            Error classes
          </SectionHeader>
          <Card>
            {unknownRate > 0.05 ? (
              <View style={{ marginBottom: space.md }}>
                <Note tone="warn" title={`${formatPercent(unknownRate)} of errors are unclassified`}>
                  Above 5% means the taxonomy is incomplete: an error with no class has no recovery
                  policy.
                </Note>
              </View>
            ) : null}
            <BarList data={taxonomyData} emptyLabel="No errors recorded." />
            {totalErrors > 0 ? (
              <Text style={[type.caption, { color: theme.textFaint, marginTop: space.md }]}>
                Every classified error span in the last {RUNS_SCANNED_FOR_ERRORS} agent runs and{' '}
                {plural(suites.length, 'suite run')} — including the ones the agent recovered from.
              </Text>
            ) : null}
          </Card>

          <SectionHeader>Top failing cases</SectionHeader>
          <Card>
            <BarList
              data={topFailing}
              emptyLabel={
                suites.length > 0
                  ? 'Every case has been green in every stored suite run.'
                  : 'Run the golden suite to see which cases fail most often.'
              }
            />
          </Card>
        </>
      ) : null}

      <CrashLog crashes={crashes} />
    </Screen>
  );
}

function TrendBlock({
  label,
  value,
  delta,
  goodDirection,
  children,
}: {
  label: string;
  value: string;
  delta: ReturnType<typeof pointsDelta>;
  goodDirection: 'up' | 'down';
  children: ReactNode;
}) {
  const theme = useTheme();
  const deltaColor =
    !delta || delta.direction === 'flat'
      ? theme.textFaint
      : delta.direction === goodDirection
        ? theme.success
        : theme.danger;

  return (
    <View style={{ gap: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm }}>
        <Text style={[type.label, { color: theme.textMuted, flex: 1 }]}>{label}</Text>
        {delta ? (
          <Text style={[type.caption, { color: deltaColor, fontVariant: ['tabular-nums'] }]}>
            {delta.text}
          </Text>
        ) : null}
        <Text style={[type.label, { color: theme.text, fontVariant: ['tabular-nums'] }]}>
          {value}
        </Text>
      </View>
      {children}
    </View>
  );
}

/**
 * Crashes are shown in-app because on a physical device there is nowhere else
 * to see them. Each entry links to the run that was in flight, when there was
 * one.
 */
function CrashLog({ crashes }: { crashes: CrashEntry[] }) {
  const theme = useTheme();
  const router = useRouter();

  const clear = async () => {
    const ok = await confirm({
      title: 'Clear the crash log?',
      message: 'The recorded crashes will be deleted from this device.',
      confirmLabel: 'Clear',
      destructive: true,
    });
    if (!ok) return;
    clearCrashLog();
    toast('Crash log cleared', 'info');
  };

  return (
    <>
      <SectionHeader
        caption={crashes.length ? plural(crashes.length, 'entry', 'entries') : undefined}
        action={
          crashes.length ? (
            <Button label="Clear" variant="ghost" size="sm" onPress={() => void clear()} />
          ) : undefined
        }>
        Crash log
      </SectionHeader>
      <Card>
        {crashes.length === 0 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Ionicons name="shield-checkmark-outline" size={18} color={theme.success} />
            <Text style={[type.caption, { color: theme.textMuted, flex: 1 }]}>
              No crashes recorded on this device.
            </Text>
          </View>
        ) : (
          crashes.map((crash, index) => (
            <View key={`${crash.at}-${index}`}>
              {index > 0 ? <Divider /> : null}
              <View style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.md }}>
                  <Text style={[type.label, { color: theme.danger, flexShrink: 1 }]} numberOfLines={1}>
                    {crash.label}
                  </Text>
                  <Text style={[type.caption, { color: theme.textFaint }]}>
                    {formatWhen(crash.at)}
                  </Text>
                </View>
                <Text selectable style={[type.caption, { color: theme.textMuted }]}>
                  {crash.message}
                </Text>
                {crash.runId ? (
                  <Button
                    label="Open the run in flight"
                    variant="ghost"
                    size="sm"
                    icon="open-outline"
                    onPress={() => router.push(`/trace/${crash.runId}`)}
                    style={{ alignSelf: 'flex-start' }}
                  />
                ) : null}
                {crash.stack ? (
                  <Collapsible title="Stack">
                    <Text selectable style={[type.mono, { color: theme.textMuted }]}>
                      {crash.stack.trim()}
                    </Text>
                  </Collapsible>
                ) : null}
              </View>
            </View>
          ))
        )}
      </Card>
      <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
        Stored on this device only. No remote crash reporting is connected.
      </Text>
    </>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Dashboard">
      <DashboardScreen />
    </ErrorBoundary>
  );
}
