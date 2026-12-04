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

import { IBMPlexMono_400Regular } from '@expo-google-fonts/ibm-plex-mono/400Regular';
import { IBMPlexMono_500Medium } from '@expo-google-fonts/ibm-plex-mono/500Medium';
import { IBMPlexMono_600SemiBold } from '@expo-google-fonts/ibm-plex-mono/600SemiBold';
import { IBMPlexSans_600SemiBold } from '@expo-google-fonts/ibm-plex-sans/600SemiBold';
import { IBMPlexSans_700Bold } from '@expo-google-fonts/ibm-plex-sans/700Bold';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';

import { installGlobalErrorHandlers } from '@/components/error-boundary';
import { ToastHost } from '@/components/ui/feedback';
import { fonts, palettes } from '@/constants/design';
import { hydrateCrashLog } from '@/runtime/crash-log';
import { useUpdates } from '@/state/updates';
import { useRuns, watchConnectivity } from '@/state/runs';
import { useSettings } from '@/state/settings';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const theme = palettes[scheme];
  const hydrate = useSettings((state) => state.hydrate);
  const [booted, setBooted] = useState(false);

  // Five local font files, read from the bundle, not the network. A load
  // error is not fatal: text falls back to the system face.
  const [fontsLoaded, fontError] = useFonts({
    [fonts.display]: IBMPlexSans_700Bold,
    [fonts.heading]: IBMPlexSans_600SemiBold,
    [fonts.mono]: IBMPlexMono_400Regular,
    [fonts.monoMedium]: IBMPlexMono_500Medium,
    [fonts.monoBold]: IBMPlexMono_600SemiBold,
  });
  const fontsReady = fontsLoaded || Boolean(fontError);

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
        setBooted(true);
      }

      if (cancelled) return;
      unwatch = watchConnectivity();
      // Anything queued while the app was closed goes out now.
      void useRuns.getState().flushQueue();
      // After boot, never before it: a slow network must not hold the splash.
      // At most once a day, and it only looks; nothing downloads unasked.
      void useUpdates.getState().load().catch(() => {});
    })();

    return () => {
      cancelled = true;
      unwatch?.();
    };
  }, [hydrate]);

  // The splash stays up until both settings and fonts are in, so the first
  // frame is already in the right face rather than flashing the system one.
  useEffect(() => {
    if (booted && fontsReady) void SplashScreen.hideAsync().catch(() => {});
  }, [booted, fontsReady]);

  const navigationTheme = scheme === 'dark' ? DarkTheme : DefaultTheme;

  if (!fontsReady) return null;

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
          headerTitleStyle: { color: theme.text, fontFamily: fonts.heading },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: theme.bg },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="trace/[id]" options={{ title: 'Trace' }} />
        <Stack.Screen name="suites" options={{ title: 'Suites' }} />
        <Stack.Screen name="suite/[id]/index" options={{ title: 'Suite' }} />
        <Stack.Screen name="suite/[id]/case/[caseId]" options={{ title: 'Case' }} />
        <Stack.Screen
          name="settings"
          options={{ title: 'Settings', presentation: 'modal' }}
        />
      </Stack>
      <ToastHost />
    </ThemeProvider>
  );
}
