/**
 * Shared UI primitives.
 *
 * Small and unopinionated on purpose: the interesting parts of this app are the
 * timeline and the eval report, and those are easier to reason about when the
 * surrounding chrome is boring and consistent.
 *
 * Three rules every primitive here follows, because each was broken somewhere
 * before this file owned them:
 *   - Content respects the safe area. Screens draw their own titles, so nothing
 *     else keeps a heading out from under the status bar or the notch.
 *   - Anything pressable is at least 44pt tall, or has hit slop that makes it so.
 *   - Anything pressable says what it is to a screen reader.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { type ComponentProps, type ReactElement, type ReactNode, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HIT_TARGET, radius, space, tint, type, useTheme, type Palette } from '@/constants/design';

import { toast } from './feedback';

export type IconName = ComponentProps<typeof Ionicons>['name'];

/** Keeps dense rows intact at large accessibility text sizes. */
const DENSE_FONT_SCALE = 1.35;

/** Reading width cap, so lines do not run edge to edge on a tablet or the web. */
const MAX_CONTENT_WIDTH = 760;

// ---------------------------------------------------------------------------
// Screen scaffolding
// ---------------------------------------------------------------------------

/**
 * Where a screen sits decides which insets it owns:
 *   - `tab`   — no navigator header, so the screen pads below the status bar;
 *               the tab bar already covers the bottom inset.
 *   - `stack` — the native header handles the top; the screen pads above the
 *               home indicator.
 */
export type ScreenInset = 'tab' | 'stack';

export function useScreenPadding(inset: ScreenInset): { paddingTop: number; paddingBottom: number } {
  const insets = useSafeAreaInsets();
  return inset === 'tab'
    ? { paddingTop: insets.top + space.md, paddingBottom: space.xxl }
    : { paddingTop: space.lg, paddingBottom: insets.bottom + space.xl };
}

export const screenContentStyle: ViewStyle = {
  paddingHorizontal: space.lg,
  width: '100%',
  maxWidth: MAX_CONTENT_WIDTH,
  alignSelf: 'center',
};

export function Screen({
  children,
  inset = 'tab',
  scroll = true,
  contentStyle,
  refreshControl,
}: {
  children: ReactNode;
  inset?: ScreenInset;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  refreshControl?: ReactElement<RefreshControlProps>;
}) {
  const theme = useTheme();
  const padding = useScreenPadding(inset);

  if (!scroll) {
    return (
      <View style={[{ flex: 1, backgroundColor: theme.bg }, padding, screenContentStyle, contentStyle]}>
        {children}
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[padding, screenContentStyle, contentStyle]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={refreshControl}>
      {children}
    </ScrollView>
  );
}

/** The large title each tab draws for itself, with room for one or two actions. */
export function ScreenHeader({
  title,
  sub,
  right,
}: {
  title: string;
  sub?: string;
  right?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ marginBottom: space.lg }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.sm,
          minHeight: HIT_TARGET,
        }}>
        <Text
          accessibilityRole="header"
          style={[type.title, { color: theme.text, flexShrink: 1 }]}
          numberOfLines={1}>
          {title}
        </Text>
        {right ? <View style={{ flexDirection: 'row', gap: space.xs }}>{right}</View> : null}
      </View>
      {sub ? <Text style={[type.body, { color: theme.textMuted }]}>{sub}</Text> : null}
    </View>
  );
}

export function SectionHeader({
  children,
  action,
  caption,
}: {
  children: ReactNode;
  action?: ReactNode;
  /** Small trailing detail next to the title, e.g. a count. */
  caption?: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: space.sm,
        marginTop: space.xl,
        marginBottom: space.sm,
        minHeight: 28,
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm, flexShrink: 1 }}>
        <Text accessibilityRole="header" style={[type.heading, { color: theme.text }]}>
          {children}
        </Text>
        {caption ? (
          <Text style={[type.caption, { color: theme.textFaint }]}>{caption}</Text>
        ) : null}
      </View>
      {action}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

export function Card({
  children,
  style,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  selected,
  testID,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Draws the accent border and reports the selected state. */
  selected?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.lg,
    borderWidth: selected ? 1.5 : StyleSheet.hairlineWidth,
    borderColor: selected ? theme.accent : theme.border,
    padding: space.lg,
  };

  if (!onPress) {
    return (
      <View style={[base, style]} testID={testID}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={selected === undefined ? undefined : { selected }}
      android_ripple={{ color: theme.surfaceAlt }}
      style={({ pressed }) => [
        base,
        // Clips the Android ripple to the rounded corners.
        { overflow: 'hidden' },
        pressed && { backgroundColor: theme.surfaceAlt },
        style,
      ]}>
      {children}
    </Pressable>
  );
}

export function Divider({ spacing = space.md }: { spacing?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.border,
        marginVertical: spacing,
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export function Badge({
  label,
  color,
  tone = 'solid',
  icon,
}: {
  label: string;
  color: string;
  tone?: 'solid' | 'soft';
  icon?: IconName;
}) {
  const isSoft = tone === 'soft';
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: space.sm,
        paddingVertical: 3,
        borderRadius: radius.pill,
        backgroundColor: isSoft ? 'transparent' : tint(color, 0.14),
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: tint(color, isSoft ? 0.7 : 0.45),
        alignSelf: 'flex-start',
      }}>
      {icon ? <Ionicons name={icon} size={12} color={color} /> : null}
      <Text
        maxFontSizeMultiplier={DENSE_FONT_SCALE}
        style={[type.tag, { color }]}
        numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function StatusDot({ color, size = 8 }: { color: string; size?: number }) {
  return (
    <View
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }}
    />
  );
}

export function StatTile({
  label,
  value,
  hint,
  tone,
  emphasis = false,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: string;
  emphasis?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}${hint ? `, ${hint}` : ''}`}
      style={{
        flex: 1,
        minWidth: 92,
        backgroundColor: emphasis ? theme.accentMuted : theme.surfaceAlt,
        borderRadius: radius.md,
        paddingVertical: space.md,
        paddingHorizontal: space.md,
        borderWidth: emphasis ? StyleSheet.hairlineWidth : 0,
        borderColor: theme.accent,
      }}>
      <Text
        maxFontSizeMultiplier={DENSE_FONT_SCALE}
        style={[type.caption, { color: theme.textMuted }]}
        numberOfLines={1}>
        {label}
      </Text>
      {/* Shrinks to fit rather than truncating: "cancelled" and "$0.0123"
          used to render as "canc…" and "$0.0…" in a four-across row. */}
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.65}
        maxFontSizeMultiplier={DENSE_FONT_SCALE}
        style={[type.stat, { color: tone ?? theme.text, marginTop: 2 }]}
        numberOfLines={1}>
        {value}
      </Text>
      {hint ? (
        <Text
          maxFontSizeMultiplier={DENSE_FONT_SCALE}
          style={[type.caption, { color: theme.textFaint, marginTop: 1 }]}
          numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

export function StatRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }, style]}>
      {children}
    </View>
  );
}

export function ProgressBar({
  value,
  color,
  label,
}: {
  /** 0..1 */
  value: number;
  color?: string;
  label?: string;
}) {
  const theme = useTheme();
  const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }}
      style={{
        height: 6,
        borderRadius: 3,
        backgroundColor: theme.surfaceAlt,
        overflow: 'hidden',
      }}>
      <View
        style={{
          width: `${clamped * 100}%`,
          height: '100%',
          borderRadius: 3,
          backgroundColor: color ?? theme.accent,
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  disabled,
  loading,
  style,
  testID,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: 'md' | 'sm';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityHint?: string;
}) {
  const theme = useTheme();
  const isDisabled = Boolean(disabled || loading);
  // Unavailable (not merely busy) primary buttons go neutral. Fading the
  // orange instead gives salmon on paper and mud on graphite, which reads as
  // a rendering fault rather than "not yet".
  const inactive = Boolean(disabled) && !loading;
  const colors =
    variant === 'primary' && inactive
      ? { bg: theme.surfaceAlt, border: theme.border, text: theme.textFaint }
      : buttonColors(variant, theme);
  const compact = size === 'sm';

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: Boolean(loading) }}
      onPress={onPress}
      disabled={isDisabled}
      hitSlop={compact ? 6 : 0}
      android_ripple={{ color: tint(colors.text, 0.16) }}
      style={({ pressed }) => [
        {
          minHeight: compact ? 34 : HIT_TARGET,
          paddingVertical: compact ? space.xs + 2 : space.sm + 2,
          paddingHorizontal: compact ? space.md : space.lg,
          borderRadius: radius.md,
          backgroundColor: colors.bg,
          borderWidth: variant === 'ghost' ? 0 : StyleSheet.hairlineWidth,
          borderColor: colors.border,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: space.sm,
          opacity: inactive
            ? variant === 'primary'
              ? 1
              : 0.45
            : loading
              ? 0.8
              : pressed
                ? 0.8
                : 1,
          overflow: 'hidden',
        },
        style,
      ]}>
      {loading ? (
        <ActivityIndicator size="small" color={colors.text} />
      ) : icon ? (
        <Ionicons name={icon} size={compact ? 16 : 18} color={colors.text} />
      ) : null}
      <Text style={[type.label, { color: colors.text }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function buttonColors(variant: ButtonVariant, theme: Palette) {
  switch (variant) {
    case 'primary':
      // Recorder orange with ink on top — the one place the brand colour fills.
      return { bg: theme.brand, border: theme.brand, text: theme.onBrand };
    case 'danger':
      return { bg: 'transparent', border: tint(theme.danger, 0.6), text: theme.danger };
    case 'ghost':
      return { bg: 'transparent', border: 'transparent', text: theme.accent };
    default:
      return { bg: theme.surfaceAlt, border: theme.border, text: theme.text };
  }
}

/** An icon-only action. The label is mandatory: an unlabelled icon is silent. */
export function IconButton({
  icon,
  label,
  onPress,
  color,
  size = 22,
  disabled,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  size?: number;
  disabled?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      onPress={onPress}
      disabled={disabled}
      android_ripple={{ color: theme.surfaceAlt, borderless: true, radius: HIT_TARGET / 2 }}
      style={({ pressed }) => ({
        width: HIT_TARGET,
        height: HIT_TARGET,
        borderRadius: HIT_TARGET / 2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
      })}>
      <Ionicons name={icon} size={size} color={color ?? theme.textMuted} />
    </Pressable>
  );
}

export function Chip({
  label,
  selected,
  onPress,
  color,
  count,
  disabled,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  color?: string;
  count?: number;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const active = color ?? theme.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count === undefined ? label : `${label}, ${count}`}
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      onPress={onPress}
      disabled={disabled}
      // 36pt tall on screen, 44pt to the finger.
      hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 36,
        paddingHorizontal: space.md,
        borderRadius: radius.pill,
        borderWidth: selected ? 1 : StyleSheet.hairlineWidth,
        borderColor: selected ? active : theme.borderStrong,
        backgroundColor: selected ? tint(active, 0.14) : theme.surface,
        opacity: disabled ? 0.45 : 1,
      }}>
      <Text
        maxFontSizeMultiplier={DENSE_FONT_SCALE}
        style={[type.label, { color: selected ? active : theme.textMuted }]}>
        {label}
      </Text>
      {count !== undefined ? (
        <Text
          maxFontSizeMultiplier={DENSE_FONT_SCALE}
          style={[
            type.caption,
            { color: selected ? active : theme.textFaint, fontVariant: ['tabular-nums'] },
          ]}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>{children}</View>
  );
}

/** One row of chips that scrolls sideways instead of wrapping onto more lines. */
export function ChipScroller({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Bleeds to the screen edge so the row visibly continues past it.
      style={{ marginHorizontal: -space.lg }}
      contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: 4 }}>
      {children}
    </ScrollView>
  );
}

export interface SegmentOption<T extends string | number> {
  label: string;
  value: T;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  disabled,
  accessibilityLabel,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  accessibilityLabel: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={{
        flexDirection: 'row',
        backgroundColor: theme.surfaceAlt,
        borderRadius: radius.md,
        padding: 3,
        opacity: disabled ? 0.5 : 1,
      }}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected, disabled: Boolean(disabled) }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={{
              flex: 1,
              minHeight: 38,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: space.sm,
              borderRadius: radius.md - 2,
              backgroundColor: selected ? theme.surfaceRaised : 'transparent',
              borderWidth: selected ? StyleSheet.hairlineWidth : 0,
              borderColor: theme.borderStrong,
            }}>
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              numberOfLines={1}
              style={[type.label, { color: selected ? theme.text : theme.textMuted }]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A full-width tappable row: title, optional detail, optional trailing node. */
export function ListRow({
  title,
  subtitle,
  right,
  onPress,
  selected,
  icon,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  icon?: IconName;
}) {
  const theme = useTheme();
  const body = (
    <>
      {icon ? <Ionicons name={icon} size={20} color={theme.textMuted} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[type.label, { color: theme.text }]}>{title}</Text>
        {subtitle ? (
          <Text style={[type.caption, { color: theme.textMuted, marginTop: 2 }]}>{subtitle}</Text>
        ) : null}
      </View>
      {right}
      {selected ? <Ionicons name="checkmark" size={20} color={theme.accent} /> : null}
    </>
  );
  const rowStyle: ViewStyle = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: HIT_TARGET + 4,
    paddingVertical: space.sm,
  };

  if (!onPress) return <View style={rowStyle}>{body}</View>;

  return (
    <Pressable
      accessibilityRole={selected === undefined ? 'button' : 'radio'}
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, pressed && { opacity: 0.6 }]}>
      {body}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export function KeyValue({
  label,
  value,
  mono,
  color,
}: {
  label: string;
  value: string;
  mono?: boolean;
  color?: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        paddingVertical: 6,
        gap: space.lg,
      }}>
      <Text style={[type.caption, { color: theme.textMuted }]}>{label}</Text>
      <Text
        selectable
        style={[
          mono ? type.mono : type.caption,
          {
            color: color ?? theme.text,
            flexShrink: 1,
            textAlign: 'right',
            fontVariant: ['tabular-nums'],
          },
        ]}>
        {value}
      </Text>
    </View>
  );
}

/** Raw text in a monospace block, with a copy action when it is labelled. */
export function CodeBlock({ children, label }: { children: string; label?: string }) {
  const theme = useTheme();
  return (
    <View>
      {label ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            minHeight: 34,
          }}>
          <Text style={[type.overline, { color: theme.textMuted }]}>{label}</Text>
          <Button
            label="Copy"
            icon="copy-outline"
            variant="ghost"
            size="sm"
            onPress={() => {
              void Clipboard.setStringAsync(children).then(() => toast(`${label} copied`));
            }}
          />
        </View>
      ) : null}
      <ScrollView
        horizontal
        style={{
          backgroundColor: theme.surfaceAlt,
          borderRadius: radius.sm,
          maxHeight: 280,
        }}
        contentContainerStyle={{ padding: space.md }}>
        <Text selectable style={[type.mono, { color: theme.text }]}>
          {children}
        </Text>
      </ScrollView>
    </View>
  );
}

export function EmptyState({
  title,
  body,
  icon,
  action,
}: {
  title: string;
  body: string;
  icon?: IconName;
  action?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ paddingVertical: space.xxl, alignItems: 'center', gap: space.sm }}>
      {icon ? (
        <View
          style={{
            width: 56,
            height: 56,
            borderRadius: 28,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.surfaceAlt,
            marginBottom: space.xs,
          }}>
          <Ionicons name={icon} size={26} color={theme.textFaint} />
        </View>
      ) : null}
      <Text style={[type.heading, { color: theme.text, textAlign: 'center' }]}>{title}</Text>
      <Text style={[type.body, { color: theme.textMuted, textAlign: 'center', maxWidth: 320 }]}>
        {body}
      </Text>
      {action ? <View style={{ marginTop: space.sm }}>{action}</View> : null}
    </View>
  );
}

type NoteTone = 'info' | 'warn' | 'danger' | 'success';

export function Note({
  children,
  tone = 'info',
  title,
  action,
  onDismiss,
}: {
  children: ReactNode;
  tone?: NoteTone;
  title?: string;
  action?: ReactNode;
  onDismiss?: () => void;
}) {
  const theme = useTheme();
  const color = {
    info: theme.info,
    warn: theme.warning,
    danger: theme.danger,
    success: theme.success,
  }[tone];
  const icon: IconName = {
    info: 'information-circle-outline' as const,
    warn: 'warning-outline' as const,
    danger: 'alert-circle-outline' as const,
    success: 'checkmark-circle-outline' as const,
  }[tone];

  return (
    <View
      accessibilityRole={tone === 'danger' || tone === 'warn' ? 'alert' : undefined}
      style={{
        flexDirection: 'row',
        gap: space.sm,
        borderRadius: radius.md,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: tint(color, 0.4),
        backgroundColor: tint(color, 0.1),
        padding: space.md,
        marginTop: space.sm,
      }}>
      <Ionicons name={icon} size={18} color={color} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: space.xs }}>
        {title ? <Text style={[type.label, { color: theme.text }]}>{title}</Text> : null}
        <Text style={[type.caption, { color: theme.textMuted }]}>{children}</Text>
        {action ? <View style={{ alignItems: 'flex-start', marginTop: 2 }}>{action}</View> : null}
      </View>
      {onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={onDismiss}
          hitSlop={12}
          style={{ alignSelf: 'flex-start' }}>
          <Ionicons name="close" size={18} color={theme.textFaint} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** A titled section that starts closed, for detail most readers skip. */
export function Collapsible({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: HIT_TARGET,
        }}>
        <Text style={[type.overline, { color: theme.textMuted }]}>{title}</Text>
        <Ionicons
          name={open ? 'chevron-up' : 'chevron-down'}
          size={18}
          color={theme.textFaint}
        />
      </Pressable>
      {open ? children : null}
    </View>
  );
}
