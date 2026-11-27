/**
 * Screen-level error boundary (PRD FR-7.1, FR-7.2).
 *
 * A render crash in a reliability console that shows a white screen is a
 * particular kind of embarrassing. Every screen is wrapped, so a bad trace
 * payload takes out one screen and offers a recovery action instead of the app.
 *
 * The captured stack is shown inline rather than only logged: on a physical
 * device with no debugger attached, an on-screen stack is the only stack.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Appearance, Pressable, ScrollView, Text, View } from 'react-native';

import { HIT_TARGET, palettes, radius, space, type } from '@/constants/design';
import { recordCrash } from '@/runtime/crash-log';

interface Props {
  children: ReactNode;
  /** Screen name, so the recovery card says which screen failed. */
  label: string;
}

interface State {
  error: Error | null;
  stack: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, stack: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ stack: info.componentStack ?? null });
    recordCrash(this.props.label, error, info.componentStack ?? error.stack ?? undefined);
    console.error(`[${this.props.label}] render crash`, error);
  }

  private reset = () => this.setState({ error: null, stack: null });

  render() {
    const { error, stack } = this.state;
    if (!error) return this.props.children;

    // Read straight from the platform rather than through a hook: a boundary
    // is a class, and a broken screen must not depend on more React working.
    // It still follows the user's theme — a dark panel flashing up in a light
    // app looks like a second failure.
    const theme = palettes[Appearance.getColorScheme() === 'dark' ? 'dark' : 'light'];

    return (
      <View
        style={{
          flex: 1,
          backgroundColor: theme.bg,
          padding: space.lg,
          paddingTop: space.xxl * 2,
        }}>
        <View
          accessibilityRole="alert"
          style={{
            backgroundColor: theme.surface,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: theme.danger,
            padding: space.lg,
            gap: space.sm,
          }}>
          <Text style={[type.heading, { color: theme.danger }]}>
            {this.props.label} stopped rendering
          </Text>
          <Text style={[type.body, { color: theme.textMuted }]}>{error.message}</Text>
          <Text style={[type.caption, { color: theme.textFaint }]}>
            The rest of the app is unaffected, and this has been added to the crash log on the
            Dashboard.
          </Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Try again"
            onPress={this.reset}
            style={({ pressed }) => ({
              minHeight: HIT_TARGET,
              marginTop: space.sm,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.md,
              backgroundColor: theme.accent,
              opacity: pressed ? 0.8 : 1,
            })}>
            <Text style={[type.label, { color: theme.onAccent }]}>Try again</Text>
          </Pressable>
        </View>

        {stack ? (
          <ScrollView
            style={{
              marginTop: space.md,
              backgroundColor: theme.surfaceAlt,
              borderRadius: radius.sm,
            }}
            contentContainerStyle={{ padding: space.md }}>
            <Text selectable style={[type.mono, { color: theme.textMuted }]}>
              {stack.trim()}
            </Text>
          </ScrollView>
        ) : null}
      </View>
    );
  }
}

/**
 * Global handlers for the two crash paths React boundaries cannot see:
 * exceptions outside render and unhandled promise rejections.
 */
export function installGlobalErrorHandlers() {
  const globalAny = globalThis as unknown as {
    ErrorUtils?: {
      getGlobalHandler: () => (error: Error, isFatal?: boolean) => void;
      setGlobalHandler: (handler: (error: Error, isFatal?: boolean) => void) => void;
    };
    __agentprobeHandlersInstalled?: boolean;
  };

  if (globalAny.__agentprobeHandlersInstalled) return;
  globalAny.__agentprobeHandlersInstalled = true;

  const errorUtils = globalAny.ErrorUtils;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      recordCrash(isFatal ? 'fatal' : 'uncaught', error, error?.stack);
      previous(error, isFatal);
    });
  }

  const rejectionTracking = globalThis as unknown as {
    addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  };
  rejectionTracking.addEventListener?.('unhandledrejection', (event) => {
    const reason = (event as { reason?: unknown }).reason;
    const error = reason instanceof Error ? reason : new Error(String(reason));
    recordCrash('unhandled rejection', error, error.stack);
  });
}
