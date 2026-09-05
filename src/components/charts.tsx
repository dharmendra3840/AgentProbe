/**
 * Dashboard charts (PRD FR-6.1 - FR-6.3).
 *
 * Two shapes only, and both are chosen for what the reader needs to *do*:
 * a ranked bar list answers "which failure dominates" at a glance, and a trend
 * line answers "is this getting better or worse". Anything fancier would be
 * decoration on a screen whose job is a judgement call about shipping.
 */

import { Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';

import { radius, space, type, useTheme } from '@/constants/design';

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
}: {
  data: BarDatum[];
  emptyLabel?: string;
  formatValue?: (value: number) => string;
}) {
  const theme = useTheme();
  const ranked = [...data].filter((datum) => datum.value > 0).sort((a, b) => b.value - a.value);

  if (ranked.length === 0) {
    return <Text style={[type.caption, { color: theme.textFaint }]}>{emptyLabel}</Text>;
  }

  const max = Math.max(...ranked.map((datum) => datum.value));

  return (
    <View style={{ gap: space.sm }}>
      {ranked.map((datum) => (
        <View key={datum.label} style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>
              {datum.label}
            </Text>
            <Text style={[type.caption, { color: theme.text }]}>{formatValue(datum.value)}</Text>
          </View>
          <View
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: theme.surfaceAlt,
              overflow: 'hidden',
            }}>
            <View
              style={{
                // Proportional to the largest bar, not to the total: the
                // question is "which is worst", not "what share of the whole".
                width: `${Math.max(2, (datum.value / max) * 100)}%`,
                height: '100%',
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

export function TrendLine({
  values,
  color,
  height = 64,
  /** Domain maximum; pass 1 for rates so the axis does not rescale per render. */
  max,
  emptyLabel = 'Run the suite twice to see a trend.',
}: {
  values: number[];
  color?: string;
  height?: number;
  max?: number;
  emptyLabel?: string;
}) {
  const theme = useTheme();
  const stroke = color ?? theme.accent;

  if (values.length < 2) {
    return <Text style={[type.caption, { color: theme.textFaint }]}>{emptyLabel}</Text>;
  }

  // A fixed viewBox with preserveAspectRatio="none" lets the SVG scale to any
  // container width without measuring layout first.
  const width = 100;
  const domainMax = max ?? Math.max(...values, 1);
  const stepX = width / (values.length - 1);

  const points = values.map((value, index) => {
    const x = index * stepX;
    const y = height - (Math.min(value, domainMax) / domainMax) * (height - 6) - 3;
    return { x, y };
  });

  const last = points[points.length - 1];

  return (
    <View style={{ height, backgroundColor: theme.surfaceAlt, borderRadius: radius.sm }}>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <Line
          x1={0}
          y1={height / 2}
          x2={width}
          y2={height / 2}
          stroke={theme.border}
          strokeWidth={0.5}
        />
        <Polyline
          points={points.map((point) => `${point.x},${point.y}`).join(' ')}
          fill="none"
          stroke={stroke}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
        <Circle cx={last.x} cy={last.y} r={2} fill={stroke} vectorEffect="non-scaling-stroke" />
      </Svg>
    </View>
  );
}

export function Sparkbars({
  values,
  color,
  height = 40,
}: {
  values: number[];
  color?: string;
  height?: number;
}) {
  const theme = useTheme();
  if (values.length === 0) return null;

  const max = Math.max(...values, 1);

  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height }}>
      {values.map((value, index) => (
        <View
          key={index}
          style={{
            flex: 1,
            height: Math.max(2, (value / max) * height),
            borderRadius: 2,
            backgroundColor: color ?? theme.accent,
          }}
        />
      ))}
    </View>
  );
}
