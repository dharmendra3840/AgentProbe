/**
 * The AgentProbe mark, drawn natively.
 *
 * Same geometry as assets/brand/mark.mjs, which renders the app icon — keep
 * the two in step. A trace waterfall (three staggered span bars) with a probe
 * cursor dropped through it, on recorder orange.
 *
 * On a solid tile the cursor's clear space is simply painted in the tile
 * colour, so no SVG mask is needed here.
 */

import { Text, View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';

import { fonts, space, useTheme } from '@/constants/design';

const BRAND_ORANGE = '#FF5B1F';
const INK = '#16130F';
const CREAM = '#FFF3E6';

const BARS: [number, number, number][] = [
  [236, 476, 372],
  [356, 752, 540],
  [520, 788, 708],
];
const BAR_H = 108;
const CURSOR_X = 616;
const CURSOR_W = 36;
const CURSOR_TOP = 244;
const CURSOR_BOTTOM = 818;
const KNOB_R = 50;
const GAP = 22;

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Rect width={1024} height={1024} rx={232} fill={BRAND_ORANGE} />
      {BARS.map(([x1, x2, y]) => (
        <Rect
          key={y}
          x={x1}
          y={y - BAR_H / 2}
          width={x2 - x1}
          height={BAR_H}
          rx={BAR_H / 2}
          fill={INK}
        />
      ))}
      <Rect
        x={CURSOR_X - CURSOR_W / 2 - GAP}
        y={0}
        width={CURSOR_W + GAP * 2}
        height={1024}
        fill={BRAND_ORANGE}
      />
      <Rect
        x={CURSOR_X - CURSOR_W / 2}
        y={CURSOR_TOP}
        width={CURSOR_W}
        height={CURSOR_BOTTOM - CURSOR_TOP}
        rx={CURSOR_W / 2}
        fill={CREAM}
      />
      <Circle cx={CURSOR_X} cy={CURSOR_TOP} r={KNOB_R + GAP} fill={BRAND_ORANGE} />
      <Circle cx={CURSOR_X} cy={CURSOR_TOP} r={KNOB_R} fill={CREAM} />
    </Svg>
  );
}

/** Mark plus the name, as an instrument label. */
export function BrandLockup({ size = 22 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel="AgentProbe"
      style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      <BrandMark size={size} />
      <Text
        style={{
          fontFamily: fonts.monoBold,
          fontSize: 13,
          letterSpacing: 1.4,
          color: theme.text,
        }}>
        AGENTPROBE
      </Text>
    </View>
  );
}
