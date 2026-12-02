/**
 * The five tabs, matching the five modules in the PRD.
 *
 * Each screen draws its own large title, so the navigator header is off — it
 * would be a second copy of the same word stacked above it. That makes each
 * screen responsible for the top safe-area inset; `Screen` in
 * `components/ui/primitives` handles it.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/js-tabs';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/constants/design';
import { resolveProfile } from '@/core/chaos/engine';
import { useEvals } from '@/state/evals';
import { useRuns } from '@/state/runs';
import { useSettings } from '@/state/settings';

type IconName = ComponentProps<typeof Ionicons>['name'];

interface TabIconState {
  color: ColorValue;
  size: number;
  focused: boolean;
}

/** Filled when the tab is active — state carried by shape, not colour alone. */
function tabIcon(outline: IconName, filled: IconName) {
  function TabIcon({ color, size, focused }: TabIconState) {
    return <Ionicons name={focused ? filled : outline} color={color} size={size} />;
  }
  return TabIcon;
}

export default function TabsLayout() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const agentBusy = useRuns((state) => state.isRunning);
  const evalsBusy = useEvals((state) => state.isRunning);
  const chaosActive = useSettings((state) =>
    Boolean(resolveProfile(state.chaosProfileId, state.customChaos)),
  );

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.textFaint,
        tabBarStyle: {
          backgroundColor: theme.surface,
          borderTopColor: theme.border,
          // With a home indicator or gesture bar the navigator pads the bar
          // itself. With no bottom inset (three-button navigation, the web)
          // the labels sit flush against the screen edge and their
          // descenders are clipped, so give them a few points.
          ...(insets.bottom === 0 ? { height: 56, paddingBottom: 6 } : null),
        },
        tabBarHideOnKeyboard: true,
        tabBarBadgeStyle: {
          backgroundColor: theme.accent,
          minWidth: 10,
          maxHeight: 10,
          borderRadius: 5,
          marginTop: 2,
        },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'Agent',
          tabBarIcon: tabIcon('chatbubbles-outline', 'chatbubbles'),
          // A dot while work is in flight, so leaving the tab does not hide it.
          tabBarBadge: agentBusy ? '' : undefined,
        }}
      />
      <Tabs.Screen
        name="traces"
        options={{
          title: 'Traces',
          tabBarIcon: tabIcon('git-branch-outline', 'git-branch'),
        }}
      />
      <Tabs.Screen
        name="evals"
        options={{
          title: 'Evals',
          tabBarIcon: tabIcon('checkmark-done-outline', 'checkmark-done'),
          tabBarBadge: evalsBusy ? '' : undefined,
        }}
      />
      <Tabs.Screen
        name="chaos"
        options={{
          title: 'Chaos',
          tabBarIcon: tabIcon('flash-outline', 'flash'),
          // Fault injection silently changes every run and every measurement;
          // it should be visible from any tab that it is switched on.
          tabBarBadge: chaosActive ? '' : undefined,
          tabBarBadgeStyle: {
            backgroundColor: theme.danger,
            minWidth: 10,
            maxHeight: 10,
            borderRadius: 5,
            marginTop: 2,
          },
        }}
      />
      <Tabs.Screen
        name="dashboard"
        options={{
          title: 'Dashboard',
          tabBarIcon: tabIcon('stats-chart-outline', 'stats-chart'),
        }}
      />
    </Tabs>
  );
}
