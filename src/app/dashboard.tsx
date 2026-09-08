import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { BarDatum, BarList, TrendLine } from '@/components/charts';
import { Card, Screen, SectionHeader, StatRow, StatTile, Title } from '@/components/ui/primitives';
import { useTheme } from '@/constants/design';
import { ERROR_LABELS } from '@/core/taxonomy';
import type { Run, SuiteResult } from '@/core/types';
import { listRuns, listSuiteResults } from '@/runtime/db';

export default function DashboardScreen() {
  const theme = useTheme();
  const [suites, setSuites] = useState<SuiteResult[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      Promise.all([listSuiteResults(20), listRuns({ limit: 500 })]).then(
        ([loadedSuites, loadedRuns]) => {
          if (!active) return;
          // Sort suites oldest to newest for trendlines
          setSuites(loadedSuites.reverse());
          setRuns(loadedRuns);
        },
      );
      return () => {
        active = false;
      };
    }, []),
  );

  const passRates = suites.map((s) => s.passRate);
  const resilienceScores = suites.map((s) => s.resilienceScore ?? 0);
  const costs = suites.map((s) => s.meanCostUsd);

  const taxonomyCounts: Record<string, number> = {};
  let unknownCount = 0;
  let totalErrors = 0;

  for (const run of runs) {
    if (run.status === 'failed' || run.status === 'aborted') {
      for (const span of run.spans) {
        if (span.error) {
          const taxonomy = span.error.taxonomy;
          taxonomyCounts[taxonomy] = (taxonomyCounts[taxonomy] || 0) + 1;
          if (taxonomy === 'unknown') unknownCount++;
          totalErrors++;
        }
      }
    }
  }

  const taxonomyData: BarDatum[] = Object.entries(taxonomyCounts).map(([taxonomy, count]) => ({
    label: (ERROR_LABELS as Record<string, string>)[taxonomy] || taxonomy,
    value: count,
    color: taxonomy === 'unknown' ? theme.warning : theme.accent,
  }));

  const unknownRate = totalErrors > 0 ? unknownCount / totalErrors : 0;
  const showTaxonomyWarning = unknownRate > 0.05;

  const caseFailures: Record<string, number> = {};
  for (const suite of suites) {
    for (const c of suite.cases) {
      if (c.verdict !== 'PASS') {
        caseFailures[c.caseId] = (caseFailures[c.caseId] || 0) + 1;
      }
    }
  }

  const topFailingCasesData: BarDatum[] = Object.entries(caseFailures)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([caseId, count]) => ({
      label: caseId,
      value: count,
      color: theme.danger,
    }));

  return (
    <Screen>
      <Title sub="Aggregated reliability metrics across all history.">Dashboard</Title>

      <SectionHeader>Suite Trends</SectionHeader>
      <Card>
        <StatRow>
          <StatTile
            label="Pass Rate"
            value={passRates.length > 0 ? `${(passRates[passRates.length - 1] * 100).toFixed(0)}%` : '--'}
            tone={passRates[passRates.length - 1] >= 0.95 ? theme.success : theme.danger}
          />
          <StatTile
            label="Resilience"
            value={resilienceScores.length > 0 ? `${(resilienceScores[resilienceScores.length - 1] * 100).toFixed(0)}%` : '--'}
            tone={resilienceScores[resilienceScores.length - 1] >= 0.80 ? theme.success : theme.text}
          />
        </StatRow>
        <View style={{ marginTop: 24, gap: 16 }}>
          <View>
            <TrendLine values={passRates} max={1} color={theme.success} />
            <View style={{ marginTop: 8 }}><StatTile label="Pass Rate Trend" value="" /></View>
          </View>
          <View>
            <TrendLine values={resilienceScores} max={1} color={theme.accent} />
            <View style={{ marginTop: 8 }}><StatTile label="Resilience Trend" value="" /></View>
          </View>
          <View>
            <TrendLine values={costs} color={theme.textMuted} />
            <View style={{ marginTop: 8 }}><StatTile label="Cost per Run Trend" value="" /></View>
          </View>
        </View>
      </Card>

      <SectionHeader>Error Taxonomy</SectionHeader>
      <Card>
        {showTaxonomyWarning ? (
          <View style={{ marginBottom: 16 }}>
            <StatTile
              label="Warning"
              value=">5% Unknown Errors"
              hint="The taxonomy is incomplete and requires an update."
              tone={theme.warning}
              emphasis
            />
          </View>
        ) : null}
        <BarList data={taxonomyData} emptyLabel="No errors recorded yet." />
      </Card>

      <SectionHeader>Top Failing Cases</SectionHeader>
      <Card>
        <BarList data={topFailingCasesData} emptyLabel="No case failures recorded yet." />
      </Card>
    </Screen>
  );
}
