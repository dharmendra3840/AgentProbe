/**
 * Shared UI primitives.
 *
 * Small and unopinionated on purpose: the interesting parts of this app are the
 * timeline and the eval report, and those are easier to reason about when the
 * surrounding chrome is boring and consistent.
 */

import { type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { radius, space, type, useTheme, type Palette } from '@/constants/design';

// ---------------------------------------------------------------------------

export function Screen({
  children,
  scroll = true,
  contentStyle,
}: {
  children: ReactNode;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const padding = { padding: space.lg, paddingBottom: space.xxl * 2.5 };

  if (!scroll) {
    return (
      <View style={[{ flex: 1, backgroundColor: theme.bg }, contentStyle]}>{children}</View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={[padding, contentStyle]}
      keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function Title({ children, sub }: { children: ReactNode; sub?: string }) {
  const theme = useTheme();
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.title, { color: theme.text }]}>{children}</Text>
      {sub ? (
        <Text style={[type.body, { color: theme.textMuted, marginTop: space.xs }]}>{sub}</Text>
      ) : null}
    </View>
  );
}

export function SectionHeader({ children, action }: { children: ReactNode; action?: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: space.xl,
        marginBottom: space.sm,
      }}>
      <Text style={[type.heading, { color: theme.text }]}>{children}</Text>
      {action}
    </View>
  );
}

export function Card({
  children,
  style,
  onPress,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    padding: space.lg,
  };

  if (!onPress) return <View style={[base, style]}>{children}</View>;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [base, pressed && { backgroundColor: theme.surfaceAlt }, style]}>
      {children}
    </Pressable>
  );
}

export function Badge({
  label,
  color,
  tone = 'solid',
}: {
  label: string;
  color: string;
  tone?: 'solid' | 'soft';
}) {
  const isSoft = tone === 'soft';
  return (
    <View
      style={{
        paddingHorizontal: space.sm,
        paddingVertical: 3,
        borderRadius: radius.pill,
        backgroundColor: isSoft ? 'transparent' : `${color}22`,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: color,
        alignSelf: 'flex-start',
      }}>
      <Text style={[type.caption, { color, letterSpacing: 0.3 }]}>{label}</Text>
    </View>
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
      style={{
        flex: 1,
        minWidth: 74,
        backgroundColor: emphasis ? theme.accentMuted : theme.surfaceAlt,
        borderRadius: radius.md,
        padding: space.md,
        borderWidth: emphasis ? StyleSheet.hairlineWidth : 0,
        borderColor: theme.accent,
      }}>
      <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
      <Text
        style={{
          fontSize: 20,
          fontWeight: '700',
          color: tone ?? theme.text,
          marginTop: 2,
          letterSpacing: -0.4,
        }}
        numberOfLines={1}>
        {value}
      </Text>
      {hint ? (
        <Text style={[type.caption, { color: theme.textFaint, marginTop: 1 }]} numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

export function StatRow({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>{children}</View>
  );
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  style,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const colors = buttonColors(variant, theme);
  const isDisabled = disabled || loading;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(isDisabled), busy: Boolean(loading) }}
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        {
          paddingVertical: space.md,
          paddingHorizontal: space.lg,
          borderRadius: radius.md,
          backgroundColor: colors.bg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: space.sm,
          opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1,
        },
        style,
      ]}>
      {loading ? <ActivityIndicator size="small" color={colors.text} /> : null}
      <Text style={[type.label, { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}

function buttonColors(variant: 'primary' | 'secondary' | 'danger', theme: Palette) {
  if (variant === 'primary') {
    return { bg: theme.accent, border: theme.accent, text: '#FFFFFF' };
  }
  if (variant === 'danger') {
    return { bg: 'transparent', border: theme.danger, text: theme.danger };
  }
  return { bg: theme.surfaceAlt, border: theme.border, text: theme.text };
}

export function Chip({
  label,
  selected,
  onPress,
  color,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  color?: string;
}) {
  const theme = useTheme();
  const active = color ?? theme.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        paddingHorizontal: space.md,
        paddingVertical: space.sm - 2,
        borderRadius: radius.pill,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: selected ? active : theme.border,
        backgroundColor: selected ? `${active}1F` : theme.surface,
      }}>
      <Text style={[type.caption, { color: selected ? active : theme.textMuted }]}>{label}</Text>
    </Pressable>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>{children}</View>
  );
}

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
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        paddingVertical: 5,
        gap: space.lg,
      }}>
      <Text style={[type.caption, { color: theme.textMuted }]}>{label}</Text>
      <Text
        style={[
          mono ? type.mono : type.caption,
          { color: color ?? theme.text, flexShrink: 1, textAlign: 'right' },
        ]}>
        {value}
      </Text>
    </View>
  );
}

export function CodeBlock({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      style={{
        backgroundColor: theme.surfaceAlt,
        borderRadius: radius.sm,
        maxHeight: 260,
        marginTop: space.xs,
      }}
      contentContainerStyle={{ padding: space.md }}>
      <Text style={[type.mono, { color: theme.textMuted }]}>{children}</Text>
    </ScrollView>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  const theme = useTheme();
  return (
    <View style={{ paddingVertical: space.xxl, alignItems: 'center', gap: space.xs }}>
      <Text style={[type.heading, { color: theme.textMuted }]}>{title}</Text>
      <Text style={[type.caption, { color: theme.textFaint, textAlign: 'center', maxWidth: 300 }]}>
        {body}
      </Text>
    </View>
  );
}

export function Divider() {
  const theme = useTheme();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.border,
        marginVertical: space.md,
      }}
    />
  );
}

export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  const theme = useTheme();
  const color = tone === 'warn' ? theme.warning : theme.info;
  return (
    <View
      style={{
        borderLeftWidth: 3,
        borderLeftColor: color,
        backgroundColor: `${color}14`,
        borderRadius: radius.sm,
        padding: space.md,
        marginTop: space.sm,
      }}>
      <Text style={[type.caption, { color: theme.textMuted, lineHeight: 18 }]}>{children}</Text>
    </View>
  );
}

export const textStyles = (theme: Palette): Record<string, TextStyle> => ({
  body: { ...type.body, color: theme.text },
  muted: { ...type.caption, color: theme.textMuted },
});
