/**
 * In-app update UI: a banner on the Agent screen when a new version is out,
 * and the Updates section in Settings. Both read the same store, so a
 * download started in one shows its progress in the other.
 */

import { ActivityIndicator, Linking, Switch, Text, View } from 'react-native';

import { confirm } from '@/components/ui/feedback';
import { Button, Card, Divider, KeyValue, Note, ProgressBar } from '@/components/ui/primitives';
import { space, type, useTheme } from '@/constants/design';
import { formatBytes, releaseSummary, RELEASES_REPO, type ReleaseInfo } from '@/core/updates';
import { installedVersion, isOnCellular, updatesSupported } from '@/runtime/updater';
import { useUpdates, type UpdateStatus } from '@/state/updates';

const RELEASES_PAGE = `https://github.com/${RELEASES_REPO}/releases`;

/** Asks before spending ~100 MB of mobile data. */
async function startDownload(release: ReleaseInfo): Promise<void> {
  if (await isOnCellular()) {
    const ok = await confirm({
      title: 'Download on mobile data?',
      message: `The update is ${formatBytes(release.apk.sizeBytes)}. You are not on Wi-Fi.`,
      confirmLabel: 'Download',
    });
    if (!ok) return;
  }
  await useUpdates.getState().download();
}

function percent(progress: number | null): string {
  return progress === null ? '' : ` · ${Math.round(progress * 100)}%`;
}

/** Progress, install and retry controls shared by the banner and Settings. */
function UpdateProgress({ status, release }: { status: UpdateStatus; release: ReleaseInfo }) {
  const theme = useTheme();
  const progress = useUpdates((state) => state.progress);
  const error = useUpdates((state) => state.error);
  const cancel = useUpdates((state) => state.cancel);
  const install = useUpdates((state) => state.install);

  if (status === 'downloading') {
    const label = `Downloading ${release.version}${percent(progress)}`;
    return (
      <View style={{ gap: space.sm }}>
        <Text style={[type.caption, { color: theme.textMuted }]}>{label}</Text>
        <ProgressBar value={progress ?? 0} label={label} />
        <Button label="Cancel" variant="ghost" size="sm" onPress={cancel} testID="update-cancel" />
      </View>
    );
  }
  if (status === 'verifying') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <ActivityIndicator size="small" color={theme.accent} />
        <Text style={[type.caption, { color: theme.textMuted, flex: 1 }]}>
          Checking the download is complete and intact…
        </Text>
      </View>
    );
  }
  if (status === 'ready') {
    return (
      <View style={{ gap: space.sm }}>
        <Button label={`Install ${release.version}`} icon="download-outline" onPress={() => void install()} testID="update-install" />
        <InstallHint />
      </View>
    );
  }
  if (status === 'error') {
    return (
      <View style={{ gap: space.sm }}>
        {error ? <Text style={[type.caption, { color: theme.danger }]}>{error}</Text> : null}
        <Button label="Try again" variant="secondary" size="sm" onPress={() => void startDownload(release)} />
      </View>
    );
  }
  return null;
}

function InstallHint() {
  const theme = useTheme();
  return (
    <Text style={[type.caption, { color: theme.textFaint }]}>
      Android asks you to confirm. The first time, it may say installs from this app are blocked: tap
      Settings, allow AgentProbe, then go back. Your traces, suites and settings are kept.
    </Text>
  );
}

/** Agent screen: shown only when there is something to act on. */
export function UpdateBanner() {
  const status = useUpdates((state) => state.status);
  const release = useUpdates((state) => state.release);
  const dismissed = useUpdates((state) => state.dismissed);
  const dismiss = useUpdates((state) => state.dismiss);
  const skip = useUpdates((state) => state.skip);

  if (!updatesSupported || !release) return null;
  const active = status === 'downloading' || status === 'verifying' || status === 'ready';
  const offered = status === 'available' && !dismissed;
  const failed = status === 'error' && !dismissed;
  if (!active && !offered && !failed) return null;

  return (
    <Note
      tone={failed ? 'danger' : 'info'}
      title={`AgentProbe ${release.version} is available`}
      onDismiss={active ? undefined : dismiss}
      action={
        offered ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          <Button
            label="Update"
            icon="arrow-down-circle-outline"
            size="sm"
            onPress={() => void startDownload(release)}
            testID="update-start"
          />
          <Button label="Skip this version" variant="ghost" size="sm" onPress={skip} />
        </View>
        ) : (
        <View style={{ minWidth: 220, alignSelf: 'stretch' }}>
          <UpdateProgress status={status} release={release} />
        </View>
        )
      }>
      {offered
        ? `A ${formatBytes(release.apk.sizeBytes)} download, checked against the release's checksum before it installs. Your traces and settings are kept.`
        : `You have ${installedVersion()}.`}
    </Note>
  );
}

/** Settings: version, last check, check now, auto-check. */
export function UpdatesSection() {
  const theme = useTheme();
  const status = useUpdates((state) => state.status);
  const release = useUpdates((state) => state.release);
  const error = useUpdates((state) => state.error);
  const autoCheck = useUpdates((state) => state.autoCheck);
  const lastCheckedAt = useUpdates((state) => state.lastCheckedAt);
  const skippedVersion = useUpdates((state) => state.skippedVersion);
  const check = useUpdates((state) => state.check);
  const setAutoCheck = useUpdates((state) => state.setAutoCheck);

  const version = installedVersion();

  if (!updatesSupported) {
    return (
      <Card style={{ gap: space.sm }}>
        <KeyValue label="Version" value={version} />
        <Text style={[type.caption, { color: theme.textMuted }]}>
          In-app updates install Android APKs. Here, get new builds from the releases page.
        </Text>
        <Button
          label="Open releases"
          icon="open-outline"
          variant="secondary"
          size="sm"
          onPress={() => void Linking.openURL(RELEASES_PAGE)}
        />
      </Card>
    );
  }

  const statusLine =
    status === 'checking'
      ? 'Checking GitHub for a newer version…'
      : status === 'current'
        ? release && skippedVersion === release.version && release.version !== version
          ? `${release.version} is out; you chose to skip it.`
          : `You are on the latest version.`
        : status === 'available' && release
          ? `${release.version} is available (${formatBytes(release.apk.sizeBytes)}).`
          : status === 'downloading' || status === 'verifying' || status === 'ready'
            ? 'Update in progress.'
            : status === 'error'
              ? (error ?? 'The update check failed.')
              : lastCheckedAt
                ? 'Tap Check now to look again.'
                : 'Not checked yet.';

  return (
    <Card style={{ gap: space.sm }}>
      <KeyValue label="Version" value={version} />
      <KeyValue
        label="Last checked"
        value={lastCheckedAt ? new Date(lastCheckedAt).toLocaleString() : 'never'}
      />
      <Text
        testID="update-status"
        style={[type.caption, { color: status === 'error' ? theme.danger : theme.textMuted }]}>
        {statusLine}
      </Text>

      {release && (status === 'available' || (status === 'current' && skippedVersion === release.version && release.version !== version)) ? (
        <>
          {releaseSummary(release.notes) ? (
            <Text style={[type.caption, { color: theme.textMuted }]}>{releaseSummary(release.notes)}</Text>
          ) : null}
          <Button
            label={`Update to ${release.version}`}
            icon="arrow-down-circle-outline"
            size="sm"
            onPress={() => void startDownload(release)}
            testID="update-start-settings"
          />
        </>
      ) : null}
      {release && (status === 'downloading' || status === 'verifying' || status === 'ready') ? (
        <UpdateProgress status={status} release={release} />
      ) : null}

      <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
        <Button
          label="Check now"
          icon="refresh-outline"
          variant="secondary"
          size="sm"
          loading={status === 'checking'}
          disabled={status === 'downloading' || status === 'verifying'}
          onPress={() => void check(true)}
          testID="update-check"
        />
        {release ? (
          <Button
            label="Release notes"
            icon="open-outline"
            variant="ghost"
            size="sm"
            onPress={() => void Linking.openURL(release.pageUrl)}
          />
        ) : null}
      </View>

      <Divider spacing={space.xs} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Text style={[type.label, { color: theme.text }]}>Check automatically</Text>
          <Text style={[type.caption, { color: theme.textFaint }]}>
            Once a day, on launch. Nothing downloads until you tap Update.
          </Text>
        </View>
        <Switch
          value={autoCheck}
          onValueChange={setAutoCheck}
          accessibilityLabel="Check for updates automatically"
          trackColor={{ true: theme.accent, false: theme.borderStrong }}
        />
      </View>
    </Card>
  );
}
