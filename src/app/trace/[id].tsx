/**
 * Trace console (PRD FR-2.1 - FR-2.6).
 *
 * Export is the feature that makes remote debugging possible at all: a tester
 * hits a bug on their phone, exports JSON, and the engineer renders the exact
 * run — same spans, same timings, same payloads. Replay re-runs the same input
 * against the *current* agent config and diffs the two span trees, which is how
 * you tell "the model was having a bad day" from "we broke it".
 */

import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Share, Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { SpanDetailSheet } from '@/components/span-detail';
import { SpanTimeline, formatDuration } from '@/components/span-timeline';
import {
  Badge,
  Button,
  Card,
  Divider,
  KeyValue,
  Note,
  Screen,
  SectionHeader,
  StatRow,
  StatTile,
  Title,
} from '@/components/ui/primitives';
import { SPAN_LABELS, space, statusColor, type, useTheme } from '@/constants/design';
import { formatUsd } from '@/core/pricing';
import { ERROR_LABELS } from '@/core/taxonomy';
import type { Run, Span, SpanType } from '@/core/types';
import { getRun } from '@/runtime/db';
import { useRuns } from '@/state/runs';

function TraceScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; imported?: string }>();

  const [run, setRun] = useState<Run | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedSpan, setSelectedSpan] = useState<Span | null>(null);
  const [replay, setReplay] = useState<Run | null>(null);
  const [replaying, setReplaying] = useState(false);

  const startRun = useRuns((state) => state.startRun);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      // An imported trace is passed inline and never written to the local
      // store — someone else's run should not pollute your history.
      if (params.imported) {
        try {
          setRun(JSON.parse(params.imported) as Run);
        } catch {
          setRun(null);
        }
      } else if (params.id) {
        setRun(await getRun(params.id));
      }
      setLoading(false);
    })();
  }, [params.id, params.imported]);

  const exportTrace = useCallback(async () => {
    if (!run) return;
    const json = JSON.stringify(run, null, 2);
    try {
      await Share.share({ message: json, title: `AgentProbe trace ${run.id}` });
    } catch {
      // Share can be unavailable (some emulators, web). The clipboard is
      // always there, and an export that silently fails is worse than a
      // fallback the user is told about.
      await Clipboard.setStringAsync(json);
      Alert.alert('Copied', 'Trace JSON copied to the clipboard.');
    }
  }, [run]);

  const doReplay = useCallback(async () => {
    if (!run) return;
    setReplaying(true);
    try {
      const result = await startRun(run.input);
      setReplay(result);
    } finally {
      setReplaying(false);
    }
  }, [run, startRun]);

  const spanCounts = useMemo(() => {
    if (!run) return [] as { type: SpanType; count: number }[];
    const counts = new Map<SpanType, number>();
    for (const span of run.spans) counts.set(span.type, (counts.get(span.type) ?? 0) + 1);
    return [...counts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count);
  }, [run]);

  const errors = useMemo(
    () => (run ? run.spans.filter((span) => span.error) : []),
    [run],
  );

  if (loading) {
    return (
      <Screen>
        <Text style={[type.caption, { color: theme.textFaint }]}>Loading trace…</Text>
      </Screen>
    );
  }

  if (!run) {
    return (
      <Screen>
        <Title>Trace not found</Title>
        <Note tone="warn">
          This run is no longer in local storage. Traces are device-local and are removed when you
          clear history.
        </Note>
        <Button label="Back to traces" onPress={() => router.back()} style={{ marginTop: space.lg }} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Title sub={run.input}>{new Date(run.startedAt).toLocaleString()}</Title>

      <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
        <Badge label={run.status} color={statusColor(run.status, theme)} />
        {run.chaosProfileId ? <Badge label={`chaos: ${run.chaosProfileId}`} color={theme.danger} /> : null}
        {params.imported ? <Badge label="imported" color={theme.info} /> : null}
      </View>

      <StatRow>
        <StatTile label="Duration" value={formatDuration(run.durationMs)} />
        <StatTile label="Cost" value={formatUsd(run.totalCostUsd)} />
        <StatTile label="Turns" value={String(run.iterations)} />
        <StatTile label="Spans" value={String(run.spans.length)} />
      </StatRow>

      <SectionHeader>Timeline</SectionHeader>
      <Card style={{ paddingHorizontal: space.sm }}>
        <SpanTimeline
          run={run}
          selectedSpanId={selectedSpan?.id}
          onSelect={setSelectedSpan}
          maxHeight={420}
        />
        <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
          Tap a bar for the raw request and response. A red dot marks a chaos injection.
        </Text>
      </Card>

      {run.output ? (
        <>
          <SectionHeader>Answer</SectionHeader>
          <Card>
            <Text style={[type.body, { color: theme.text, lineHeight: 22 }]}>{run.output}</Text>
          </Card>
        </>
      ) : null}

      <SectionHeader>Composition</SectionHeader>
      <Card>
        {spanCounts.map((entry) => (
          <KeyValue key={entry.type} label={SPAN_LABELS[entry.type]} value={String(entry.count)} />
        ))}
        <Divider />
        <KeyValue label="Stop reason" value={run.stopReason ?? '—'} mono />
        <KeyValue label="Agent version" value={`v${run.agentVersion}`} />
      </Card>

      {errors.length > 0 ? (
        <>
          <SectionHeader>Failures</SectionHeader>
          {errors.map((span) => (
            <Card key={span.id} style={{ marginBottom: space.sm, padding: space.md }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
                <Text style={[type.label, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                  {span.name}
                </Text>
                <Badge
                  label={ERROR_LABELS[span.error!.taxonomy]}
                  color={span.error!.retryable ? theme.warning : theme.danger}
                />
              </View>
              <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xs }]}>
                {span.error!.message}
              </Text>
            </Card>
          ))}
        </>
      ) : null}

      <SectionHeader>Actions</SectionHeader>
      <View style={{ gap: space.sm }}>
        <Button label="Export trace JSON" variant="secondary" onPress={exportTrace} />
        <Button
          label="Replay against current config"
          onPress={doReplay}
          loading={replaying}
          disabled={Boolean(params.imported)}
        />
      </View>
      {params.imported ? (
        <Note>Imported traces cannot be replayed — the tool state that produced them is gone.</Note>
      ) : null}

      {replay ? <ReplayDiff original={run} replay={replay} /> : null}

      <SpanDetailSheet
        span={selectedSpan}
        runStartedAt={run.startedAt}
        onClose={() => setSelectedSpan(null)}
      />
    </Screen>
  );
}

/**
 * Side-by-side replay diff (FR-2.6). Compares the shape of the two runs, not
 * their text: identical prose with a different tool sequence is the interesting
 * regression, and identical tools with different wording usually is not.
 */
function ReplayDiff({ original, replay }: { original: Run; replay: Run }) {
  const theme = useTheme();

  const toolsOf = (run: Run) =>
    run.spans
      .filter((span) => span.type === 'tool_call')
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((span) => span.name);

  const before = toolsOf(original);
  const after = toolsOf(replay);
  const sameTools = before.join('>') === after.join('>');
  const costDelta = replay.totalCostUsd - original.totalCostUsd;

  return (
    <>
      <SectionHeader>Replay diff</SectionHeader>
      <Card>
        <KeyValue
          label="Status"
          value={`${original.status} → ${replay.status}`}
          color={original.status === replay.status ? theme.text : theme.warning}
        />
        <KeyValue
          label="Tool sequence"
          value={sameTools ? 'unchanged' : `${before.join(' → ') || 'none'}  ⇢  ${after.join(' → ') || 'none'}`}
          color={sameTools ? theme.success : theme.danger}
        />
        <KeyValue label="Turns" value={`${original.iterations} → ${replay.iterations}`} />
        <KeyValue
          label="Duration"
          value={`${formatDuration(original.durationMs)} → ${formatDuration(replay.durationMs)}`}
        />
        <KeyValue
          label="Cost"
          value={`${formatUsd(original.totalCostUsd)} → ${formatUsd(replay.totalCostUsd)} (${
            costDelta >= 0 ? '+' : ''
          }${formatUsd(Math.abs(costDelta))})`}
          color={costDelta > 0 ? theme.warning : theme.success}
        />
        {!sameTools ? (
          <Note tone="warn">
            The agent took a different route for the same input. That is the non-determinism the
            eval suite measures across repetitions.
          </Note>
        ) : null}
      </Card>
    </>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Trace">
      <TraceScreen />
    </ErrorBoundary>
  );
}
