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
  Chip,
  ChipScroller,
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
  CUSTOM_PROFILE_ID,
  INJECTOR_DESCRIPTIONS,
  INJECTOR_LABELS,
  PROFILE_DESCRIPTIONS,
  activeInjectors,
  customProfile,
  resolveProfile,
  type InjectorProbabilities,
} from '@/core/chaos/engine';
import { formatPercent } from '@/core/format';
import type { ChaosProfile, InjectorId } from '@/core/types';
import { useEvals } from '@/state/evals';
import { useRuns } from '@/state/runs';
import { useSettings } from '@/state/settings';

function ChaosScreen() {
  const theme = useTheme();
  const chaosProfileId = useSettings((state) => state.chaosProfileId);
  const customChaos = useSettings((state) => state.customChaos);
  const setSetting = useSettings((state) => state.set);
  const agentBusy = useRuns((state) => state.isRunning);
  const evalsBusy = useEvals((state) => state.isRunning);

  const custom = customProfile(customChaos);
  const active = resolveProfile(chaosProfileId, custom);
  // The radio follows the choice, not the effect: Custom stays selected while
  // every injector is Off, even though nothing is injected yet.
  const selectedId = chaosProfileId ?? 'none';
  const editingCustom = selectedId === CUSTOM_PROFILE_ID;
  const firing = activeInjectors(editingCustom ? custom : active);
  const probabilityById = new Map(firing.map((injector) => [injector.id, injector.probability]));

  const select = (profile: ChaosProfile) => {
    if (profile.id === selectedId) return;
    setSetting('chaosProfileId', profile.id === 'none' ? null : profile.id);
    if (profile.id === CUSTOM_PROFILE_ID && activeInjectors(custom).length === 0) {
      toast('Custom selected. Set how often each fault fires below', 'info');
      return;
    }
    toast(
      profile.id === 'none' ? 'Fault injection is off' : `${profile.name} is now active`,
      profile.id === 'none' ? 'info' : 'success',
    );
  };

  const setProbability = (id: InjectorId, probability: number) => {
    const next: InjectorProbabilities = { ...customChaos };
    if (probability > 0) next[id] = probability;
    else delete next[id];
    setSetting('customChaos', next);
  };

  const copyPreset = (profile: ChaosProfile) => {
    const next: InjectorProbabilities = {};
    for (const entry of activeInjectors(profile)) next[entry.id] = entry.probability;
    setSetting('customChaos', next);
    toast(`Copied ${profile.name}. Adjust it from here`, 'info');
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
      ) : editingCustom ? (
        <Note tone="warn" title="Custom is selected, but every injector is off">
          No faults are injected until you raise at least one injector below.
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
        {[...CHAOS_PROFILES, custom].map((profile) => {
          const selected = profile.id === selectedId;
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
      {editingCustom ? (
        <View style={{ gap: space.xs, marginBottom: space.sm }}>
          <Text style={[type.caption, { color: theme.textMuted }]}>Start from a preset</Text>
          <ChipScroller>
            {CHAOS_PROFILES.filter((profile) => activeInjectors(profile).length > 0).map(
              (profile) => (
                <Chip
                  key={profile.id}
                  label={profile.name}
                  selected={false}
                  onPress={() => copyPreset(profile)}
                />
              ),
            )}
            <Chip
              label="All off"
              selected={false}
              disabled={firing.length === 0}
              onPress={() => setSetting('customChaos', {})}
            />
          </ChipScroller>
        </View>
      ) : null}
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
              {editingCustom ? (
                <ChipScroller>
                  {levelsFor(probability).map((level) => (
                    <Chip
                      key={level}
                      label={level === 0 ? 'Off' : formatPercent(level)}
                      selected={Math.abs(level - probability) < 1e-9}
                      color={level === 0 ? undefined : theme.danger}
                      onPress={() => setProbability(id, level)}
                    />
                  ))}
                </ChipScroller>
              ) : (
                <ProgressBar value={probability} color={theme.danger} />
              )}
              <Text style={[type.caption, { color: theme.textMuted }]}>
                {INJECTOR_DESCRIPTIONS[id]}
              </Text>
            </View>
          );
        })}
      </Card>

      <Text style={[type.caption, { color: theme.textFaint, marginTop: space.md }]}>
        Each injector that fires is stamped on the span it hit, so a recovery is something you can
        point at in the trace rather than assume. Pick Custom to set each injector’s rate yourself;
        eval:ci takes the same mix as --chaos custom:http-500=0.3,slow-3g=10%.
      </Text>
    </Screen>
  );
}

/** Rates offered per injector. A copied preset's odd value gets its own chip. */
const LEVELS = [0, 0.05, 0.1, 0.25, 0.5, 1];
function levelsFor(current: number): number[] {
  return LEVELS.some((level) => Math.abs(level - current) < 1e-9)
    ? LEVELS
    : [...LEVELS, current].sort((a, b) => a - b);
}

export default function Route() {
  return (
    <ErrorBoundary label="Chaos">
      <ChaosScreen />
    </ErrorBoundary>
  );
}
