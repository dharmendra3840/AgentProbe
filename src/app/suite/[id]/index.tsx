/**
 * One suite: its name and its cases (PRD FR-4.1).
 *
 * The built-in golden suite opens read-only, with Duplicate as the way to
 * change it — the CI gate checks golden, so it should only change in code.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Note,
  Screen,
  SectionHeader,
} from '@/components/ui/primitives';
import { radius, space, type, useTheme } from '@/constants/design';
import { describeAssertion } from '@/core/evals/assertions';
import { serializeSuite } from '@/core/evals/suite-io';
import { findProfile } from '@/core/chaos/engine';
import { plural, truncate } from '@/core/format';
import { findSuite, isBuiltIn, NEW_CASE_ROUTE, useSuites } from '@/state/suites';

function SuiteScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;

  const custom = useSuites((state) => state.custom);
  const loaded = useSuites((state) => state.loaded);
  const { save, duplicate, select, load } = useSuites();
  const suite = id ? findSuite(custom, id) : undefined;
  const readOnly = id ? isBuiltIn(id) : true;
  // null = not being edited, so the field shows the saved name as it changes.
  const [nameDraft, setName] = useState<string | null>(null);
  const name = nameDraft ?? suite?.name ?? '';

  useEffect(() => {
    if (!loaded) load().catch(() => {});
  }, [loaded, load]);

  if (!suite) {
    return (
      <Screen inset="stack">
        <EmptyState
          icon="albums-outline"
          title="Suite not found"
          body="It may have been deleted."
          action={<Button label="All suites" onPress={() => router.replace('/suites')} />}
        />
      </Screen>
    );
  }

  const nameDirty = name.trim() !== suite.name && name.trim().length > 0;

  const saveName = async () => {
    try {
      await save({ ...suite, name: name.trim() });
      setName(null);
      toast('Suite renamed');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const copyJson = async () => {
    await Clipboard.setStringAsync(serializeSuite(suite));
    toast('Suite JSON copied');
  };

  const duplicateSuite = async () => {
    try {
      const copy = await duplicate(suite.id);
      select(copy.id);
      toast(`Duplicated as “${copy.name}” — it is now the selected suite`);
      router.replace({ pathname: '/suite/[id]', params: { id: copy.id } });
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const openCase = (caseId: string) =>
    router.push({ pathname: '/suite/[id]/case/[caseId]', params: { id: suite.id, caseId } });

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: readOnly ? suite.name : 'Edit suite' }} />
      <Screen inset="stack">
        {readOnly ? (
          <Note
            title="Built in and read-only"
            action={<Button label="Duplicate to edit" icon="copy-outline" size="sm" onPress={() => void duplicateSuite()} />}>
            The golden suite is what the CI gate checks, so it changes only in code. Duplicate it to
            make an editable copy with its own baseline.
          </Note>
        ) : (
          <Card style={{ gap: space.sm }}>
            <Text style={[type.overline, { color: theme.textMuted }]}>Name</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              onSubmitEditing={() => nameDirty && void saveName()}
              // Leaving the screen blurs the field, so a typed name is kept.
              onBlur={() => nameDirty && void saveName()}
              maxLength={60}
              returnKeyType="done"
              accessibilityLabel="Suite name"
              style={[
                type.body,
                {
                  color: theme.text,
                  minHeight: 46,
                  paddingHorizontal: space.md,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: theme.borderStrong,
                  backgroundColor: theme.surfaceAlt,
                },
              ]}
            />
            {nameDirty ? (
              <Button label="Save name" size="sm" onPress={() => void saveName()} />
            ) : null}
          </Card>
        )}

        <SectionHeader
          caption={plural(suite.cases.length, 'case')}
          action={
            readOnly ? undefined : (
              <Button
                label="Add case"
                icon="add"
                variant="ghost"
                size="sm"
                onPress={() => openCase(NEW_CASE_ROUTE)}
                testID="add-case"
              />
            )
          }>
          Cases
        </SectionHeader>

        <View style={{ gap: space.sm }}>
          {suite.cases.map((evalCase) => {
            const chaos = findProfile(evalCase.chaosProfileId);
            return (
              <Card
                key={evalCase.id}
                onPress={() => openCase(evalCase.id)}
                testID={`case-row-${evalCase.id}`}
                accessibilityLabel={`${evalCase.id}: ${evalCase.input}. ${plural(evalCase.assertions.length, 'assertion')}.`}
                accessibilityHint={readOnly ? 'Shows the case' : 'Edits the case'}
                style={{ padding: space.md }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[type.body, { color: theme.text }]} numberOfLines={2}>
                      {truncate(evalCase.input, 140)}
                    </Text>
                    <Text style={[type.caption, { color: theme.textFaint }]}>
                      {evalCase.id}
                      {evalCase.tags.length ? ` · ${evalCase.tags.join(' · ')}` : ''}
                    </Text>
                    <Text style={[type.mono, { color: theme.textMuted }]} numberOfLines={2}>
                      {evalCase.assertions.map(describeAssertion).join('  ')}
                    </Text>
                    {chaos ? (
                      <View style={{ marginTop: 2 }}>
                        <Badge label={`Chaos: ${chaos.name}`} color={theme.danger} />
                      </View>
                    ) : null}
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={theme.textFaint} />
                </View>
              </Card>
            );
          })}
        </View>

        <SectionHeader>Share</SectionHeader>
        <Button label="Copy JSON" icon="copy-outline" variant="secondary" onPress={() => void copyJson()} />
        <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
          Paste it into a file in your repo and run it in CI with{' '}
          <Text style={type.mono}>npm run eval:ci -- --suite that-file.json</Text>, or import it on
          another device.
        </Text>
      </Screen>
    </KeyboardAvoidingView>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Suite">
      <SuiteScreen />
    </ErrorBoundary>
  );
}
