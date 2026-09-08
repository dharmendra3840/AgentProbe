/**
 * Root layout: five tabs matching the five modules in the PRD.
 *
 * Boot work is deliberately tiny — hydrate settings, install crash handlers,
 * start the connectivity watcher — because NFR-1 puts cold start under two
 * seconds and anything awaited here is on that path. Database reads happen
 * lazily inside each screen instead.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { DarkTheme, DefaultTheme, Tabs, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';

import { installGlobalErrorHandlers } from '@/components/error-boundary';
import { palettes } from '@/constants/design';
import { useRuns, watchConnectivity } from '@/state/runs';
import { useSettings } from '@/state/settings';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const theme = palettes[scheme];
  const hydrate = useSettings((state) => state.hydrate);

  useEffect(() => {
    installGlobalErrorHandlers();

    let unwatch: (() => void) | undefined;
    void (async () => {
      await hydrate();
      await useRuns.getState().refreshQueue();
      unwatch = watchConnectivity();
      // Anything queued while the app was closed goes out now.
      void useRuns.getState().flushQueue();
      await SplashScreen.hideAsync();
    })();

    return () => unwatch?.();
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
      <Tabs
        screenOptions={{
          // Each screen draws its own <Title>; the navigator header would be a
          // second copy of the same word stacked above it.
          headerShown: false,
          headerShadowVisible: false,
          tabBarActiveTintColor: theme.accent,
          tabBarInactiveTintColor: theme.textFaint,
          tabBarStyle: { backgroundColor: theme.surface, borderTopColor: theme.border },
        }}>
        <Tabs.Screen
          name="index"
          options={{
            title: 'Agent',
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="chatbubbles-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="traces"
          options={{
            title: 'Traces',
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="git-branch-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="evals"
          options={{
            title: 'Evals',
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="checkmark-done-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="chaos"
          options={{
            title: 'Chaos',
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="flash-outline" color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="dashboard"
          options={{
            title: 'Dashboard',
            tabBarIcon: ({ color, size }) => (
              <Ionicons name="stats-chart-outline" color={color} size={size} />
            ),
          }}
        />
        {/* Detail route, reachable from Traces but not a tab of its own. */}
        <Tabs.Screen name="trace/[id]" options={{ href: null, title: 'Trace' }} />
      </Tabs>
    </ThemeProvider>
  );
}
