/**
 * Eval harness screen (PRD FR-4.1 - FR-4.7).
 *
 * The screen is arranged around one claim: a suite that runs each case once is
 * theatre. Repetitions are a first-class control, FLAKY is a first-class
 * verdict shown in amber, and regressions against the baseline sort to the top
 * in red — because the only result anyone needs to act on is the one that got
 * worse.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  Chip,
  ChipScroller,
  Divider,
  EmptyState,
  KeyValue,
  ListRow,
  Note,
  ProgressBar,
  Screen,
  ScreenHeader,
  SectionHeader,
  SegmentedControl,
  StatRow,
  StatTile,
  StatusDot,
} from '@/components/ui/primitives';
import { space, tint, type, useTheme, verdictColor } from '@/constants/design';
import { sortByDiffSeverity } from '@/core/evals/baseline';
import { formatDuration, formatPercent, formatWhen, plural, truncate } from '@/core/format';
import { formatCost } from '@/core/pricing';
import type { CaseResult, DiffVerdict, EvalCase } from '@/core/types';
import { useEvals } from '@/state/evals';
import { REPETITION_OPTIONS, useChaosProfile, useSettings } from '@/state/settings';
import { isBuiltIn, selectedSuite, useSuites } from '@/state/suites';


type CaseFilter = 'all' | 'attention' | 'flaky' | 'regressed';

function EvalsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const {
    isRunning,
    progress,
    result: lastResult,
    resultIsPartial,
    baseline,
    lastError,
    runSuite: runSelectedSuite,
    cancel,
    loadBaseline,
    promoteToBaseline,
    dropBaseline,
    markdown,
  } = useEvals();
  const { repetitions, useMockModel, suiteId, set } = useSettings();
  const [caseFilter, setCaseFilter] = useState<CaseFilter>('all');

  // Subscribing to `custom` re-renders when a suite is edited elsewhere.
  const custom = useSuites((state) => state.custom);
  const loadSuites = useSuites((state) => state.load);
  const suitesLoaded = useSuites((state) => state.loaded);
  const suite = selectedSuite(custom, suiteId);
  const casesById = useMemo(
    () => new Map<string, EvalCase>(suite.cases.map((evalCase) => [evalCase.id, evalCase])),
    [suite],
  );
  const tagCount = new Set(suite.cases.flatMap((evalCase) => evalCase.tags)).size;

  // The last result is shown only while its own suite is selected: switching
  // suites must not leave another suite's verdicts on screen.
  const result = lastResult && lastResult.suiteId === suite.id ? lastResult : null;

  useFocusEffect(
    useCallback(() => {
      loadSuites().catch(() => {});
    }, [loadSuites]),
  );

  useEffect(() => {
    // Only once the suites are loaded, so the id is the suite on screen.
    if (suitesLoaded) loadBaseline(suite.id).catch(() => {});
  }, [loadBaseline, suite.id, suitesLoaded]);

  const chaosProfile = useChaosProfile();
  const totalRuns = suite.cases.length * repetitions;

  const ordered = useMemo(
    () => (result ? sortByDiffSeverity(result.cases, result.baselineDiff) : []),
    [result],
  );

  const regressedIds = useMemo(
    () =>
      new Set(
        result?.baselineDiff
          ? Object.entries(result.baselineDiff)
              .filter(([, verdict]) => verdict === 'REGRESSED')
              .map(([caseId]) => caseId)
          : [],
      ),
    [result],
  );

  const counts = useMemo(
    () => ({
      all: ordered.length,
      attention: ordered.filter((entry) => entry.verdict !== 'PASS').length,
      flaky: ordered.filter((entry) => entry.verdict === 'FLAKY').length,
      regressed: regressedIds.size,
    }),
    [ordered, regressedIds],
  );

  const visibleCases = ordered.filter((entry) => {
    if (caseFilter === 'attention') return entry.verdict !== 'PASS';
    if (caseFilter === 'flaky') return entry.verdict === 'FLAKY';
    if (caseFilter === 'regressed') return regressedIds.has(entry.caseId);
    return true;
  });

  const runSuite = useCallback(async () => {
    setCaseFilter('all');
    const outcome = await runSelectedSuite();
    if (outcome === 'stopped') toast('Suite stopped before any case finished', 'info');
    if (outcome === 'partial') toast('Suite stopped — showing the cases that finished', 'info');
  }, [runSelectedSuite]);

  const copyReport = useCallback(async () => {
    const text = markdown();
    if (!text) return;
    await Clipboard.setStringAsync(text);
    toast('Markdown report copied — paste it into a pull request');
  }, [markdown]);

  const saveBaseline = useCallback(async () => {
    if (baseline) {
      const ok = await confirm({
        title: 'Replace the baseline?',
        message:
          'Future runs will be compared against this result instead. Cases that are failing or flaky now will stop counting as regressions.',
        confirmLabel: 'Replace',
      });
      if (!ok) return;
    }
    if (await promoteToBaseline()) toast('Saved as the baseline');
  }, [baseline, promoteToBaseline]);

  const removeBaseline = useCallback(async () => {
    const ok = await confirm({
      title: 'Drop the baseline?',
      message: 'Until a new one is saved, no run can be flagged as a regression.',
      confirmLabel: 'Drop baseline',
      destructive: true,
    });
    if (!ok) return;
    await dropBaseline(suite.id);
    toast('Baseline dropped', 'info');
  }, [dropBaseline, suite.id]);

  // Shown under the result once there is one (that is where "save this as the
  // baseline" belongs), and on its own before the first run.
  const baselineCard = (
    <Card style={{ marginTop: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Ionicons
          name={baseline ? 'bookmark' : 'bookmark-outline'}
          size={20}
          color={baseline ? theme.accent : theme.textFaint}
        />
        <View style={{ flex: 1 }}>
          <Text style={[type.label, { color: theme.text }]}>Baseline</Text>
          <Text style={[type.caption, { color: theme.textMuted, marginTop: 2 }]}>
            {baseline
              ? `${formatPercent(baseline.passRate)} pass · ${plural(baseline.cases.length, 'case')} · saved from the run of ${formatWhen(baseline.startedAt)}`
              : 'None recorded. Without one there is nothing to regress against.'}
          </Text>
        </View>
      </View>
      {(result && !resultIsPartial) || baseline ? (
        <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
          {result && !resultIsPartial ? (
            <Button
              label={baseline ? 'Replace with this result' : 'Save as baseline'}
              variant="secondary"
              size="sm"
              icon="bookmark-outline"
              onPress={() => void saveBaseline()}
              style={{ flex: 1 }}
            />
          ) : null}
          {baseline ? (
            <Button
              label="Drop"
              variant="danger"
              size="sm"
              onPress={() => void removeBaseline()}
            />
          ) : null}
        </View>
      ) : null}
    </Card>
  );

  return (
    <Screen>
      <ScreenHeader
        title="Evals"
        sub="Cases scored on what the agent did — not on how it worded the answer."
      />

      <Card style={{ marginBottom: space.md }}>
        <ListRow
          icon="albums-outline"
          title={suite.name}
          subtitle={`${plural(suite.cases.length, 'case')} across ${plural(tagCount, 'tag')}${isBuiltIn(suite.id) ? ' · built in' : ''}`}
          onPress={() => router.push('/suites')}
          right={
            <Text style={[type.label, { color: theme.accent }]}>{isRunning ? '' : 'Change'}</Text>
          }
        />
        <Button
          label={isBuiltIn(suite.id) ? 'View cases' : 'Edit cases'}
          icon={isBuiltIn(suite.id) ? 'list-outline' : 'create-outline'}
          variant="secondary"
          size="sm"
          disabled={isRunning}
          onPress={() => router.push({ pathname: '/suite/[id]', params: { id: suite.id } })}
          style={{ marginTop: space.sm }}
          testID="edit-suite"
        />
      </Card>

      <Card>
        <Text style={[type.overline, { color: theme.textMuted, marginBottom: space.sm }]}>
          Repetitions per case
        </Text>
        <SegmentedControl
          accessibilityLabel="Repetitions per case"
          options={REPETITION_OPTIONS.map((option) => ({ label: `${option}×`, value: option }))}
          value={repetitions}
          onChange={(value) => set('repetitions', value)}
          disabled={isRunning}
        />
        <Text style={[type.caption, { color: theme.textMuted, marginTop: space.sm }]}>
          {repetitions === 1
            ? 'One repetition cannot detect flakiness: a case that fails one time in three will usually look like a pass.'
            : `${totalRuns} runs in total. A case that neither always passes nor always fails is reported as FLAKY.`}
        </Text>

        <Divider />

        <ListRow
          icon="flash-outline"
          title="Fault injection"
          subtitle={
            chaosProfile
              ? `${chaosProfile.name} — this run will report a resilience score.`
              : 'Off. Pick a profile in Chaos to measure resilience.'
          }
          onPress={() => router.push('/chaos')}
          right={
            <Badge
              label={chaosProfile ? 'On' : 'Off'}
              color={chaosProfile ? theme.danger : theme.textFaint}
            />
          }
        />

        <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
          <Button
            label={isRunning ? 'Running…' : 'Run suite'}
            icon={isRunning ? undefined : 'play'}
            onPress={() => void runSuite()}
            loading={isRunning}
            style={{ flex: 1 }}
          />
          {isRunning ? (
            <Button
              label="Stop"
              icon="stop"
              variant="danger"
              onPress={cancel}
              style={{ minWidth: 104 }}
            />
          ) : null}
        </View>

        {isRunning ? (
          <View style={{ marginTop: space.md, gap: space.xs }}>
            <Text
              accessibilityLiveRegion="polite"
              style={[type.caption, { color: theme.textMuted, fontVariant: ['tabular-nums'] }]}>
              {progress
                ? `${progress.caseId} · run ${progress.completedRuns + 1} of ${progress.totalRuns}`
                : 'Starting…'}
            </Text>
            <ProgressBar
              label="Suite progress"
              value={progress ? progress.completedRuns / progress.totalRuns : 0}
            />
          </View>
        ) : null}

        {!useMockModel && !isRunning ? (
          <Note tone="warn">
            A live model is selected, so this suite makes {totalRuns}+ billed API calls. Tools still
            use fixtures, so the result measures the model rather than the weather.
          </Note>
        ) : null}
      </Card>

      {lastError ? (
        <Note tone="danger" title="The suite could not run">
          {lastError}
        </Note>
      ) : null}

      {!result && !isRunning ? (
        <EmptyState
          icon="checkmark-done-outline"
          title="No result yet"
          body="Run the suite to see which cases pass, which fail, and which only pass some of the time."
        />
      ) : null}

      {!result ? baselineCard : null}

      {result ? (
        <>
          <SectionHeader caption={formatWhen(result.startedAt)}>Result</SectionHeader>

          {resultIsPartial ? (
            <Note tone="warn" title="Stopped early — partial result">
              {plural(result.cases.length, 'case')} of {suite.cases.length} finished. A
              partial result is not saved to history and cannot become the baseline.
            </Note>
          ) : regressedIds.size > 0 ? (
            <Card
              style={{
                borderColor: theme.danger,
                borderWidth: 1,
                backgroundColor: tint(theme.danger, 0.08),
              }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <Ionicons name="trending-down" size={20} color={theme.danger} />
                <Text style={[type.heading, { color: theme.danger, flex: 1 }]}>
                  {plural(regressedIds.size, 'regression')} vs. baseline
                </Text>
              </View>
              <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xs }]}>
                {[...regressedIds].join(', ')} — green in the baseline, not green now.
              </Text>
            </Card>
          ) : baseline ? (
            <Note tone="success" title="No regressions vs. baseline">
              Every case that was green in the baseline is still green.
            </Note>
          ) : null}

          <StatRow style={{ marginTop: space.sm }}>
            <StatTile
              label="Pass rate"
              value={formatPercent(result.passRate, 1)}
              tone={result.passRate === 1 ? theme.success : theme.warning}
            />
            <StatTile
              label="Flake rate"
              value={formatPercent(result.flakeRate, 1)}
              tone={result.flakeRate > 0 ? theme.warning : theme.textMuted}
            />
            {result.resilienceScore !== null ? (
              <StatTile
                label="Resilience"
                value={formatPercent(result.resilienceScore, 1)}
                hint="under chaos"
                emphasis
                tone={result.resilienceScore >= 0.8 ? theme.success : theme.danger}
              />
            ) : null}
          </StatRow>

          <Card style={{ marginTop: space.sm, paddingVertical: space.sm }}>
            <KeyValue label="p50 latency" value={formatDuration(result.p50Ms)} />
            <KeyValue label="p95 latency" value={formatDuration(result.p95Ms)} />
            <KeyValue label="Mean cost per run" value={formatCost(result.meanCostUsd, result.unpriced)} />
            <KeyValue label="Total cost" value={formatCost(result.totalCostUsd, result.unpriced)} />
            {result.judgeCostUsd !== undefined ? (
              <KeyValue
                label="Judge cost (separate)"
                value={formatCost(result.judgeCostUsd, result.judgeUnpriced)}
              />
            ) : null}
          </Card>

          {baselineCard}

          <SectionHeader caption={`${visibleCases.length} of ${ordered.length}`}>Cases</SectionHeader>
          <ChipScroller>
            <Chip
              label="All"
              count={counts.all}
              selected={caseFilter === 'all'}
              onPress={() => setCaseFilter('all')}
            />
            <Chip
              label="Not passing"
              count={counts.attention}
              selected={caseFilter === 'attention'}
              onPress={() => setCaseFilter('attention')}
              color={theme.danger}
            />
            <Chip
              label="Flaky"
              count={counts.flaky}
              selected={caseFilter === 'flaky'}
              onPress={() => setCaseFilter('flaky')}
              color={theme.warning}
            />
            {baseline ? (
              <Chip
                label="Regressed"
                count={counts.regressed}
                selected={caseFilter === 'regressed'}
                onPress={() => setCaseFilter('regressed')}
                color={theme.danger}
              />
            ) : null}
          </ChipScroller>

          <View style={{ marginTop: space.sm }}>
            {visibleCases.length === 0 ? (
              <Text
                style={[
                  type.caption,
                  { color: theme.textFaint, paddingVertical: space.lg, textAlign: 'center' },
                ]}>
                No cases match this filter.
              </Text>
            ) : (
              visibleCases.map((entry) => (
                <CaseRow
                  key={entry.caseId}
                  result={entry}
                  evalCase={casesById.get(entry.caseId)}
                  diff={result.baselineDiff?.[entry.caseId]}
                />
              ))
            )}
          </View>

          <SectionHeader>Report</SectionHeader>
          <Button
            label="Copy Markdown report"
            icon="copy-outline"
            variant="secondary"
            onPress={() => void copyReport()}
          />
        </>
      ) : null}
    </Screen>
  );
}

function CaseRow({
  result,
  diff,
  evalCase,
}: {
  result: CaseResult;
  diff?: DiffVerdict;
  evalCase?: EvalCase;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);

  const isRegression = diff === 'REGRESSED';
  const isFixed = diff === 'FIXED';
  const label = isRegression ? 'REGRESSED' : isFixed ? 'FIXED' : result.verdict;
  const color = isRegression ? theme.danger : verdictColor(result.verdict, theme);
  const title = evalCase ? truncate(evalCase.input, 90) : result.caseId;

  return (
    <Card
      onPress={() => setExpanded((value) => !value)}
      accessibilityLabel={`${result.caseId}, ${label}, passed ${result.passCount} of ${result.repetitions}. ${title}`}
      accessibilityHint={expanded ? 'Collapses the details' : 'Expands the details'}
      style={{
        marginBottom: space.sm,
        padding: space.md,
        borderColor: isRegression ? theme.danger : theme.border,
        borderWidth: isRegression ? 1 : undefined,
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={[type.body, { color: theme.text }]} numberOfLines={expanded ? undefined : 2}>
            {expanded && evalCase ? truncate(evalCase.input, 400) : title}
          </Text>
          <Text style={[type.caption, { color: theme.textFaint }]}>
            {result.caseId}
            {result.tags.length > 0 ? ` · ${result.tags.join(' · ')}` : ''}
          </Text>
        </View>
        <Badge label={label} color={color} />
      </View>

      {/* One dot per repetition: the pass ratio as a shape, not a fraction. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.sm }}>
        {result.assertionResults.length > 0
          ? result.assertionResults.map((repetition, index) => (
              <StatusDot
                key={index}
                size={9}
                color={
                  repetition.every((assertion) => assertion.pass) ? theme.success : theme.danger
                }
              />
            ))
          : null}
        <Text style={[type.caption, { color: theme.textMuted, fontVariant: ['tabular-nums'] }]}>
          {result.passCount}/{result.repetitions} passed
        </Text>
        <View style={{ flex: 1 }} />
        <Ionicons
          name={expanded ? 'chevron-up' : 'chevron-down'}
          size={16}
          color={theme.textFaint}
        />
      </View>

      {result.failedAssertions.length > 0 ? (
        <Text
          selectable={expanded}
          style={[type.caption, { color: theme.danger, marginTop: space.sm }]}
          numberOfLines={expanded ? undefined : 2}>
          {expanded ? result.failedAssertions.join('\n') : result.failedAssertions[0]}
        </Text>
      ) : null}

      {expanded && result.verdict === 'FLAKY' ? (
        <Note tone="warn">
          Passed {result.passCount} of {result.repetitions} times. Run once, this case would have
          looked green {formatPercent(result.passCount / result.repetitions)} of the time.
        </Note>
      ) : null}

      {expanded && result.runs.length > 0 ? (
        <>
          <Divider />
          {result.runs.map((run, index) => (
            <KeyValue
              key={run.id}
              label={`Run ${index + 1}`}
              value={`${run.status} · ${formatDuration(run.durationMs)} · ${formatCost(run.totalCostUsd, run.unpriced)}`}
              color={run.status === 'ok' ? theme.textMuted : theme.danger}
            />
          ))}
        </>
      ) : null}
    </Card>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Evals">
      <EvalsScreen />
    </ErrorBoundary>
  );
}
