/**
 * In-app updates from GitHub Releases.
 *
 * The release workflow publishes every version as `AgentProbe-vX.Y.Z.apk`
 * with `.md5` and `.sha256` checksums beside it. The app reads the latest
 * release, offers it when it is newer, downloads it, checks the MD5 before
 * anything else touches the file, and hands it to Android's installer.
 *
 * MD5 because Android computes it natively in a second or two; SHA-256 in
 * JavaScript takes minutes on Hermes, which has no JIT. The check is there to
 * catch a truncated or corrupted download; the APK itself comes over HTTPS
 * from GitHub. (v1.3.0 verified the `.sha256`, so releases keep publishing it.)
 *
 * This file is the part that decides; it has no device code, so every
 * decision is tested. The device work lives in src/runtime/updater.ts.
 */

import { z } from 'zod';

export const RELEASES_REPO = 'dharmendra3840/AgentProbe';
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
/** Automatic checks run at most this often; "Check now" ignores it. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface ReleaseInfo {
  /** "1.3.0", from the tag "v1.3.0". */
  version: string;
  tag: string;
  pageUrl: string;
  publishedAt: string;
  notes: string;
  apk: { name: string; url: string; sizeBytes: number };
  checksumUrl: string;
}

const AssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string().url(),
  size: z.number().int().nonnegative(),
});

const ReleaseSchema = z.object({
  tag_name: z.string(),
  html_url: z.string().url(),
  published_at: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  assets: z.array(AssetSchema),
});

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** "v1.2.1" or "1.2.1" -> [1, 2, 1]; null for anything else. */
export function parseVersion(text: string): [number, number, number] | null {
  const match = VERSION.exec(text.trim().replace(/^v/i, ''));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when a < b, 0 when equal, positive when a > b. Unparseable sorts lowest. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return (left ? 1 : 0) - (right ? 1 : 0);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * Reads GitHub's "latest release" answer. Null when it is not a usable app
 * release: a draft or pre-release, a tag that is not a version, or no APK
 * with its checksum beside it. Offering an update that cannot be verified is
 * worse than offering none.
 */
export function parseRelease(json: unknown): ReleaseInfo | null {
  const parsed = ReleaseSchema.safeParse(json);
  if (!parsed.success) return null;
  const release = parsed.data;
  if (release.draft || release.prerelease) return null;
  if (!parseVersion(release.tag_name)) return null;

  const version = release.tag_name.replace(/^v/i, '');
  const apkName = `AgentProbe-v${version}.apk`;
  const apk = release.assets.find((asset) => asset.name === apkName);
  const checksum = release.assets.find((asset) => asset.name === `${apkName}.md5`);
  if (!apk || !checksum) return null;

  return {
    version,
    tag: release.tag_name,
    pageUrl: release.html_url,
    publishedAt: release.published_at ?? '',
    notes: release.body ?? '',
    apk: { name: apk.name, url: apk.browser_download_url, sizeBytes: apk.size },
    checksumUrl: checksum.browser_download_url,
  };
}

/**
 * The hash from an `md5sum` line ("<32 hex>  <name>"). The file must name
 * this APK: a checksum for some other file proves nothing about this one.
 */
export function parseChecksumFile(text: string, apkName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{32})\s+\*?(\S+)\s*$/.exec(line.trim());
    if (match && match[2] === apkName) return match[1].toLowerCase();
  }
  return null;
}

export type UpdateVerdict =
  /** Installed version is the latest, or newer (a local build). */
  | 'current'
  | 'available'
  /** Newer, but the user chose to skip this exact version. */
  | 'skipped';

export function updateVerdict(
  release: ReleaseInfo,
  installedVersion: string,
  skippedVersion: string | null,
): UpdateVerdict {
  if (compareVersions(release.version, installedVersion) <= 0) return 'current';
  return skippedVersion === release.version ? 'skipped' : 'available';
}

/** Whether an automatic check is due. A clock that went backwards counts as due. */
/**
 * Whether to look on launch. Once a day normally, but while a newer version
 * found earlier is still not installed (and not skipped), every launch, so
 * closing the app does not hide the update for a day.
 */
export function shouldCheckOnLaunch(input: {
  lastCheckedAt: number | null;
  now: number;
  pendingVersion: string | null;
  skippedVersion: string | null;
  installed: string;
}): boolean {
  const { pendingVersion, skippedVersion, installed } = input;
  const pending =
    pendingVersion !== null &&
    pendingVersion !== skippedVersion &&
    parseVersion(pendingVersion) !== null &&
    compareVersions(pendingVersion, installed) > 0;
  return pending || checkDue(input.lastCheckedAt, input.now);
}

export function checkDue(lastCheckedAt: number | null, now: number, intervalMs = CHECK_INTERVAL_MS): boolean {
  if (lastCheckedAt === null) return true;
  const elapsed = now - lastCheckedAt;
  return elapsed < 0 || elapsed >= intervalMs;
}

/**
 * The release notes, short enough for a banner: the hand-written part above
 * GitHub's generated "What's Changed" list, without Markdown links.
 */
export function releaseSummary(notes: string, maxChars = 280): string {
  const handWritten = notes.split(/\n#{1,3}\s*What's Changed/i)[0];
  const plain = handWritten
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > maxChars ? `${plain.slice(0, maxChars - 1).trimEnd()}…` : plain;
}

/** "111 MB" style, for download prompts and progress. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(bytes >= 10_000_000 ? 0 : 1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

/** 0..1, or null when the size is unknown. */
export function downloadFraction(written: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.min(1, Math.max(0, written / total));
}
