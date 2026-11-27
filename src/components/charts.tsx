/**
 * Dashboard charts (PRD FR-6.1 - FR-6.4).
 *
 * Two shapes only, and both are chosen for what the reader needs to *do*:
 * a ranked bar list answers "which failure dominates" at a glance, and a trend
 * line answers "is this getting better or worse". Anything fancier would be
 * decoration on a screen whose job is a judgement call about shipping.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Polyline } from 'react-native-svg';

import { radius, space, tint, type, useTheme } from '@/constants/design';

export interface BarDatum {
  label: string;
  value: number;
  color?: string;
  hint?: string;
}

export function BarList({
  data,
  emptyLabel = 'Nothing recorded yet.',
  formatValue = (value: number) => String(value),
  /** Keep the given order instead of ranking largest first (e.g. p50 → p99). */
  ranked = true,
}: {
  data: BarDatum[];
  emptyLabel?: string;
  formatValue?: (value: number) => string;
  ranked?: boolean;
}) {
  const theme = useTheme();
  const rows = ranked
    ? [...data].filter((datum) => datum.value > 0).sort((a, b) => b.value - a.value)
    : data;

  if (rows.length === 0) {
    return <Text style={[type.caption, { color: theme.textFaint }]}>{emptyLabel}</Text>;
  }

  const max = Math.max(...rows.map((datum) => datum.value), 0);

  return (
    <View style={{ gap: space.md }}>
      {rows.map((datum) => (
        <View
          key={datum.label}
          accessible
          accessibilityLabel={`${datum.label}: ${formatValue(datum.value)}${
            datum.hint ? `, ${datum.hint}` : ''
          }`}
          style={{ gap: 5 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.md }}>
            <Text
              style={[type.caption, { color: theme.textMuted, flexShrink: 1 }]}
              numberOfLines={1}>
              {datum.label}
            </Text>
            <Text style={[type.caption, { color: theme.text, fontVariant: ['tabular-nums'] }]}>
              {formatValue(datum.value)}
            </Text>
          </View>
          <View
            style={{
              height: 8,
              borderRadius: 4,
              backgroundColor: theme.surfaceAlt,
              overflow: 'hidden',
            }}>
            <View
              style={{
                // Proportional to the largest bar, not to the total: the
                // question is "which is worst", not "what share of the whole".
                width: `${max > 0 ? Math.max(2, (datum.value / max) * 100) : 0}%`,
                height: '100%',
                borderRadius: 4,
                backgroundColor: datum.color ?? theme.accent,
              }}
            />
          </View>
          {datum.hint ? (
            <Text style={[type.caption, { color: theme.textFaint }]}>{datum.hint}</Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const CHART_PADDING = 6;

export function TrendLine({
  values,
  color,
  height = 72,
  /** Domain maximum; pass 1 for rates so the axis does not rescale per render. */
  max,
  formatValue = (value: number) => String(value),
  emptyLabel = 'Run the suite twice to see a trend.',
  accessibilityLabel,
}: {
  values: number[];
  color?: string;
  height?: number;
  max?: number;
  formatValue?: (value: number) => string;
  emptyLabel?: string;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const stroke = color ?? theme.accent;
  // Drawn in real pixels once the width is known. Stretching a fixed viewBox
  // to fit would be simpler, but it stretches everything in it — the marker on
  // the latest point came out as a flat ellipse three times wider than tall.
  const [width, setWidth] = useState(0);

  if (values.length < 2) {
    return (
      <View
        style={{
          height,
          borderRadius: radius.sm,
          backgroundColor: theme.surfaceAlt,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: space.md,
        }}>
        <Text style={[type.caption, { color: theme.textFaint, textAlign: 'center' }]}>
          {values.length === 1 ? `${formatValue(values[0])} — one more run draws a trend.` : emptyLabel}
        </Text>
      </View>
    );
  }

  const domainMax = max ?? Math.max(...values, Number.EPSILON);
  const innerHeight = height - CHART_PADDING * 2;
  const innerWidth = Math.max(0, width - CHART_PADDING * 2);
  const stepX = innerWidth / (values.length - 1);

  const points = values.map((value, index) => ({
    x: CHART_PADDING + index * stepX,
    y: CHART_PADDING + innerHeight - (Math.min(value, domainMax) / domainMax) * innerHeight,
  }));
  const last = points[points.length - 1];
  const line = points.map((point) => `${point.x},${point.y}`).join(' ');
  const baselineY = CHART_PADDING + innerHeight;
  const area =
    `M ${points[0].x},${baselineY} ` +
    points.map((point) => `L ${point.x},${point.y}`).join(' ') +
    ` L ${last.x},${baselineY} Z`;

  const first = values[0];
  const latest = values[values.length - 1];
  const direction = latest > first ? 'up' : latest < first ? 'down' : 'flat';

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        `${accessibilityLabel ?? 'Trend'}: ${values.length} points, ` +
        `from ${formatValue(first)} to ${formatValue(latest)}, ${direction}`
      }
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{
        height,
        backgroundColor: theme.surfaceAlt,
        borderRadius: radius.sm,
        overflow: 'hidden',
      }}>
      {width > 0 ? (
        <Svg width={width} height={height}>
          <Line
            x1={CHART_PADDING}
            y1={CHART_PADDING + innerHeight / 2}
            x2={width - CHART_PADDING}
            y2={CHART_PADDING + innerHeight / 2}
            stroke={theme.border}
            strokeWidth={1}
            strokeDasharray="3 4"
          />
          <Path d={area} fill={tint(stroke, 0.12)} />
          <Polyline
            points={line}
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <Circle cx={last.x} cy={last.y} r={3.5} fill={stroke} />
        </Svg>
      ) : null}
    </View>
  );
}
