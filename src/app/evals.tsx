/**
 * Eval harness screen (PRD FR-4.1 - FR-4.7).
 *
 * The screen is arranged around one claim: a suite that runs each case once is
 * theatre. Repetitions are a first-class control, FLAKY is a first-class
 * verdict shown in amber, and regressions against the baseline sort to the top
 * in red — because the only result anyone needs to act on is the one that got
 * worse.
 */

import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import {
  Badge,
  Button,
  Card,
  Chip,
  ChipRow,
  Divider,
  KeyValue,
  Note,
  Screen,
  SectionHeader,
  StatRow,
  StatTile,
  Title,
} from '@/components/ui/primitives';
import { space, type, useTheme, verdictColor } from '@/constants/design';
import { formatUsd } from '@/core/pricing';
import { sortByDiffSeverity } from '@/core/evals/baseline';
import { percent } from '@/core/evals/report';
import { GOLDEN_SUITE } from '@/core/evals/suites/golden';
import { findProfile } from '@/core/chaos/engine';
import type { CaseResult, DiffVerdict } from '@/core/types';
import { useEvals } from '@/state/evals';
import { useSettings } from '@/state/settings';

const REPETITION_OPTIONS = [1, 3, 5];

function EvalsScreen() {
  const theme = useTheme();
  const {
    isRunning,
    progress,
    result,
    baseline,
    lastError,
    runGolden,
    cancel,
    loadBaseline,
    promoteToBaseline,
    dropBaseline,
    markdown,
  } = useEvals();
  const { repetitions, chaosProfileId, set } = useSettings();

  useFocusEffect(
    useCallback(() => {
      void loadBaseline();
    }, [loadBaseline]),
  );

  const chaosProfile = findProfile(chaosProfileId);

  const ordered = useMemo(
    () => (result ? sortByDiffSeverity(result.cases, result.baselineDiff) : []),
    [result],
  );

  const regressions = useMemo(
    () =>
      result?.baselineDiff
        ? Object.entries(result.baselineDiff).filter(([, verdict]) => verdict === 'REGRESSED')
        : [],
    [result],
  );

  const copyReport = useCallback(async () => {
    const text = markdown();
    if (!text) return;
    await Clipboard.setStringAsync(text);
    Alert.alert('Copied', 'Markdown report copied — paste it straight into a pull request.');
  }, [markdown]);

  return (
    <Screen>
      <Title sub={`${GOLDEN_SUITE.cases.length} golden cases across 5 tags.`}>Evals</Title>

      <Card>
        <Text style={[type.label, { color: theme.textMuted }]}>Repetitions per case</Text>
        <ChipRow>
          {REPETITION_OPTIONS.map((option) => (
            <Chip
              key={option}
              label={`${option}×`}
              selected={repetitions === option}
              onPress={() => set('repetitions', option)}
            />
          ))}
        </ChipRow>
        <Note>
          {repetitions === 1
            ? 'One repetition cannot detect flakiness — a case either passes or fails, with no way to see the 1-in-3 failure.'
            : `Each case runs ${repetitions} times. A case that neither always passes nor always fails is reported FLAKY.`}
        </Note>

        {chaosProfile ? (
          <Note tone="warn">
            Chaos profile “{chaosProfile.name}” is active, so this run reports a resilience score.
          </Note>
        ) : null}

        <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
          <Button
            label={isRunning ? 'Running…' : 'Run golden suite'}
            onPress={() => void runGolden()}
            loading={isRunning}
            style={{ flex: 1 }}
          />
          {isRunning ? (
            <Button label="Stop" variant="danger" onPress={cancel} style={{ width: 92 }} />
          ) : null}
        </View>

        {progress ? (
          <View style={{ marginTop: space.md }}>
            <Text style={[type.caption, { color: theme.textMuted }]}>
              {progress.caseId} · run {progress.completedRuns + 1} of {progress.totalRuns}
            </Text>
            <View
              style={{
                height: 5,
                borderRadius: 3,
                backgroundColor: theme.surfaceAlt,
                marginTop: space.xs,
                overflow: 'hidden',
              }}>
              <View
                style={{
                  width: `${(progress.completedRuns / progress.totalRuns) * 100}%`,
                  height: '100%',
                  backgroundColor: theme.accent,
                }}
              />
            </View>
          </View>
        ) : null}
      </Card>

      {lastError ? <Note tone="warn">{lastError}</Note> : null}

      <Card style={{ marginTop: space.md }}>
        <KeyValue
          label="Baseline"
          value={
            baseline
              ? `${percent(baseline.passRate)} pass · ${new Date(baseline.startedAt).toLocaleDateString()}`
              : 'none recorded'
          }
          color={baseline ? theme.text : theme.textFaint}
        />
        {!baseline ? (
          <Note>
            Without a baseline there is nothing to regress against. Run the suite, then save it as
            the baseline.
          </Note>
        ) : null}
      </Card>

      {result ? (
        <>
          <SectionHeader>Result</SectionHeader>

          {regressions.length > 0 ? (
            <Card
              style={{
                borderColor: theme.danger,
                borderWidth: 1,
                backgroundColor: `${theme.danger}12`,
              }}>
              <Text style={[type.heading, { color: theme.danger }]}>
                {regressions.length} regression{regressions.length === 1 ? '' : 's'} vs. baseline
              </Text>
              <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xs }]}>
                {regressions.map(([caseId]) => caseId).join(', ')} — these were green before this
                change.
              </Text>
            </Card>
          ) : baseline ? (
            <Card style={{ borderColor: theme.success, borderWidth: 1 }}>
              <Text style={[type.label, { color: theme.success }]}>
                No regressions vs. baseline
              </Text>
            </Card>
          ) : null}

          <StatRow>
            <StatTile
              label="Pass rate"
              value={percent(result.passRate)}
              tone={result.passRate === 1 ? theme.success : theme.warning}
            />
            <StatTile
              label="Flake rate"
              value={percent(result.flakeRate)}
              tone={result.flakeRate > 0 ? theme.warning : theme.textMuted}
            />
            {result.resilienceScore !== null ? (
              <StatTile
                label="Resilience"
                value={percent(result.resilienceScore)}
                hint="under chaos"
                emphasis
                tone={result.resilienceScore >= 0.8 ? theme.success : theme.danger}
              />
            ) : null}
          </StatRow>

          <StatRow>
            <StatTile label="p50" value={`${Math.round(result.p50Ms)}ms`} />
            <StatTile label="p95" value={`${Math.round(result.p95Ms)}ms`} />
            <StatTile label="Mean cost" value={formatUsd(result.meanCostUsd)} />
            <StatTile label="Total" value={formatUsd(result.totalCostUsd)} />
          </StatRow>

          <SectionHeader>Cases</SectionHeader>
          {ordered.map((entry) => (
            <CaseRow
              key={entry.caseId}
              result={entry}
              diff={result.baselineDiff?.[entry.caseId]}
            />
          ))}

          <SectionHeader>Report</SectionHeader>
          <View style={{ gap: space.sm }}>
            <Button label="Copy Markdown report" variant="secondary" onPress={copyReport} />
            <Button label="Save as baseline" onPress={() => void promoteToBaseline()} />
            {baseline ? (
              <Button label="Drop baseline" variant="danger" onPress={() => void dropBaseline()} />
            ) : null}
          </View>
        </>
      ) : null}
    </Screen>
  );
}

function CaseRow({ result, diff }: { result: CaseResult; diff?: DiffVerdict }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);

  const isRegression = diff === 'REGRESSED';
  const label = isRegression ? 'REGRESSED' : result.verdict;
  const color = isRegression ? theme.danger : verdictColor(result.verdict, theme);

  return (
    <Card
      onPress={() => setExpanded((value) => !value)}
      style={{
        marginBottom: space.sm,
        padding: space.md,
        borderColor: isRegression ? theme.danger : theme.border,
        borderWidth: isRegression ? 1 : undefined,
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: color,
          }}
        />
        <Text style={[type.label, { color: theme.text, flex: 1 }]}>{result.caseId}</Text>
        <Text style={[type.caption, { color: theme.textFaint }]}>
          {result.passCount}/{result.repetitions}
        </Text>
        <Badge label={label} color={color} />
      </View>

      {result.tags.length > 0 ? (
        <Text style={[type.caption, { color: theme.textFaint, marginTop: 3 }]}>
          {result.tags.join(' · ')}
        </Text>
      ) : null}

      {result.failedAssertions.length > 0 ? (
        <Text
          style={[type.caption, { color: theme.danger, marginTop: space.xs }]}
          numberOfLines={expanded ? undefined : 2}>
          {expanded
            ? result.failedAssertions.join('\n')
            : result.failedAssertions[0]}
        </Text>
      ) : null}

      {expanded && result.verdict === 'FLAKY' ? (
        <Note tone="warn">
          This case passed {result.passCount} of {result.repetitions} times. Running it once would
          have shown a pass {Math.round((result.passCount / result.repetitions) * 100)}% of the time.
        </Note>
      ) : null}

      {expanded ? (
        <>
          <Divider />
          {result.runs.map((run, index) => (
            <KeyValue
              key={run.id}
              label={`run ${index + 1}`}
              value={`${run.status} · ${Math.round(run.durationMs)}ms · ${formatUsd(run.totalCostUsd)}`}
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
