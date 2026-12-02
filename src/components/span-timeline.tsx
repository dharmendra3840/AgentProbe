/**
 * Span timeline (PRD FR-2.1, NFR-7).
 *
 * The single most useful view in the app: every span as a bar positioned by its
 * real start and end offsets, so a retry storm, a 2-second chaos delay, and a
 * fallback to a cheaper model are all visible as *shape* before you read a
 * single label.
 *
 * Two renderings of the same rows:
 *
 *   - **Inline**, inside a screen that already scrolls. Plain views, capped at
 *     `maxRows`. A typical run is 5-30 spans, and a virtualized list nested in
 *     a scroll view of the same direction does not virtualize at all — it
 *     measures as unbounded, renders every row, and on Android the two scrollers
 *     fight over the gesture.
 *   - **Full screen**, for a trace longer than the cap. There the list is the
 *     only scroller, so it virtualizes properly and a 500-span trace stays
 *     smooth (NFR-7).
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  SPAN_LABELS,
  radius,
  space,
  spanColor,
  tint,
  type,
  useTheme,
} from '@/constants/design';
import { formatDuration, plural } from '@/core/format';
import { spanLabel, timelineWindow, type TimelineWindow } from '@/core/timeline';
import type { Run, Span, SpanType } from '@/core/types';

import { SpanDetailSheet } from './span-detail';
import { Button, IconButton } from './ui/primitives';

const LABEL_WIDTH = 116;
const DURATION_WIDTH = 58;
const ROW_HEIGHT = 38;
const MIN_BAR_WIDTH = 3;
const DEFAULT_MAX_ROWS = 80;
/** Timeline rows are data, not prose: cap scaling so the columns hold. */
const FONT_SCALE = 1.3;

/** Depth of a span in the parent chain, for indentation. */
function depthOf(span: Span, byId: Map<string, Span>): number {
  let depth = 0;
  let current = span;
  while (current.parentId) {
    const parent = byId.get(current.parentId);
    if (!parent || depth > 8) break;
    current = parent;
    depth += 1;
  }
  return depth;
}

interface TimelineRowData {
  span: Span;
  depth: number;
}

function buildRows(spans: Span[]): TimelineRowData[] {
  const byId = new Map(spans.map((span) => [span.id, span]));
  return [...spans]
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map((span) => ({ span, depth: depthOf(span, byId) }));
}

interface RowProps {
  span: Span;
  depth: number;
  window: TimelineWindow;
  trackWidth: number;
  selected: boolean;
  onSelect: (span: Span) => void;
}

const TimelineRow = memo(function TimelineRow({
  span,
  depth,
  window,
  trackWidth,
  selected,
  onSelect,
}: RowProps) {
  const theme = useTheme();
  const color = spanColor(span.type, theme.scheme);

  const endedAt = span.endedAt ?? window.end;
  const offsetRatio = (span.startedAt - window.start) / window.durationMs;
  const widthRatio = Math.max(0, endedAt - span.startedAt) / window.durationMs;

  const width = Math.max(MIN_BAR_WIDTH, widthRatio * trackWidth);
  // Clamped on both sides so a bar never runs off the right edge of the track.
  const left = Math.min(Math.max(0, offsetRatio * trackWidth), Math.max(0, trackWidth - width));
  const isError = span.status === 'error';
  const isOpen = span.endedAt === null;
  const duration = formatDuration(endedAt - span.startedAt);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        `${SPAN_LABELS[span.type]}: ${span.name}, ${isOpen ? 'running' : duration}, ${span.status}` +
        (span.attempt > 1 ? `, attempt ${span.attempt}` : '') +
        (span.chaosInjected ? `, chaos injected: ${span.chaosInjected}` : '') +
        (span.breaker?.event ? `, circuit breaker ${span.breaker.event}` : '')
      }
      accessibilityHint="Opens the raw request and response"
      accessibilityState={{ selected }}
      onPress={() => onSelect(span)}
      android_ripple={{ color: theme.surfaceAlt }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        height: ROW_HEIGHT,
        backgroundColor: selected || pressed ? theme.surfaceAlt : 'transparent',
        borderRadius: radius.sm,
      })}>
      <View
        style={{
          width: LABEL_WIDTH,
          paddingLeft: space.xs + depth * 10,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}>
        <View style={{ width: 3, height: 14, borderRadius: 2, backgroundColor: color }} />
        <Text
          maxFontSizeMultiplier={FONT_SCALE}
          style={[type.caption, { color: isError ? theme.danger : theme.text, flexShrink: 1 }]}
          numberOfLines={1}>
          {spanLabel(span)}
        </Text>
      </View>

      <View style={{ flex: 1, height: ROW_HEIGHT, justifyContent: 'center' }}>
        <View
          style={{
            position: 'absolute',
            left,
            width,
            height: 14,
            borderRadius: 4,
            backgroundColor: isError ? tint(theme.danger, 0.22) : color,
            borderWidth: isError ? 1.5 : 0,
            borderColor: theme.danger,
            // An unclosed span is still running; a solid bar would imply it
            // finished at the current edge of the window.
            opacity: isOpen ? 0.5 : 1,
          }}
        />
        {span.chaosInjected ? (
          <View
            style={{
              position: 'absolute',
              left: Math.max(0, left - 3),
              top: 5,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: theme.danger,
              borderWidth: 1.5,
              borderColor: theme.surface,
            }}
          />
        ) : null}
      </View>

      <Text
        maxFontSizeMultiplier={FONT_SCALE}
        style={[
          type.caption,
          {
            color: theme.textFaint,
            width: DURATION_WIDTH,
            textAlign: 'right',
            paddingRight: space.xs,
            fontVariant: ['tabular-nums'],
          },
        ]}
        numberOfLines={1}>
        {isOpen ? '…' : duration}
      </Text>
    </Pressable>
  );
});

function TimelineAxis({
  window,
  onTrackLayout,
}: {
  window: TimelineWindow;
  onTrackLayout: (width: number) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', marginBottom: space.xs }}>
      <View style={{ width: LABEL_WIDTH }} />
      <View
        style={{ flex: 1 }}
        onLayout={(event) => onTrackLayout(event.nativeEvent.layout.width)}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text maxFontSizeMultiplier={FONT_SCALE} style={[type.caption, { color: theme.textFaint }]}>
            0
          </Text>
          <Text maxFontSizeMultiplier={FONT_SCALE} style={[type.caption, { color: theme.textFaint }]}>
            {formatDuration(window.durationMs)}
          </Text>
        </View>
        <View
          style={{
            height: StyleSheet.hairlineWidth,
            backgroundColor: theme.borderStrong,
            marginTop: 3,
          }}
        />
      </View>
      <View style={{ width: DURATION_WIDTH }} />
    </View>
  );
}

/** Which colour means what — limited to the span types this trace contains. */
function TimelineLegend({ spans }: { spans: Span[] }) {
  const theme = useTheme();
  const types = useMemo(() => {
    const seen = new Set<SpanType>();
    for (const span of spans) seen.add(span.type);
    return (Object.keys(SPAN_LABELS) as SpanType[]).filter((spanType) => seen.has(spanType));
  }, [spans]);
  const hasChaos = spans.some((span) => span.chaosInjected);
  const hasError = spans.some((span) => span.status === 'error');

  const item = (key: string, swatch: ReactNode, label: string) => (
    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {swatch}
      <Text maxFontSizeMultiplier={FONT_SCALE} style={[type.caption, { color: theme.textMuted }]}>
        {label}
      </Text>
    </View>
  );

  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: space.md,
        rowGap: 6,
        marginTop: space.md,
        paddingHorizontal: space.xs,
      }}>
      {types.map((spanType) =>
        item(
          spanType,
          <View
            style={{
              width: 10,
              height: 10,
              borderRadius: 3,
              backgroundColor: spanColor(spanType, theme.scheme),
            }}
          />,
          SPAN_LABELS[spanType],
        ),
      )}
      {hasError
        ? item(
            'failed',
            <View
              style={{
                width: 10,
                height: 10,
                borderRadius: 3,
                backgroundColor: tint(theme.danger, 0.22),
                borderWidth: 1.5,
                borderColor: theme.danger,
              }}
            />,
            'Failed',
          )
        : null}
      {hasChaos
        ? item(
            'chaos-dot',
            <View
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.danger }}
            />,
            'Chaos injected',
          )
        : null}
    </View>
  );
}

export function SpanTimeline({
  run,
  selectedSpanId,
  onSelect,
  maxRows = DEFAULT_MAX_ROWS,
  /** Keep the newest rows when capped — what you want while a run is live. */
  tail = false,
  now,
}: {
  run: Run;
  selectedSpanId?: string | null;
  onSelect: (span: Span) => void;
  maxRows?: number;
  tail?: boolean;
  /** Current time, passed while the run is in flight so open spans grow. */
  now?: number;
}) {
  const theme = useTheme();
  const [trackWidth, setTrackWidth] = useState(0);
  const [showAll, setShowAll] = useState(false);

  const window = useMemo(() => timelineWindow(run, now), [run, now]);
  const rows = useMemo(() => buildRows(run.spans), [run.spans]);

  if (rows.length === 0) {
    return (
      <Text style={[type.caption, { color: theme.textFaint, paddingVertical: space.lg }]}>
        No spans yet.
      </Text>
    );
  }

  const capped = rows.length > maxRows;
  const visible = capped ? (tail ? rows.slice(-maxRows) : rows.slice(0, maxRows)) : rows;

  return (
    <View>
      <TimelineAxis window={window} onTrackLayout={setTrackWidth} />

      {visible.map((row) => (
        <TimelineRow
          key={row.span.id}
          span={row.span}
          depth={row.depth}
          window={window}
          trackWidth={trackWidth}
          selected={selectedSpanId === row.span.id}
          onSelect={onSelect}
        />
      ))}

      {capped ? (
        <View style={{ marginTop: space.sm, gap: space.sm, alignItems: 'flex-start' }}>
          <Text style={[type.caption, { color: theme.textMuted }]}>
            Showing the {tail ? 'latest' : 'first'} {maxRows} of {plural(rows.length, 'span')}.
          </Text>
          <Button
            label={`View all ${rows.length} spans`}
            variant="secondary"
            size="sm"
            icon="expand-outline"
            onPress={() => setShowAll(true)}
          />
        </View>
      ) : null}

      <TimelineLegend spans={run.spans} />

      {showAll ? (
        <FullTimeline run={run} rows={rows} window={window} onClose={() => setShowAll(false)} />
      ) : null}
    </View>
  );
}

/**
 * The whole trace, full screen. The list is the only scroller here, so
 * virtualization actually applies.
 */
function FullTimeline({
  run,
  rows,
  window,
  onClose,
}: {
  run: Run;
  rows: TimelineRowData[];
  window: TimelineWindow;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [trackWidth, setTrackWidth] = useState(0);
  const [selected, setSelected] = useState<Span | null>(null);

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent>
      <View
        style={{
          flex: 1,
          backgroundColor: theme.surface,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingLeft: space.lg,
            paddingRight: space.xs,
          }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Ionicons name="git-branch-outline" size={18} color={theme.textMuted} />
            <Text accessibilityRole="header" style={[type.heading, { color: theme.text }]}>
              {plural(rows.length, 'span')}
            </Text>
          </View>
          <IconButton icon="close" label="Close full timeline" onPress={onClose} />
        </View>

        <View style={{ paddingHorizontal: space.sm }}>
          <TimelineAxis window={window} onTrackLayout={setTrackWidth} />
        </View>

        <FlatList
          data={rows}
          keyExtractor={(item) => item.span.id}
          contentContainerStyle={{ paddingHorizontal: space.sm, paddingBottom: space.xl }}
          renderItem={({ item }) => (
            <TimelineRow
              span={item.span}
              depth={item.depth}
              window={window}
              trackWidth={trackWidth}
              selected={selected?.id === item.span.id}
              onSelect={setSelected}
            />
          )}
          getItemLayout={(_, index) => ({
            length: ROW_HEIGHT,
            offset: ROW_HEIGHT * index,
            index,
          })}
          initialNumToRender={24}
          windowSize={9}
        />

        {/* Rendered inside this modal so it stacks above it. */}
        <SpanDetailSheet
          span={selected}
          runStartedAt={run.startedAt}
          onClose={() => setSelected(null)}
        />
      </View>
    </Modal>
  );
}

export { formatDuration };
