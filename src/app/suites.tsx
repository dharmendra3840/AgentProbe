/**
 * Suites (PRD FR-4.1): pick which suite the Evals tab runs, and make new ones.
 *
 * The golden suite is listed first and read-only; everything else here is the
 * person's own. Import takes the same JSON that "Copy JSON" exports and that
 * `npm run eval:ci -- --suite <file>` runs, so a suite can move between a
 * phone and a repo in either direction.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Badge,
  Button,
  Card,
  IconButton,
  Note,
  Screen,
  SectionHeader,
} from '@/components/ui/primitives';
import { HIT_TARGET, radius, space, type, useTheme } from '@/constants/design';
import { SuiteFormatError } from '@/core/evals/suite-io';
import { plural } from '@/core/format';
import type { EvalSuite } from '@/core/types';
import { useEvals } from '@/state/evals';
import { useSettings } from '@/state/settings';
import { allSuites, isBuiltIn, useSuites } from '@/state/suites';

function SuitesScreen() {
  const theme = useTheme();
  const router = useRouter();
  const suiteId = useSettings((state) => state.suiteId);
  const custom = useSuites((state) => state.custom);
  const { load, select, create, duplicate, importJson, remove } = useSuites();
  const evalsBusy = useEvals((state) => state.isRunning);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [importProblems, setImportProblems] = useState<string[]>([]);

  useFocusEffect(
    useCallback(() => {
      load().catch(() => {});
    }, [load]),
  );

  const suites = allSuites(custom);

  const openEditor = (suite: EvalSuite) =>
    router.push({ pathname: '/suite/[id]', params: { id: suite.id } });

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const createSuite = () =>
    run(async () => {
      const suite = await create(name || 'My suite');
      setName('');
      select(suite.id);
      toast(`Created “${suite.name}”`);
      openEditor(suite);
    });

  const duplicateSuite = (suite: EvalSuite) =>
    run(async () => {
      const copy = await duplicate(suite.id);
      select(copy.id);
      toast(`Duplicated as “${copy.name}”`);
      openEditor(copy);
    });

  const importSuite = () =>
    run(async () => {
      setImportProblems([]);
      try {
        const suite = await importJson(await Clipboard.getStringAsync());
        select(suite.id);
        toast(`Imported “${suite.name}”`);
      } catch (err) {
        if (err instanceof SuiteFormatError) {
          setImportProblems(err.problems);
          return;
        }
        throw err;
      }
    });

  const deleteSuite = (suite: EvalSuite) =>
    run(async () => {
      const ok = await confirm({
        title: `Delete “${suite.name}”?`,
        message: `Its ${plural(suite.cases.length, 'case')} and its baseline are deleted. Past results stay in history.`,
        confirmLabel: 'Delete suite',
        destructive: true,
      });
      if (!ok) return;
      await remove(suite.id);
      toast('Suite deleted', 'info');
    });

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen inset="stack">
        {evalsBusy ? (
          <Note tone="warn">A suite is running. A different choice applies from the next run.</Note>
        ) : null}

        <View accessibilityRole="radiogroup" accessibilityLabel="Suite to run" style={{ gap: space.sm }}>
          {suites.map((suite) => {
            const selected = suite.id === suiteId;
            const builtIn = isBuiltIn(suite.id);
            return (
              <Card key={suite.id} selected={selected} style={{ padding: space.md }}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${suite.name}, ${plural(suite.cases.length, 'case')}${builtIn ? ', built in' : ''}`}
                  onPress={() => select(suite.id)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: HIT_TARGET }}>
                  <Ionicons
                    name={selected ? 'radio-button-on' : 'radio-button-off'}
                    size={22}
                    color={selected ? theme.accent : theme.textFaint}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[type.label, { color: theme.text }]}>{suite.name}</Text>
                    <Text style={[type.caption, { color: theme.textMuted }]}>
                      {plural(suite.cases.length, 'case')} · {suite.id}
                    </Text>
                  </View>
                  {builtIn ? <Badge label="Built in" color={theme.info} /> : null}
                </Pressable>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs }}>
                  <Button
                    label={builtIn ? 'View' : 'Edit'}
                    icon={builtIn ? 'list-outline' : 'create-outline'}
                    variant="ghost"
                    size="sm"
                    onPress={() => openEditor(suite)}
                  />
                  <Button
                    label="Duplicate"
                    icon="copy-outline"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onPress={() => void duplicateSuite(suite)}
                  />
                  <View style={{ flex: 1 }} />
                  {!builtIn ? (
                    <IconButton
                      icon="trash-outline"
                      label={`Delete ${suite.name}`}
                      color={theme.danger}
                      disabled={busy}
                      onPress={() => void deleteSuite(suite)}
                    />
                  ) : null}
                </View>
              </Card>
            );
          })}
        </View>

        <SectionHeader>New suite</SectionHeader>
        <Card style={{ gap: space.md }}>
          <TextInput
            value={name}
            onChangeText={setName}
            onSubmitEditing={() => void createSuite()}
            placeholder="Name, e.g. Weather regressions"
            placeholderTextColor={theme.textFaint}
            maxLength={60}
            returnKeyType="done"
            accessibilityLabel="New suite name"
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
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <Button
              label="Create"
              icon="add"
              onPress={() => void createSuite()}
              loading={busy}
              style={{ flex: 1 }}
              testID="create-suite"
            />
            <Button
              label="Import"
              icon="clipboard-outline"
              variant="secondary"
              disabled={busy}
              accessibilityHint="Adds a suite from JSON copied to the clipboard"
              onPress={() => void importSuite()}
            />
          </View>
          <Text style={[type.caption, { color: theme.textFaint }]}>
            A new suite starts with one example case. Import takes the JSON that “Copy JSON” exports
            — the same file <Text style={type.mono}>npm run eval:ci -- --suite</Text> runs in CI.
          </Text>
        </Card>

        {importProblems.length > 0 ? (
          <Note
            tone="danger"
            title="That suite could not be imported"
            onDismiss={() => setImportProblems([])}>
            {importProblems.slice(0, 6).join('\n')}
            {importProblems.length > 6 ? `\n…and ${importProblems.length - 6} more` : ''}
          </Note>
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Suites">
      <SuitesScreen />
    </ErrorBoundary>
  );
}
