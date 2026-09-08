import { Text, View } from 'react-native';

import {
  Card,
  Chip,
  ChipRow,
  Note,
  Screen,
  SectionHeader,
  Title,
} from '@/components/ui/primitives';
import { useTheme } from '@/constants/design';
import {
  CHAOS_PROFILES,
  INJECTOR_DESCRIPTIONS,
  INJECTOR_LABELS,
} from '@/core/chaos/engine';
import { useSettings } from '@/state/settings';

export default function ChaosScreen() {
  const theme = useTheme();
  const activeProfileId = useSettings((s) => s.chaosProfileId) ?? 'none';
  const setSetting = useSettings((s) => s.set);

  const activeProfile = CHAOS_PROFILES.find((p) => p.id === activeProfileId) || CHAOS_PROFILES[0];

  return (
    <Screen>
      <Title sub="Inject faults at the transport layer to verify recovery.">Chaos Lab</Title>

      <SectionHeader>Active Profile</SectionHeader>
      <ChipRow>
        {CHAOS_PROFILES.map((profile) => (
          <Chip
            key={profile.id}
            label={profile.name}
            selected={activeProfileId === profile.id}
            onPress={() => setSetting('chaosProfileId', profile.id === 'none' ? null : profile.id)}
            color={profile.id === 'none' ? theme.textMuted : theme.danger}
          />
        ))}
      </ChipRow>

      <View style={{ marginTop: 24 }}>
        <Card>
          <View style={{ marginBottom: 16 }}>
            <Text style={{ fontSize: 18, fontWeight: '600', color: theme.text }}>
              {activeProfile.name}
            </Text>
            {activeProfile.id === 'none' ? (
              <Note>No faults will be injected. The network will behave normally.</Note>
            ) : null}
          </View>

          {activeProfile.injectors.filter(i => i.enabled && i.probability > 0).length === 0 && activeProfile.id !== 'none' ? (
            <Text style={{ color: theme.textMuted }}>This profile has no active injectors.</Text>
          ) : (
            <View style={{ gap: 16 }}>
              {activeProfile.injectors
                .filter((inj) => inj.enabled && inj.probability > 0)
                .map((inj) => (
                  <View key={inj.id}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 16, fontWeight: '500', color: theme.text }}>
                        {INJECTOR_LABELS[inj.id]}
                      </Text>
                      <Text style={{ fontWeight: 'bold', color: theme.danger }}>
                        {inj.probability * 100}%
                      </Text>
                    </View>
                    <Text style={{ color: theme.textMuted, marginTop: 4 }}>
                      {INJECTOR_DESCRIPTIONS[inj.id]}
                    </Text>
                  </View>
                ))}
            </View>
          )}
        </Card>
      </View>
    </Screen>
  );
}
