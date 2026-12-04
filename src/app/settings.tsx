/**
 * Settings (PRD FR-1.8, NFR-2, NFR-3).
 *
 * The switch between the scripted model and a live one is the most consequential
 * setting in the app — one is free and offline, the other spends money on every
 * run — so it is the first thing on the screen and says which is which.
 *
 * There is deliberately no field for an API key. The key lives on the proxy; a
 * key typed into a phone is a key stored on a phone.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, TextInput, View } from 'react-native';

import Constants from 'expo-constants';

import { BrandMark } from '@/components/brand-mark';
import { UpdatesSection } from '@/components/update-panel';
import { ErrorBoundary } from '@/components/error-boundary';
import { confirm, toast } from '@/components/ui/feedback';
import {
  Button,
  Card,
  Chip,
  ChipRow,
  Divider,
  ListRow,
  Note,
  Screen,
  SectionHeader,
  SegmentedControl,
} from '@/components/ui/primitives';
import { radius, space, type, useTheme } from '@/constants/design';
import { plural } from '@/core/format';
import { MODEL_RATES } from '@/core/pricing';
import type { EffortLevel, ModelId } from '@/core/types';
import { describeUpstream, parseUpstream, type UpstreamModel } from '@/core/upstream';
import { clearNotes, countNotes } from '@/runtime/db';
import {
  DEFAULT_SETTINGS,
  EFFORT_LEVELS,
  MODEL_IDS,
  isValidBaseUrl,
  normalizeBaseUrl,
  useSettings,
} from '@/state/settings';

type ProbeState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; detail: string; upstream?: UpstreamModel | null }
  | { status: 'error'; detail: string };

const PROBE_TIMEOUT_MS = 6_000;

/** $4, $0.50 — whole dollars stay whole, cents always show two digits. */
const perMillion = (usd: number) => (Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`);

/**
 * Asks the proxy's /health endpoint whether it is up, holds a key, and accepts
 * this device's token — the three things that otherwise only surface as a
 * failed run.
 */
async function probeProxy(baseUrl: string, token: string): Promise<ProbeState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/health`, {
      signal: controller.signal,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      return { status: 'error', detail: `The server answered with HTTP ${response.status}.` };
    }
    const body = (await response.json()) as {
      mode?: string;
      keyConfigured?: boolean;
      tokenRequired?: boolean;
      authorized?: boolean;
    };
    const upstream = parseUpstream(body);
    if (body.mode === 'mock') {
      return { status: 'ok', detail: 'Reached the mock model server. Runs through it are free.' };
    }
    if (body.tokenRequired && !body.authorized) {
      return {
        status: 'error',
        detail: token
          ? 'Reached the proxy, but it rejected this token. Check it matches PROXY_TOKEN.'
          : 'Reached the proxy, and it requires a token. Enter its PROXY_TOKEN below.',
      };
    }
    if (body.keyConfigured === false) {
      return {
        status: 'error',
        detail:
          'Reached the proxy, but it has no credential. Set ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN for a gateway) where the proxy runs and restart it.',
      };
    }
    return {
      status: 'ok',
      upstream,
      detail: body.tokenRequired
        ? 'Reached the proxy, the token is accepted, and it has an API key configured.'
        : 'Reached the proxy and it has an API key — but it has no PROXY_TOKEN, so anyone on your network can use it.',
    };
  } catch {
    return {
      status: 'error',
      detail: controller.signal.aborted
        ? 'No answer within 6 seconds. Check the address and that the proxy is running.'
        : 'Could not connect. On a physical device, use your computer’s LAN address rather than localhost.',
    };
  } finally {
    clearTimeout(timer);
  }
}

function SettingsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { baseUrl, proxyToken, useMockModel, model, effort, persistError, set, reset } =
    useSettings();
  const upstream = useSettings((state) => state.upstream);
  const setUpstream = useSettings((state) => state.setUpstream);
  const [tokenDraft, setTokenDraft] = useState(proxyToken);

  const [urlDraft, setUrlDraft] = useState(baseUrl);
  const [probe, setProbe] = useState<ProbeState>({ status: 'idle' });
  const [noteCount, setNoteCount] = useState<number | null>(null);

  useFocusEffect(
    useCallback(() => {
      countNotes()
        .then(setNoteCount)
        .catch(() => setNoteCount(null));
    }, []),
  );

  const draftUrl = normalizeBaseUrl(urlDraft);
  const urlValid = isValidBaseUrl(urlDraft);
  const urlDirty = draftUrl !== baseUrl || tokenDraft.trim() !== proxyToken;
  const supportsEffort = MODEL_RATES[model].adaptiveThinking;

  // A modal has no back arrow on iOS, and none at all when it is the first
  // screen (a deep link, or a reload on the web) — so it gets its own way out.
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const saveUrl = () => {
    if (!urlValid) return;
    set('baseUrl', draftUrl);
    set('proxyToken', tokenDraft.trim());
    setUrlDraft(draftUrl);
    setProbe({ status: 'idle' });
    toast('Proxy settings saved');
  };

  const testConnection = async () => {
    if (!urlValid) return;
    setProbe({ status: 'checking' });
    // Test what is typed, and keep it: testing a token you then lose is worse
    // than saving one that does not work yet.
    if (tokenDraft.trim() !== proxyToken) set('proxyToken', tokenDraft.trim());
    const result = await probeProxy(draftUrl, tokenDraft.trim());
    // A successful check is also the freshest word on what the proxy runs.
    if (result.status === 'ok' && draftUrl === baseUrl) setUpstream(result.upstream ?? null);
    setProbe(result);
  };

  const deleteNotes = async () => {
    const ok = await confirm({
      title: 'Delete saved notes?',
      message: `${plural(noteCount ?? 0, 'note')} saved by the agent will be deleted from this device. This cannot be undone.`,
      confirmLabel: 'Delete notes',
      destructive: true,
    });
    if (!ok) return;
    try {
      await clearNotes();
      setNoteCount(0);
      toast('Notes deleted');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not delete notes.', 'danger');
    }
  };

  const resetAll = async () => {
    const ok = await confirm({
      title: 'Reset settings?',
      message:
        'Model, proxy address, effort, chaos profile and repetitions go back to their defaults. Stored runs and notes are kept.',
      confirmLabel: 'Reset',
      destructive: true,
    });
    if (!ok) return;
    reset();
    setUrlDraft(DEFAULT_SETTINGS.baseUrl);
    setTokenDraft(DEFAULT_SETTINGS.proxyToken);
    setProbe({ status: 'idle' });
    toast('Settings reset', 'info');
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Button label="Done" variant="ghost" size="sm" onPress={close} testID="settings-done" />
          ),
        }}
      />
      <Screen inset="stack">
        {persistError ? <Note tone="warn">{persistError}</Note> : null}

        <SectionHeader>Model</SectionHeader>
        <Card style={{ gap: space.md }}>
          <SegmentedControl
            accessibilityLabel="Model source"
            options={[
              { label: 'Scripted · offline', value: 'mock' },
              { label: 'Live · via proxy', value: 'live' },
            ]}
            value={useMockModel ? 'mock' : 'live'}
            onChange={(value) => set('useMockModel', value === 'mock')}
          />
          <Text style={[type.caption, { color: theme.textMuted }]}>
            {useMockModel
              ? 'A scripted model that runs on this device. No network, no API key, no cost — and the same behaviour the CI gate tests against. Costs shown are what a real model would have charged.'
              : 'Requests go to a real model through your proxy. Every run and every eval repetition is billed to the account whose key the proxy holds.'}
          </Text>
        </Card>

        {!useMockModel ? (
          <>
            <SectionHeader>Proxy</SectionHeader>
            <Card style={{ gap: space.md }}>
              <View style={{ gap: space.xs }}>
                <Text style={[type.overline, { color: theme.textMuted }]}>Address</Text>
                <TextInput
                  value={urlDraft}
                  onChangeText={(value) => {
                    setUrlDraft(value);
                    setProbe({ status: 'idle' });
                  }}
                  onSubmitEditing={saveUrl}
                  placeholder="http://192.168.1.20:8787"
                  placeholderTextColor={theme.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  inputMode="url"
                  returnKeyType="done"
                  accessibilityLabel="Proxy address"
                  testID="settings-base-url"
                  style={[
                    type.body,
                    {
                      color: theme.text,
                      minHeight: 46,
                      paddingHorizontal: space.md,
                      borderRadius: radius.md,
                      borderWidth: 1,
                      borderColor: urlValid ? theme.borderStrong : theme.danger,
                      backgroundColor: theme.surfaceAlt,
                    },
                  ]}
                />
                {!urlValid ? (
                  <Text style={[type.caption, { color: theme.danger }]}>
                    Enter a full address starting with http:// or https://
                  </Text>
                ) : null}
              </View>

              <View style={{ gap: space.xs }}>
                <Text style={[type.overline, { color: theme.textMuted }]}>Token</Text>
                <TextInput
                  value={tokenDraft}
                  onChangeText={(value) => {
                    setTokenDraft(value);
                    setProbe({ status: 'idle' });
                  }}
                  onSubmitEditing={saveUrl}
                  placeholder="The proxy's PROXY_TOKEN"
                  placeholderTextColor={theme.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  returnKeyType="done"
                  accessibilityLabel="Proxy token"
                  testID="settings-proxy-token"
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
              </View>

              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button
                  label={urlDirty ? 'Save' : 'Saved'}
                  icon={urlDirty ? undefined : 'checkmark'}
                  onPress={saveUrl}
                  disabled={!urlValid || !urlDirty}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Test"
                  icon="pulse-outline"
                  variant="secondary"
                  onPress={() => void testConnection()}
                  loading={probe.status === 'checking'}
                  disabled={!urlValid}
                />
              </View>

              {probe.status === 'ok' ? <Note tone="success">{probe.detail}</Note> : null}
              {probe.status === 'ok' && probe.upstream ? (
                <Note tone="warn" title="The proxy picks the model">
                  {describeUpstream(probe.upstream)}
                </Note>
              ) : null}
              {probe.status === 'error' ? <Note tone="danger">{probe.detail}</Note> : null}

              <Text style={[type.caption, { color: theme.textFaint }]}>
                Start it with <Text style={type.mono}>npm run proxy</Text> on your computer. The API
                key stays there and is never stored on this device; the token only lets this phone
                use the proxy. From a physical phone,{' '}
                <Text style={type.mono}>localhost</Text> is the phone itself — use the computer’s LAN
                address.
              </Text>
            </Card>

            <SectionHeader>Model and effort</SectionHeader>
            {upstream ? (
              <Note tone="warn" title={`Runs use ${upstream.model}`}>
                The proxy replaces the model chosen here, so this choice and the effort setting do
                not apply until it stops doing so.
              </Note>
            ) : null}
            <Card>
              <View accessibilityRole="radiogroup" accessibilityLabel="Model">
                {MODEL_IDS.map((id: ModelId, index) => (
                  <View key={id}>
                    {index > 0 ? <Divider spacing={0} /> : null}
                    <ListRow
                      title={MODEL_RATES[id].label}
                      subtitle={`${perMillion(MODEL_RATES[id].input)} in · ${perMillion(MODEL_RATES[id].output)} out per million tokens`}
                      selected={model === id}
                      onPress={() => set('model', id)}
                    />
                  </View>
                ))}
              </View>

              <Divider />

              <Text style={[type.overline, { color: theme.textMuted, marginBottom: space.sm }]}>
                Effort
              </Text>
              {/* Five options do not fit a segmented control on a phone —
                  "medium" was truncated. Chips wrap instead. */}
              <View accessibilityRole="radiogroup" accessibilityLabel="Effort">
                <ChipRow>
                  {EFFORT_LEVELS.map((level: EffortLevel) => (
                    <Chip
                      key={level}
                      label={level}
                      selected={effort === level}
                      disabled={!supportsEffort}
                      onPress={() => set('effort', level)}
                    />
                  ))}
                </ChipRow>
              </View>
              <Text style={[type.caption, { color: theme.textMuted, marginTop: space.sm }]}>
                {supportsEffort
                  ? 'How hard the model thinks before answering. Higher effort costs more and takes longer.'
                  : `${MODEL_RATES[model].label} has no effort setting, so this is not sent.`}
              </Text>
              <Text style={[type.caption, { color: theme.textFaint, marginTop: space.sm }]}>
                If the chosen model keeps failing, runs fall back to the cheaper models below it —
                never to a more expensive one.
              </Text>
            </Card>
          </>
        ) : null}

        <SectionHeader>Updates</SectionHeader>
        <UpdatesSection />

        <SectionHeader>Data on this device</SectionHeader>
        <Card>
          <ListRow
            icon="document-text-outline"
            title="Notes saved by the agent"
            subtitle={
              noteCount === null
                ? 'Could not read the note store.'
                : noteCount === 0
                  ? 'None. The saveNote tool writes here.'
                  : `${plural(noteCount, 'note')}. Eval runs use a separate throwaway store.`
            }
            right={
              noteCount ? (
                <Button
                  label="Delete"
                  variant="danger"
                  size="sm"
                  onPress={() => void deleteNotes()}
                />
              ) : undefined
            }
          />
          <Divider spacing={0} />
          <View style={{ flexDirection: 'row', gap: space.md, paddingVertical: space.md }}>
            <Ionicons name="lock-closed-outline" size={20} color={theme.textMuted} />
            <Text style={[type.caption, { color: theme.textMuted, flex: 1 }]}>
              Traces, eval results, notes and the crash log are stored on this device and nowhere
              else. Nothing is uploaded; a trace leaves only when you export it.
            </Text>
          </View>
        </Card>

        <Button
          label="Reset settings to defaults"
          variant="ghost"
          onPress={() => void resetAll()}
          style={{ marginTop: space.xl }}
        />

        <View
          accessible
          accessibilityLabel={`AgentProbe version ${Constants.expoConfig?.version ?? ''}. The flight recorder for AI agents.`}
          style={{ alignItems: 'center', gap: space.sm, marginTop: space.xl }}>
          <BrandMark size={44} />
          <Text style={[type.overline, { color: theme.text }]}>
            AgentProbe {Constants.expoConfig?.version ?? ''}
          </Text>
          <Text style={[type.caption, { color: theme.textMuted, textAlign: 'center' }]}>
            The flight recorder for AI agents.
          </Text>
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

export default function Route() {
  return (
    <ErrorBoundary label="Settings">
      <SettingsScreen />
    </ErrorBoundary>
  );
}
