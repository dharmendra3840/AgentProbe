/**
 * Device side of in-app updates (Android): fetch the latest release, download
 * the APK, verify its SHA-256, hand it to the system installer.
 *
 * Android always shows its own install screen for an app from outside the
 * store; no app can install itself silently, and this one does not try.
 */

import Constants from 'expo-constants';
import { Directory, File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Network from 'expo-network';
import { Platform } from 'react-native';

import { createSha256 } from '@/core/sha256';
import { LATEST_RELEASE_URL, parseChecksumFile, parseRelease, type ReleaseInfo } from '@/core/updates';

const FETCH_TIMEOUT_MS = 15_000;
const HASH_CHUNK_BYTES = 1 << 20;
const FLAG_GRANT_READ_URI_PERMISSION = 1;
const APK_MIME = 'application/vnd.android.package-archive';

/** Updates install APKs, which only Android can do. */
export const updatesSupported = Platform.OS === 'android';

/** The version this build was made as (app.json `version`). */
export function installedVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

export class UpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateError';
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new UpdateError(
      controller.signal.aborted
        ? 'GitHub did not answer within 15 seconds.'
        : 'Could not reach GitHub. Check your connection.',
    );
  } finally {
    clearTimeout(timer);
  }
}

/** The latest usable release, or null when there is none. */
export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  const response = await fetchWithTimeout(LATEST_RELEASE_URL, {
    headers: { accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return null;
  if (response.status === 403 || response.status === 429) {
    throw new UpdateError('GitHub is rate-limiting update checks from this network. Try again in an hour.');
  }
  if (!response.ok) throw new UpdateError(`GitHub answered with HTTP ${response.status}.`);
  return parseRelease(await response.json());
}

export async function isOnCellular(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    return state.type === Network.NetworkStateType.CELLULAR;
  } catch {
    return false;
  }
}

function updatesDirectory(): Directory {
  const directory = new Directory(Paths.cache, 'updates');
  if (!directory.exists) directory.create({ intermediates: true });
  return directory;
}

/** Deletes downloaded APKs other than `keep`, so 100 MB files do not pile up. */
export function cleanDownloads(keep?: string): void {
  try {
    const directory = new Directory(Paths.cache, 'updates');
    if (!directory.exists) return;
    for (const entry of directory.list()) {
      if (entry instanceof File && entry.name !== keep) entry.delete();
    }
  } catch {
    // Cache cleanup is best effort; the OS also clears this folder.
  }
}

/**
 * Downloads and verifies the release's APK. The file is deleted unless its
 * SHA-256 matches the published one: a truncated or altered download never
 * reaches the installer.
 */
export async function downloadVerifiedApk(
  release: ReleaseInfo,
  callbacks: {
    onDownload: (bytesWritten: number, totalBytes: number) => void;
    onVerify: (bytesHashed: number, totalBytes: number) => void;
  },
  signal: AbortSignal,
): Promise<File> {
  const checksumResponse = await fetchWithTimeout(release.checksumUrl);
  if (!checksumResponse.ok) {
    throw new UpdateError(`Could not fetch the checksum (HTTP ${checksumResponse.status}).`);
  }
  const expected = parseChecksumFile(await checksumResponse.text(), release.apk.name);
  if (!expected) throw new UpdateError('The release has no checksum for its APK, so it cannot be verified.');

  cleanDownloads();
  const destination = new File(updatesDirectory(), release.apk.name);
  let apk: File;
  try {
    apk = await File.downloadFileAsync(release.apk.url, destination, {
      idempotent: true,
      signal,
      onProgress: ({ bytesWritten, totalBytes }) =>
        callbacks.onDownload(bytesWritten, totalBytes > 0 ? totalBytes : release.apk.sizeBytes),
    });
  } catch (err) {
    if (destination.exists) destination.delete();
    if (signal.aborted) throw err;
    throw new UpdateError(`The download failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const total = apk.size ?? release.apk.sizeBytes;
  const handle = apk.open();
  const hash = createSha256();
  let hashed = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new UpdateError('Cancelled.');
      const chunk = handle.readBytes(HASH_CHUNK_BYTES);
      if (chunk.length === 0) break;
      hash.update(chunk);
      hashed += chunk.length;
      callbacks.onVerify(hashed, total);
      // Hashing 100 MB is seconds of JS; give the UI a frame between chunks.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    handle.close();
  }

  const actual = hash.hex();
  if (actual !== expected) {
    apk.delete();
    throw new UpdateError(
      'The download does not match the published checksum, so it was deleted and not installed. Try again.',
    );
  }
  return apk;
}

/** Opens Android's installer on a verified APK. The user confirms there. */
export async function openInstaller(apk: File): Promise<void> {
  if (!apk.exists) throw new UpdateError('The downloaded update is gone. Download it again.');
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: apk.contentUri,
    type: APK_MIME,
    flags: FLAG_GRANT_READ_URI_PERMISSION,
  });
}

