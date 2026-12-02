/**
 * Edit one eval case (PRD FR-4.1, FR-4.2).
 *
 * The assertion editor is generated from `ASSERTION_CATALOG`, so every type
 * the runner understands is editable here and none is missing. Problems show
 * next to the field they are about, and Save stays off until the case would
 * pass the same validation an import or `eval:ci --suite` applies.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Switch, Text, TextInput, View } from 'react-native';

import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Button,
  Card,
  Chip,
  ChipRow,
  EmptyState,
  IconButton,
  Note,
  Screen,
  SectionHeader,
} from '@/components/ui/primitives';
import { radius, space, tint, type, useTheme } from '@/constants/design';
import { CHAOS_PROFILES } from '@/core/chaos/engine';
import {
  ASSERTION_CATALOG,
  ASSERTION_GROUPS,
  assertionProblems,
  caseProblems,
  nextCaseId,
  type AssertionType,
  type FieldSpec,
} from '@/core/evals/suite-io';
import type { Assertion, EvalCase } from '@/core/types';
import { findSuite, isBuiltIn, NEW_CASE_ROUTE, useSuites } from '@/state/suites';

type AssertionRecord = Record<string, unknown>;

const inputStyle = (theme: ReturnType<typeof useTheme>, invalid = false) => [
  type.body,
  {
    color: theme.text,
    minHeight: 46,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: invalid ? theme.danger : theme.borderStrong,
    backgroundColor: theme.surfaceAlt,
  },
];

function CaseScreen() {
  const theme = useTheme();
  const router = useRouter();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ id: string; caseId: string }>();
  const suiteId = String(params.id ?? '');
  const caseId = String(params.caseId ?? '');
  const isNew = caseId === NEW_CASE_ROUTE;

  const custom = useSuites((state) => state.custom);
  const { saveCase, removeCase } = useSuites();
  const suite = findSuite(custom, suiteId);
  const readOnly = isBuiltIn(suiteId);
  const original = suite?.cases.find((evalCase) => evalCase.id === caseId);

  const loaded = useSuites((state) => state.loaded);
  const load = useSuites((state) => state.load);
  useEffect(() => {
    if (!loaded) load().catch(() => {});
  }, [loaded, load]);

  // The draft is seeded once, as soon as the suite is available (straight away,
  // or after the store loads when the screen was opened from a link). Later
  // store updates must not overwrite edits in progress.
  const seed: EvalCase | null = !suite
    ? null
    : isNew
      ? { id: nextCaseId(suite), input: '', tags: [], assertions: [ASSERTION_CATALOG.statusIs.create()] }
      : original
        ? (JSON.parse(JSON.stringify(original)) as EvalCase)
        : null;

  const [initial, setInitial] = useState<EvalCase | null>(null);
  const [draft, setDraft] = useState<EvalCase | null>(null);
  const [tagText, setTagText] = useState('');
  // One stable key per assertion. Keyed by position, deleting assertion 1
  // left assertion 2's card showing assertion 1's typed number: the field's
  // text lives in the card's own state.
  const [keys, setKeys] = useState<string[]>([]);
  if (initial === null && seed !== null) {
    setInitial(seed);
    setDraft(seed);
    setKeys(seed.assertions.map(() => newKey()));
    setTagText(seed.tags.join(', '));
  }
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const savedRef = useRef(false);
  // Guards Save against a double tap, which could pop two screens.
  const savingRef = useRef(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  // Leaving with unsaved edits asks first: a case can hold a long prompt and a
  // dozen assertions, and a stray back-swipe should not lose them.
  useEffect(() => {
    if (readOnly) return;
    return navigation.addListener('beforeRemove', (event) => {
      if (!dirty || savedRef.current) return;
      event.preventDefault();
      void confirm({
        title: 'Discard changes?',
        message: 'Your edits to this case have not been saved.',
        confirmLabel: 'Discard',
        destructive: true,
      }).then((ok) => {
        if (ok) navigation.dispatch(event.data.action);
      });
    });
  }, [navigation, dirty, readOnly]);

  if (!suite || !draft) {
    if (!loaded) return <Screen inset="stack">{null}</Screen>;
    return (
      <Screen inset="stack">
        <EmptyState
          icon="document-outline"
          title="Case not found"
          body="It may have been deleted or renamed."
          action={<Button label="Back" onPress={() => router.back()} />}
        />
      </Screen>
    );
  }

  const siblings = suite.cases.filter((evalCase) => evalCase.id !== (isNew ? undefined : caseId));
  const problems = caseProblems(draft, siblings);

  const update = (patch: Partial<EvalCase>) => setDraft({ ...draft, ...patch });
  const updateAssertion = (index: number, next: Assertion) =>
    update({ assertions: draft.assertions.map((existing, i) => (i === index ? next : existing)) });

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await saveCase(suite.id, draft, isNew ? undefined : caseId);
      savedRef.current = true;
      toast(isNew ? `Added ${draft.id}` : `Saved ${draft.id}`);
      router.back();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'danger');
      savingRef.current = false;
    } finally {
      setSaving(false);
    }
  };

  const deleteCase = async () => {
    const ok = await confirm({
      title: `Delete ${caseId}?`,
      message: 'The case is removed from this suite.',
      confirmLabel: 'Delete case',
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeCase(suite.id, caseId);
      savedRef.current = true;
      toast(`Deleted ${caseId}`, 'info');
      router.back();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const label = (text: string) => (
    <Text style={[type.overline, { color: theme.textMuted }]}>{text}</Text>
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <Stack.Screen
        options={{
          title: readOnly ? draft.id : isNew ? 'New case' : `Edit ${caseId}`,
          headerRight: readOnly
            ? undefined
            : () => (
                <Button
                  label="Save"
                  variant="ghost"
                  size="sm"
                  disabled={problems.length > 0 || !dirty}
                  loading={saving}
                  onPress={() => void save()}
                  testID="save-case-header"
                />
              ),
        }}
      />
      <Screen inset="stack">
        {readOnly ? (
          <Note>Built-in case, shown read-only. Duplicate the suite to change it.</Note>
        ) : null}

        <Card style={{ gap: space.md }}>
          <View style={{ gap: space.xs }}>
            {label('Prompt')}
            <TextInput
              value={draft.input}
              onChangeText={(input) => update({ input })}
              editable={!readOnly}
              multiline
              placeholder="What the user asks the agent"
              placeholderTextColor={theme.textFaint}
              accessibilityLabel="Prompt"
              testID="case-prompt"
              style={[...inputStyle(theme), { minHeight: 96, textAlignVertical: 'top' }]}
            />
          </View>

          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ width: 120, gap: space.xs }}>
              {label('Id')}
              <TextInput
                value={draft.id}
                onChangeText={(id) => update({ id: id.trim() })}
                editable={!readOnly}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={24}
                accessibilityLabel="Case id"
                style={[...inputStyle(theme), type.mono, { color: theme.text }]}
              />
            </View>
            <View style={{ flex: 1, gap: space.xs }}>
              {label('Tags')}
              <TextInput
                value={tagText}
                onChangeText={(value) => {
                  setTagText(value);
                  update({
                    tags: value
                      .split(',')
                      .map((tag) => tag.trim())
                      .filter(Boolean),
                  });
                }}
                editable={!readOnly}
                autoCapitalize="none"
                placeholder="happy-path, multi-tool"
                placeholderTextColor={theme.textFaint}
                accessibilityLabel="Tags, separated by commas"
                style={inputStyle(theme)}
              />
            </View>
          </View>

          <View style={{ gap: space.xs }}>
            {label('Fault injection for this case')}
            <ChipRow>
              <Chip
                label="Suite setting"
                selected={!draft.chaosProfileId}
                disabled={readOnly}
                onPress={() => update({ chaosProfileId: undefined })}
              />
              {CHAOS_PROFILES.filter((profile) => profile.id !== 'none').map((profile) => (
                <Chip
                  key={profile.id}
                  label={profile.name}
                  selected={draft.chaosProfileId === profile.id}
                  color={theme.danger}
                  disabled={readOnly}
                  onPress={() => update({ chaosProfileId: profile.id })}
                />
              ))}
            </ChipRow>
            <Text style={[type.caption, { color: theme.textFaint }]}>
              A profile here always applies to this case, whatever is chosen in Chaos — e.g. an
              offline case stays offline.
            </Text>
          </View>
        </Card>

        <SectionHeader caption={`${draft.assertions.length} of 20`}>Assertions</SectionHeader>
        <Text style={[type.caption, { color: theme.textMuted, marginBottom: space.sm }]}>
          A repetition passes only if every assertion holds.
        </Text>

        <View style={{ gap: space.sm }}>
          {draft.assertions.map((assertion, index) => (
            <AssertionEditor
              key={keys[index] ?? index}
              index={index}
              assertion={assertion}
              readOnly={readOnly}
              onChange={(next) => updateAssertion(index, next)}
              onRemove={
                draft.assertions.length > 1
                  ? () => {
                      update({ assertions: draft.assertions.filter((_, i) => i !== index) });
                      setKeys(keys.filter((_, i) => i !== index));
                    }
                  : undefined
              }
            />
          ))}
        </View>

        {!readOnly ? (
          picking ? (
            <Card style={{ marginTop: space.sm, gap: space.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={[type.label, { color: theme.text, flex: 1 }]}>Add an assertion</Text>
                <IconButton icon="close" label="Close the list" onPress={() => setPicking(false)} />
              </View>
              {ASSERTION_GROUPS.map((group) => (
                <View key={group} style={{ gap: space.xs }}>
                  {label(group)}
                  <ChipRow>
                    {(Object.keys(ASSERTION_CATALOG) as AssertionType[])
                      .filter((kind) => ASSERTION_CATALOG[kind].group === group)
                      .map((kind) => (
                        <Chip
                          key={kind}
                          label={ASSERTION_CATALOG[kind].label}
                          selected={false}
                          onPress={() => {
                            update({ assertions: [...draft.assertions, ASSERTION_CATALOG[kind].create()] });
                            setKeys([...keys, newKey()]);
                            setPicking(false);
                          }}
                        />
                      ))}
                  </ChipRow>
                </View>
              ))}
            </Card>
          ) : (
            <Button
              label="Add assertion"
              icon="add"
              variant="secondary"
              disabled={draft.assertions.length >= 20}
              onPress={() => setPicking(true)}
              style={{ marginTop: space.sm }}
              testID="add-assertion"
            />
          )
        ) : null}

        {!readOnly ? (
          <>
            {problems.length > 0 ? (
              <Note tone="warn" title="Fix before saving">
                {problems.slice(0, 5).join('\n')}
              </Note>
            ) : null}
            <Button
              label={isNew ? 'Add case' : 'Save case'}
              icon="checkmark"
              onPress={() => void save()}
              disabled={problems.length > 0 || !dirty}
              loading={saving}
              style={{ marginTop: space.lg }}
              testID="save-case"
            />
            {!isNew ? (
              <Button
                label="Delete case"
                icon="trash-outline"
                variant="danger"
                onPress={() => void deleteCase()}
                disabled={suite.cases.length <= 1}
                style={{ marginTop: space.sm }}
              />
            ) : null}
            {!isNew && suite.cases.length <= 1 ? (
              <Text style={[type.caption, { color: theme.textFaint, marginTop: space.xs }]}>
                A suite needs at least one case, so its last case cannot be deleted.
              </Text>
            ) : null}
          </>
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}

let keyCounter = 0;
function newKey(): string {
  keyCounter += 1;
  return `a${keyCounter}`;
}

function AssertionEditor({
  index,
  assertion,
  readOnly,
  onChange,
  onRemove,
}: {
  index: number;
  assertion: Assertion;
  readOnly: boolean;
  onChange: (next: Assertion) => void;
  onRemove?: () => void;
}) {
  const theme = useTheme();
  const spec = ASSERTION_CATALOG[assertion.type];
  const problems = assertionProblems(assertion);
  const record = assertion as unknown as AssertionRecord;
  const set = (key: string, value: unknown) => {
    const next: AssertionRecord = { ...record };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next as unknown as Assertion);
  };

  return (
    <Card
      style={{
        padding: space.md,
        gap: space.sm,
        borderColor: problems.length ? tint(theme.warning, 0.6) : theme.border,
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
        <Text style={[type.tag, { color: theme.textFaint, marginTop: 3 }]}>{index + 1}</Text>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[type.label, { color: theme.text }]}>{spec.label}</Text>
          <Text style={[type.caption, { color: theme.textMuted }]}>{spec.help}</Text>
        </View>
        {onRemove && !readOnly ? (
          <IconButton icon="trash-outline" label={`Remove assertion ${index + 1}`} onPress={onRemove} size={18} />
        ) : null}
      </View>

      {spec.fields.map((field) => (
        <FieldEditor
          key={field.key}
          field={field}
          value={record[field.key]}
          readOnly={readOnly}
          onChange={(value) => set(field.key, value)}
        />
      ))}

      {problems.length ? (
        <Text style={[type.caption, { color: theme.warning }]}>{problems.join(' · ')}</Text>
      ) : null}
    </Card>
  );
}

function FieldEditor({
  field,
  value,
  readOnly,
  onChange,
}: {
  field: FieldSpec;
  value: unknown;
  readOnly: boolean;
  onChange: (value: unknown) => void;
}) {
  const theme = useTheme();
  // Numbers and JSON are edited as text so a half-typed value ("0.", "-")
  // does not get rewritten under the cursor.
  const [textValue, setTextValue] = useState(() =>
    field.kind === 'json'
      ? value === '' || value === undefined
        ? ''
        : JSON.stringify(value)
      : value === undefined || value === null
        ? ''
        : String(value),
  );

  const caption = (text: string) => (
    <Text style={[type.caption, { color: theme.textMuted }]}>{text}</Text>
  );

  switch (field.kind) {
    case 'boolean':
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          {caption(field.label)}
          <Switch
            value={Boolean(value)}
            disabled={readOnly}
            onValueChange={(next) => onChange(next ? true : undefined)}
            accessibilityLabel={field.label}
            trackColor={{ true: theme.accent, false: theme.borderStrong }}
          />
        </View>
      );

    case 'choice':
      return (
        <View style={{ gap: space.xs }}>
          {caption(field.label)}
          <ChipRow>
            {field.options.map((option) => (
              <Chip
                key={option}
                label={option}
                selected={value === option}
                disabled={readOnly}
                onPress={() => onChange(option)}
              />
            ))}
          </ChipRow>
        </View>
      );

    case 'sequence': {
      const order = Array.isArray(value) ? (value as string[]) : [];
      return (
        <View style={{ gap: space.xs }}>
          {caption(`${field.label}: tap tools in the order they must run`)}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' }}>
            {order.length === 0 ? (
              <Text style={[type.caption, { color: theme.textFaint }]}>Nothing picked yet.</Text>
            ) : (
              order.map((name, index) => (
                <Pressable
                  key={`${name}-${index}`}
                  disabled={readOnly}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove step ${index + 1}, ${name}`}
                  onPress={() => onChange(order.filter((_, i) => i !== index))}
                  hitSlop={6}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: space.sm,
                    paddingVertical: 4,
                    borderRadius: radius.pill,
                    backgroundColor: theme.accentMuted,
                  }}>
                  <Text style={[type.tag, { color: theme.text }]}>
                    {index + 1}. {name}
                  </Text>
                  {!readOnly ? <Ionicons name="close" size={14} color={theme.textMuted} /> : null}
                </Pressable>
              ))
            )}
          </View>
          {!readOnly ? (
            <ChipRow>
              {field.options.map((option) => (
                <Chip
                  key={option}
                  label={`+ ${option}`}
                  selected={false}
                  onPress={() => onChange([...order, option])}
                />
              ))}
            </ChipRow>
          ) : null}
        </View>
      );
    }

    case 'number':
      return (
        <View style={{ gap: space.xs }}>
          {caption(field.unit ? `${field.label} (${field.unit})` : field.label)}
          <TextInput
            value={textValue}
            editable={!readOnly}
            keyboardType="decimal-pad"
            inputMode="decimal"
            placeholder={field.placeholder}
            placeholderTextColor={theme.textFaint}
            accessibilityLabel={field.label}
            onChangeText={(next) => {
              setTextValue(next);
              onChange(next.trim() === '' ? undefined : Number(next));
            }}
            style={[...inputStyle(theme), type.mono, { color: theme.text, maxWidth: 200 }]}
          />
        </View>
      );

    case 'json': {
      let parsedNote = '';
      if (textValue.trim()) {
        try {
          const parsed = JSON.parse(textValue);
          parsedNote = `Compared as ${Array.isArray(parsed) ? 'a list' : parsed === null ? 'null' : typeof parsed}.`;
        } catch {
          parsedNote = 'Not JSON, so compared as text.';
        }
      }
      return (
        <View style={{ gap: space.xs }}>
          {caption(field.label)}
          <TextInput
            value={textValue}
            editable={!readOnly}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={field.placeholder}
            placeholderTextColor={theme.textFaint}
            accessibilityLabel={field.label}
            onChangeText={(next) => {
              setTextValue(next);
              let parsed: unknown = next;
              try {
                parsed = JSON.parse(next);
              } catch {
                // Plain text is a valid expectation: compared as a string.
              }
              onChange(parsed);
            }}
            style={[...inputStyle(theme), type.mono, { color: theme.text }]}
          />
          {parsedNote ? <Text style={[type.caption, { color: theme.textFaint }]}>{parsedNote}</Text> : null}
        </View>
      );
    }

    default:
      return (
        <View style={{ gap: space.xs }}>
          {caption(field.label)}
          <TextInput
            value={typeof value === 'string' ? value : ''}
            editable={!readOnly}
            multiline={field.kind === 'multiline'}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={field.placeholder}
            placeholderTextColor={theme.textFaint}
            accessibilityLabel={field.label}
            onChangeText={(next) => onChange(next)}
            style={[
              ...inputStyle(theme),
              field.key === 'pattern' || field.key === 'path' ? type.mono : null,
              { color: theme.text },
              field.kind === 'multiline' ? { minHeight: 80, textAlignVertical: 'top' as const } : null,
            ]}
          />
        </View>
      );
  }
}

export default function Route() {
  return (
    <ErrorBoundary label="Case">
      <CaseScreen />
    </ErrorBoundary>
  );
}
