/**
 * Root layout: a stack that holds the tab bar and the two screens that push on
 * top of it.
 *
 *   (tabs)       Agent · Traces · Evals · Chaos · Dashboard
 *   trace/[id]   one run, opened from Traces or from the Agent screen
 *   settings     model source and proxy, presented as a modal
 *
 * The detail screens live in the stack rather than as hidden tabs because a
 * hidden tab is not a destination you can leave: it has no header and no back
 * control, the Android back button jumps to the first tab instead of where you
 * came from, and one screen instance is reused for every trace — so a replay
 * diff from the last trace stays on screen under the next one. A stack push
 * gets a fresh screen, a native header, and the platform's own back gesture.
 *
 * Boot work is deliberately tiny — hydrate settings, install crash handlers,
 * start the connectivity watcher — because NFR-1 puts cold start under two
 * seconds and anything awaited here is on that path. Database reads happen
 * lazily inside each screen instead.
 */

import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';

import { installGlobalErrorHandlers } from '@/components/error-boundary';
import { ToastHost } from '@/components/ui/feedback';
import { palettes } from '@/constants/design';
import { hydrateCrashLog } from '@/runtime/crash-log';
import { useRuns, watchConnectivity } from '@/state/runs';
import { useSettings } from '@/state/settings';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const theme = palettes[scheme];
  const hydrate = useSettings((state) => state.hydrate);

  useEffect(() => {
    installGlobalErrorHandlers();

    let cancelled = false;
    let unwatch: (() => void) | undefined;

    void (async () => {
      try {
        await hydrate();
        await hydrateCrashLog();
        await useRuns.getState().refreshQueue();
      } catch (err) {
        // Local storage being unavailable must not strand the app behind its
        // splash screen. Screens load their own data and report their own
        // failures; boot only has to get out of the way.
        console.warn('[boot] local store unavailable', err);
      } finally {
        await SplashScreen.hideAsync().catch(() => {});
      }

      if (cancelled) return;
      unwatch = watchConnectivity();
      // Anything queued while the app was closed goes out now.
      void useRuns.getState().flushQueue();
    })();

    return () => {
      cancelled = true;
      unwatch?.();
    };
  }, [hydrate]);

  const navigationTheme = scheme === 'dark' ? DarkTheme : DefaultTheme;

  return (
    <ThemeProvider
      value={{
        ...navigationTheme,
        colors: {
          ...navigationTheme.colors,
          background: theme.bg,
          card: theme.surface,
          text: theme.text,
          border: theme.border,
          primary: theme.accent,
        },
      }}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.surface },
          headerTintColor: theme.accent,
          headerTitleStyle: { color: theme.text },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: theme.bg },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="trace/[id]" options={{ title: 'Trace' }} />
        <Stack.Screen
          name="settings"
          options={{ title: 'Settings', presentation: 'modal' }}
        />
      </Stack>
      <ToastHost />
    </ThemeProvider>
  );
}
