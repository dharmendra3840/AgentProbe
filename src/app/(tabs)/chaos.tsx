/**
 * Chaos Lab (PRD FR-5.1 - FR-5.4).
 *
 * One decision lives here — which fault profile is active — and it changes the
 * meaning of every number on every other tab. So the screen states the current
 * profile first, in words, and says exactly where it applies; a fault injector
 * left on by accident is the fastest way to distrust a correct result.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  Note,
  ProgressBar,
  Screen,
  ScreenHeader,
  SectionHeader,
} from '@/components/ui/primitives';
import { space, type, useTheme } from '@/constants/design';
import {
  ALL_INJECTOR_IDS,
  CHAOS_PROFILES,
  INJECTOR_DESCRIPTIONS,
  INJECTOR_LABELS,
  PROFILE_DESCRIPTIONS,
  activeInjectors,
  findProfile,
} from '@/core/chaos/engine';
import { formatPercent } from '@/core/format';
import type { ChaosProfile } from '@/core/types';
import { useEvals } from '@/state/evals';
import { useRuns } from '@/state/runs';
import { useSettings } from '@/state/settings';

function ChaosScreen() {
  const theme = useTheme();
  const chaosProfileId = useSettings((state) => state.chaosProfileId);
  const setSetting = useSettings((state) => state.set);
  const agentBusy = useRuns((state) => state.isRunning);
  const evalsBusy = useEvals((state) => state.isRunning);

  const active = findProfile(chaosProfileId);
  const activeId = active?.id ?? 'none';
  const firing = activeInjectors(active);
  const probabilityById = new Map(firing.map((injector) => [injector.id, injector.probability]));

  const select = (profile: ChaosProfile) => {
    if (profile.id === activeId) return;
    setSetting('chaosProfileId', profile.id === 'none' ? null : profile.id);
    toast(
      profile.id === 'none' ? 'Fault injection is off' : `${profile.name} is now active`,
      profile.id === 'none' ? 'info' : 'success',
    );
  };

  return (
    <Screen>
      <ScreenHeader
        title="Chaos Lab"
        sub="Break the network and the tools on purpose, then check the agent still gets it right."
      />

      {active ? (
        <Note
          tone="danger"
          title={`${active.name} is active`}
          action={
            <Button
              label="Turn off"
              variant="danger"
              size="sm"
              onPress={() => select(CHAOS_PROFILES[0])}
            />
          }>
          Faults are injected into every Agent run and every Eval suite until you turn this off.
          Eval results under chaos report a resilience score.
        </Note>
      ) : (
        <Note tone="info" title="No faults are being injected">
          Agent runs and Eval suites behave normally. Pick a profile below to start injecting faults.
        </Note>
      )}

      {agentBusy || evalsBusy ? (
        <Note tone="warn">
          {agentBusy ? 'An agent run' : 'An eval suite'} is in progress. A change here applies from
          the next run — the one in flight keeps the profile it started with.
        </Note>
      ) : null}

      <SectionHeader>Profile</SectionHeader>
      <View accessibilityRole="radiogroup" style={{ gap: space.sm }}>
        {CHAOS_PROFILES.map((profile) => {
          const selected = profile.id === activeId;
          const injectors = activeInjectors(profile);
          return (
            <Card
              key={profile.id}
              selected={selected}
              onPress={() => select(profile)}
              accessibilityLabel={`${profile.name}. ${PROFILE_DESCRIPTIONS[profile.id] ?? ''}`}
              style={{ padding: space.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.md }}>
                <Ionicons
                  name={selected ? 'radio-button-on' : 'radio-button-off'}
                  size={22}
                  color={selected ? theme.accent : theme.textFaint}
                  style={{ marginTop: 1 }}
                />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[type.label, { color: theme.text }]}>{profile.name}</Text>
                  <Text style={[type.caption, { color: theme.textMuted }]}>
                    {PROFILE_DESCRIPTIONS[profile.id] ?? ''}
                  </Text>
                  {injectors.length > 0 ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: space.xs,
                        marginTop: space.xs,
                      }}>
                      {injectors.map((injector) => (
                        <Badge
                          key={injector.id}
                          label={`${INJECTOR_LABELS[injector.id]} · ${formatPercent(injector.probability)}`}
                          color={theme.danger}
                          tone="soft"
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              </View>
            </Card>
          );
        })}
      </View>

      <SectionHeader caption={`${firing.length} of ${ALL_INJECTOR_IDS.length} active`}>
        Injectors
      </SectionHeader>
      <Card style={{ gap: space.lg }}>
        {ALL_INJECTOR_IDS.map((id) => {
          const probability = probabilityById.get(id) ?? 0;
          const on = probability > 0;
          return (
            <View
              key={id}
              accessible
              accessibilityLabel={`${INJECTOR_LABELS[id]}: ${
                on ? `fires ${formatPercent(probability)} of the time` : 'off'
              }. ${INJECTOR_DESCRIPTIONS[id]}`}
              style={{ gap: 6 }}>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: space.md,
                }}>
                {/* An inactive injector is quieter, not faded: dimming the whole
                    row with opacity would drop its text below readable contrast. */}
                <Text
                  style={[type.label, { color: on ? theme.text : theme.textMuted, flexShrink: 1 }]}>
                  {INJECTOR_LABELS[id]}
                </Text>
                <Text
                  style={[
                    type.label,
                    { color: on ? theme.danger : theme.textFaint, fontVariant: ['tabular-nums'] },
                  ]}>
                  {on ? formatPercent(probability) : 'Off'}
                </Text>
              </View>
              <ProgressBar value={probability} color={theme.danger} />
              <Text style={[type.caption, { color: theme.textMuted }]}>
                {INJECTOR_DESCRIPTIONS[id]}
              </Text>
            </View>
          );
        })}
      </Card>

      <Text style={[type.caption, { color: theme.textFaint, marginTop: space.md }]}>
        Each injector that fires is stamped on the span it hit, so a recovery is something you can
        point at in the trace rather than assume. Probabilities come from the preset; per-injector
        sliders are not built.
      </Text>
    </Screen>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Chaos">
      <ChaosScreen />
    </ErrorBoundary>
  );
}
