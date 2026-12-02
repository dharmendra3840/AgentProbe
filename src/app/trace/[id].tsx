/**
 * Trace console (PRD FR-2.1 - FR-2.6).
 *
 * Export is the feature that makes remote debugging possible at all: a tester
 * hits a bug on their phone, exports JSON, and the engineer renders the exact
 * run — same spans, same timings, same payloads. Replay re-runs the same input
 * against the *current* agent config and diffs the two span trees, which is how
 * you tell "the model was having a bad day" from "we broke it".
 *
 * This is a stack screen: every trace opened gets its own instance, so nothing
 * selected or replayed on one trace can leak onto the next.
 */

import * as Clipboard from 'expo-clipboard';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Share, Text, View } from 'react-native';

import { BreakerPanel } from '@/components/breaker-panel';
import { ErrorBoundary } from '@/components/error-boundary';
import { SpanDetailSheet } from '@/components/span-detail';
import { SpanTimeline } from '@/components/span-timeline';
import { toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  IconButton,
  KeyValue,
  Note,
  Screen,
  SectionHeader,
  StatRow,
  StatTile,
} from '@/components/ui/primitives';
import {
  SPAN_LABELS,
  STATUS_LABELS,
  space,
  statusColor,
  type,
  useTheme,
} from '@/constants/design';
import { findProfile } from '@/core/chaos/engine';
import { formatDuration, formatUsdDelta, formatWhen, plural } from '@/core/format';
import { formatUsd } from '@/core/pricing';
import { summarizeBreakers } from '@/core/reliability/breaker-summary';
import { ERROR_LABELS } from '@/core/taxonomy';
import { serializeRun } from '@/core/trace-io';
import type { Run, Span, SpanType } from '@/core/types';
import { getRun } from '@/runtime/db';
import { useRuns } from '@/state/runs';

function TraceScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; source?: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;

  const [run, setRun] = useState<Run | null>(null);
  const [isImported, setIsImported] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSpan, setSelectedSpan] = useState<Span | null>(null);
  const [replay, setReplay] = useState<Run | null>(null);
  const [replaying, setReplaying] = useState(false);

  const startRun = useRuns((state) => state.startRun);
  const agentBusy = useRuns((state) => state.isRunning);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        // An imported trace is held in memory for the session and never
        // written to the local store — someone else's run should not pollute
        // your history. It is looked up by id rather than passed through the
        // route, which would mean pushing a whole trace through a URL.
        const imported = id ? useRuns.getState().imported[id] : undefined;
        const loaded = imported ?? (id ? await getRun(id) : null);
        if (cancelled) return;
        setRun(loaded);
        setIsImported(Boolean(imported));
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const exportTrace = useCallback(async () => {
    if (!run) return;
    const json = serializeRun(run);
    try {
      await Share.share({ message: json, title: `AgentProbe trace ${run.id}` });
    } catch {
      // Share can be unavailable (some emulators, web). The clipboard is
      // always there, and an export that silently fails is worse than a
      // fallback the user is told about.
      await Clipboard.setStringAsync(json);
      toast('Sharing is unavailable here — trace JSON copied instead', 'info');
    }
  }, [run]);

  const copyTrace = useCallback(async () => {
    if (!run) return;
    await Clipboard.setStringAsync(serializeRun(run));
    toast('Trace JSON copied');
  }, [run]);

  const doReplay = useCallback(async () => {
    if (!run) return;
    setReplaying(true);
    try {
      const result = await startRun(run.input);
      if (result) {
        setReplay(result);
      } else {
        // Null means the run did not happen: one was already in flight, or the
        // device is offline and it was queued instead.
        toast(
          useRuns.getState().lastError ?? 'Another run is in progress. Try again when it finishes.',
          'info',
        );
      }
    } finally {
      setReplaying(false);
    }
  }, [run, startRun]);

  const spanCounts = useMemo(() => {
    if (!run) return [] as { type: SpanType; count: number }[];
    const counts = new Map<SpanType, number>();
    for (const span of run.spans) counts.set(span.type, (counts.get(span.type) ?? 0) + 1);
    return [...counts.entries()]
      .map(([spanType, count]) => ({ type: spanType, count }))
      .sort((a, b) => b.count - a.count);
  }, [run]);

  const errors = useMemo(() => (run ? run.spans.filter((span) => span.error) : []), [run]);

  if (loading) {
    return (
      <Screen inset="stack">
        <Text style={[type.caption, { color: theme.textFaint }]}>Loading trace…</Text>
      </Screen>
    );
  }

  if (!run) {
    return (
      <Screen inset="stack">
        {loadError ? (
          <Note tone="danger" title="Could not load this trace">
            {loadError}
          </Note>
        ) : null}
        <EmptyState
          icon="help-circle-outline"
          title="Trace not found"
          body="This run is no longer in local storage. Traces are device-local and are removed when history is cleared or the retention limit is reached."
          action={
            <Button
              label="Back to traces"
              icon="arrow-back"
              // Opened from a link there is no history to go back to.
              onPress={() => (router.canGoBack() ? router.back() : router.replace('/traces'))}
            />
          }
        />
      </Screen>
    );
  }

  const chaosProfile = findProfile(run.chaosProfileId);
  const toolCalls = run.spans.filter((span) => span.type === 'tool_call').length;
  const breakers = summarizeBreakers(run.spans);
  const openBreakers = breakers.filter((entry) => entry.state !== 'CLOSED').length;

  return (
    <Screen inset="stack">
      <Stack.Screen
        options={{
          title: 'Trace',
          headerRight: () => (
            <IconButton
              icon="share-outline"
              label="Export trace JSON"
              color={theme.accent}
              onPress={() => void exportTrace()}
            />
          ),
        }}
      />

      <Card style={{ gap: space.sm }}>
        <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
          <Badge label={STATUS_LABELS[run.status]} color={statusColor(run.status, theme)} />
          {run.chaosProfileId ? (
            <Badge
              label={`Chaos: ${chaosProfile?.name ?? run.chaosProfileId}`}
              color={theme.danger}
              icon="flash"
            />
          ) : null}
          {isImported ? <Badge label="Imported" color={theme.info} icon="clipboard-outline" /> : null}
        </View>
        <Text selectable style={[type.body, { color: theme.text }]}>
          {run.input}
        </Text>
        <Text style={[type.caption, { color: theme.textFaint }]}>
          {formatWhen(run.startedAt)} · {new Date(run.startedAt).toLocaleString()}
        </Text>
      </Card>

      <StatRow style={{ marginTop: space.sm }}>
        <StatTile label="Duration" value={formatDuration(run.durationMs)} />
        <StatTile label="Cost" value={formatUsd(run.totalCostUsd)} />
      </StatRow>
      <StatRow style={{ marginTop: space.sm }}>
        <StatTile label="Turns" value={String(run.iterations)} />
        <StatTile label="Tool calls" value={String(toolCalls)} />
      </StatRow>

      {run.output ? (
        <>
          <SectionHeader>Answer</SectionHeader>
          <Card>
            <Text selectable style={[type.body, { color: theme.text }]}>
              {run.output}
            </Text>
          </Card>
        </>
      ) : null}

      {run.stopReason === 'max_tokens' ? (
        <Note tone="warn" title="The answer was cut off">
          The model reached its output limit before it finished, so this answer is incomplete.
        </Note>
      ) : null}
      {run.stopReason === 'refusal' ? (
        <Note tone="warn" title="The model declined this request">
          Category: {run.refusalCategory ?? 'unspecified'}. Refusals are never retried.
        </Note>
      ) : null}

      <SectionHeader caption={plural(run.spans.length, 'span')}>Timeline</SectionHeader>
      <Card style={{ paddingHorizontal: space.sm, paddingVertical: space.md }}>
        <SpanTimeline run={run} selectedSpanId={selectedSpan?.id} onSelect={setSelectedSpan} />
      </Card>
      <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
        Tap a row for the raw request and response.
      </Text>

      {breakers.length > 0 ? (
        <>
          <SectionHeader
            caption={openBreakers > 0 ? `${openBreakers} open at the end` : 'all closed at the end'}>
            Circuit breakers
          </SectionHeader>
          <BreakerPanel breakers={breakers} />
          <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
            Three failures in a row open a tool’s breaker; while open, calls fail at once instead
            of waiting on a dead tool. After 30s one probe call decides whether it closes.
          </Text>
        </>
      ) : null}

      {errors.length > 0 ? (
        <>
          <SectionHeader caption={plural(errors.length, 'error')}>Failures</SectionHeader>
          {errors.map((span) => (
            <Card
              key={span.id}
              onPress={() => setSelectedSpan(span)}
              accessibilityLabel={`${span.name}: ${span.error?.message ?? ''}`}
              accessibilityHint="Opens the span details"
              style={{ marginBottom: space.sm, padding: space.md }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
                <Text style={[type.label, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                  {span.name}
                </Text>
                {span.error ? (
                  <Badge
                    label={ERROR_LABELS[span.error.taxonomy]}
                    color={span.error.retryable ? theme.warning : theme.danger}
                  />
                ) : null}
              </View>
              <Text style={[type.caption, { color: theme.textMuted, marginTop: space.xs }]}>
                {span.error?.message}
              </Text>
            </Card>
          ))}
        </>
      ) : null}

      <SectionHeader>Details</SectionHeader>
      <Card style={{ paddingVertical: space.sm }}>
        {spanCounts.map((entry) => (
          <KeyValue
            key={entry.type}
            label={SPAN_LABELS[entry.type]}
            value={String(entry.count)}
          />
        ))}
        <Divider spacing={space.sm} />
        <KeyValue label="Stop reason" value={run.stopReason ?? 'none'} mono />
        <KeyValue label="Agent version" value={`v${run.agentVersion}`} />
        <KeyValue label="Run id" value={run.id} mono />
      </Card>

      <SectionHeader>Actions</SectionHeader>
      <View style={{ gap: space.sm }}>
        <Button
          label="Replay against current settings"
          icon="refresh"
          onPress={() => void doReplay()}
          loading={replaying}
          disabled={isImported || (agentBusy && !replaying)}
        />
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button
            label="Export trace JSON"
            icon="share-outline"
            variant="secondary"
            onPress={() => void exportTrace()}
            style={{ flex: 1 }}
          />
          <Button
            label="Copy"
            icon="copy-outline"
            variant="secondary"
            onPress={() => void copyTrace()}
          />
        </View>
      </View>
      {isImported ? (
        <Note>
          An imported trace cannot be replayed — the notes and tool state that produced it are on
          another device.
        </Note>
      ) : agentBusy && !replaying ? (
        <Note>Replay is available once the run in progress has finished.</Note>
      ) : null}

      {replay ? (
        <ReplayDiff
          original={run}
          replay={replay}
          onOpen={() => router.push(`/trace/${replay.id}`)}
        />
      ) : null}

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
function ReplayDiff({
  original,
  replay,
  onOpen,
}: {
  original: Run;
  replay: Run;
  onOpen: () => void;
}) {
  const theme = useTheme();

  const toolsOf = (run: Run) =>
    run.spans
      .filter((span) => span.type === 'tool_call')
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((span) => span.name);

  const before = toolsOf(original);
  const after = toolsOf(replay);
  const sameTools = before.join('>') === after.join('>');
  const sameStatus = original.status === replay.status;
  const costDelta = replay.totalCostUsd - original.totalCostUsd;
  const describe = (names: string[]) => (names.length ? names.join(', ') : 'no tools');

  return (
    <>
      <SectionHeader
        action={
          <Button label="Open replay" variant="ghost" size="sm" icon="open-outline" onPress={onOpen} />
        }>
        Replay diff
      </SectionHeader>
      <Card style={{ paddingVertical: space.sm }}>
        <KeyValue
          label="Status"
          value={
            sameStatus
              ? `${STATUS_LABELS[replay.status]} (unchanged)`
              : `${STATUS_LABELS[original.status]} → ${STATUS_LABELS[replay.status]}`
          }
          color={sameStatus ? theme.text : theme.warning}
        />
        <KeyValue
          label="Tool sequence"
          value={sameTools ? 'unchanged' : 'changed'}
          color={sameTools ? theme.success : theme.danger}
        />
        <KeyValue label="Turns" value={`${original.iterations} → ${replay.iterations}`} />
        <KeyValue
          label="Duration"
          value={`${formatDuration(original.durationMs)} → ${formatDuration(replay.durationMs)}`}
        />
        <KeyValue
          label="Cost"
          value={`${formatUsd(replay.totalCostUsd)} (${formatUsdDelta(costDelta)})`}
          color={costDelta > 0.00005 ? theme.warning : theme.text}
        />
        {!sameTools ? (
          <>
            <Divider spacing={space.sm} />
            <KeyValue label="Before" value={describe(before)} mono />
            <KeyValue label="After" value={describe(after)} mono />
            <Note tone="warn">
              The agent took a different route for the same input. That is the non-determinism the
              eval suite measures across repetitions.
            </Note>
          </>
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
