/**
 * Span timeline (PRD FR-2.1).
 *
 * The single most useful view in the app: every span as a bar positioned by its
 * real start and end offsets, so a retry storm, a 2-second chaos delay, and a
 * fallback to a cheaper model are all visible as *shape* before you read a
 * single label.
 *
 * Bars are plain Views inside a FlatList rather than one big SVG. A trace can
 * run to 500 spans (NFR-7); an SVG of 500 nodes re-rasterises on every live
 * update, while a virtualized list only touches what is on screen.
 */

import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { radius, space, spanColor, type, useTheme } from '@/constants/design';
import type { Run, Span } from '@/core/types';

const LABEL_WIDTH = 104;
const ROW_HEIGHT = 30;
const MIN_BAR_WIDTH = 3;

export interface TimelineWindow {
  start: number;
  end: number;
  durationMs: number;
}

export function timelineWindow(run: Run): TimelineWindow {
  const starts = run.spans.map((span) => span.startedAt);
  const ends = run.spans.map((span) => span.endedAt ?? span.startedAt);

  const start = starts.length ? Math.min(run.startedAt, ...starts) : run.startedAt;
  const end = ends.length
    ? Math.max(run.endedAt ?? run.startedAt, ...ends)
    : (run.endedAt ?? run.startedAt + 1);

  // Never zero: a run that completed in under a millisecond would otherwise
  // divide by zero and render every bar at NaN% width.
  return { start, end, durationMs: Math.max(1, end - start) };
}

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

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)}s`;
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

  const left = Math.max(0, offsetRatio * trackWidth);
  const width = Math.max(MIN_BAR_WIDTH, widthRatio * trackWidth);
  const isError = span.status === 'error';
  const isOpen = span.endedAt === null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${span.name}, ${formatDuration(endedAt - span.startedAt)}, ${span.status}`}
      onPress={() => onSelect(span)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        height: ROW_HEIGHT,
        backgroundColor: selected ? theme.surfaceAlt : 'transparent',
        borderRadius: radius.sm,
      }}>
      <View style={{ width: LABEL_WIDTH, paddingLeft: space.xs + depth * 8 }}>
        <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>
          {span.attempt > 1 ? `${span.name} ·${span.attempt}` : span.name}
        </Text>
      </View>

      <View style={{ flex: 1, height: ROW_HEIGHT, justifyContent: 'center' }}>
        <View
          style={{
            position: 'absolute',
            left,
            width,
            height: 13,
            borderRadius: 3,
            backgroundColor: isError ? `${theme.danger}33` : `${color}CC`,
            borderWidth: isError ? 1 : 0,
            borderColor: theme.danger,
            // An unclosed span is still running; a solid bar would imply it
            // finished at the current edge of the window.
            opacity: isOpen ? 0.55 : 1,
          }}
        />
        {span.chaosInjected ? (
          <View
            accessibilityLabel={`chaos: ${span.chaosInjected}`}
            style={{
              position: 'absolute',
              left: Math.max(0, left - 3),
              width: 6,
              height: 6,
              borderRadius: 3,
              top: 4,
              backgroundColor: theme.danger,
            }}
          />
        ) : null}
      </View>

      <Text
        style={[
          type.caption,
          { color: theme.textFaint, width: 52, textAlign: 'right', paddingRight: space.xs },
        ]}
        numberOfLines={1}>
        {formatDuration(endedAt - span.startedAt)}
      </Text>
    </Pressable>
  );
});

export function SpanTimeline({
  run,
  selectedSpanId,
  onSelect,
  maxHeight,
}: {
  run: Run;
  selectedSpanId?: string | null;
  onSelect: (span: Span) => void;
  maxHeight?: number;
}) {
  const theme = useTheme();
  const [trackWidth, setTrackWidth] = useState(0);

  const window = useMemo(() => timelineWindow(run), [run]);

  const rows = useMemo(() => {
    const byId = new Map(run.spans.map((span) => [span.id, span]));
    return [...run.spans]
      .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
      .map((span) => ({ span, depth: depthOf(span, byId) }));
  }, [run.spans]);

  const renderItem = useCallback(
    ({ item }: { item: { span: Span; depth: number } }) => (
      <TimelineRow
        span={item.span}
        depth={item.depth}
        window={window}
        trackWidth={trackWidth}
        selected={selectedSpanId === item.span.id}
        onSelect={onSelect}
      />
    ),
    [window, trackWidth, selectedSpanId, onSelect],
  );

  if (run.spans.length === 0) {
    return (
      <Text style={[type.caption, { color: theme.textFaint, paddingVertical: space.lg }]}>
        No spans yet.
      </Text>
    );
  }

  return (
    <View>
      <View style={{ flexDirection: 'row', marginBottom: space.xs }}>
        <View style={{ width: LABEL_WIDTH }} />
        <View
          style={{ flex: 1 }}
          onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}>
          <View
            style={{
              height: StyleSheet.hairlineWidth,
              backgroundColor: theme.border,
            }}
          />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={[type.caption, { color: theme.textFaint }]}>0ms</Text>
            <Text style={[type.caption, { color: theme.textFaint }]}>
              {formatDuration(window.durationMs)}
            </Text>
          </View>
        </View>
        <View style={{ width: 52 }} />
      </View>

      <FlatList
        data={rows}
        keyExtractor={(item) => item.span.id}
        renderItem={renderItem}
        scrollEnabled={Boolean(maxHeight)}
        style={maxHeight ? { maxHeight } : undefined}
        getItemLayout={(_, index) => ({
          length: ROW_HEIGHT,
          offset: ROW_HEIGHT * index,
          index,
        })}
        initialNumToRender={20}
        windowSize={7}
        removeClippedSubviews
      />
    </View>
  );
}

export { formatDuration };
