import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createSha256 } from './sha256';
import {
  checkDue,
  shouldCheckOnLaunch,
  compareVersions,
  downloadFraction,
  formatBytes,
  parseChecksumFile,
  parseRelease,
  parseVersion,
  releaseSummary,
  updateVerdict,
  type ReleaseInfo,
} from './updates';

/** The shape GitHub's /releases/latest returns, trimmed to what is read. */
const githubRelease = (patch: Record<string, unknown> = {}) => ({
  tag_name: 'v1.3.0',
  html_url: 'https://github.com/dharmendra3840/AgentProbe/releases/tag/v1.3.0',
  published_at: '2026-12-10T10:00:00Z',
  body: '**Install on Android:** download it.\n\n## What\'s Changed\n* Lots by @someone in https://x',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: 'AgentProbe-v1.3.0.apk',
      browser_download_url: 'https://github.com/dharmendra3840/AgentProbe/releases/download/v1.3.0/AgentProbe-v1.3.0.apk',
      size: 111_062_950,
    },
    {
      name: 'AgentProbe-v1.3.0.apk.sha256',
      browser_download_url: 'https://github.com/dharmendra3840/AgentProbe/releases/download/v1.3.0/AgentProbe-v1.3.0.apk.sha256',
      size: 88,
    },
  ],
  ...patch,
});

const release = (version: string): ReleaseInfo => parseRelease(githubRelease({
  tag_name: `v${version}`,
  assets: [
    { name: `AgentProbe-v${version}.apk`, browser_download_url: 'https://example.com/a.apk', size: 10 },
    { name: `AgentProbe-v${version}.apk.sha256`, browser_download_url: 'https://example.com/a.sha256', size: 1 },
  ],
}))!;

describe('versions', () => {
  it('parses tags with or without the v', () => {
    expect(parseVersion('v1.2.1')).toEqual([1, 2, 1]);
    expect(parseVersion('1.10.0')).toEqual([1, 10, 0]);
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('v1.2.1-beta')).toBeNull();
  });

  it('compares numerically, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.1', 'v1.2.1')).toBe(0);
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0);
  });
});

describe('parseRelease', () => {
  it('reads the APK and its checksum', () => {
    const parsed = parseRelease(githubRelease());
    expect(parsed).toMatchObject({
      version: '1.3.0',
      apk: { name: 'AgentProbe-v1.3.0.apk', sizeBytes: 111_062_950 },
    });
    expect(parsed?.checksumUrl).toMatch(/\.apk\.sha256$/);
  });

  it('offers nothing that cannot be verified or is not a release', () => {
    const apkOnly = githubRelease().assets.slice(0, 1);
    expect(parseRelease(githubRelease({ assets: apkOnly }))).toBeNull();
    expect(parseRelease(githubRelease({ draft: true }))).toBeNull();
    expect(parseRelease(githubRelease({ prerelease: true }))).toBeNull();
    expect(parseRelease(githubRelease({ tag_name: 'nightly' }))).toBeNull();
    expect(parseRelease({ message: 'Not Found' })).toBeNull();
  });

  it('ignores an APK named for another version', () => {
    const assets = githubRelease().assets.map((asset) => ({ ...asset, name: asset.name.replace('1.3.0', '1.2.9') }));
    expect(parseRelease(githubRelease({ assets }))).toBeNull();
  });
});

describe('parseChecksumFile', () => {
  const hash = 'aee1e22e860e169f8cea652ddbb6216a44cea58fbd4c4ed74b5067a1c10b9003';

  it('reads sha256sum output for this APK', () => {
    expect(parseChecksumFile(`${hash}  AgentProbe-v1.3.0.apk\n`, 'AgentProbe-v1.3.0.apk')).toBe(hash);
    expect(parseChecksumFile(`${hash.toUpperCase()} *AgentProbe-v1.3.0.apk`, 'AgentProbe-v1.3.0.apk')).toBe(hash);
  });

  it('refuses a checksum for a different file, or a malformed one', () => {
    expect(parseChecksumFile(`${hash}  other.apk`, 'AgentProbe-v1.3.0.apk')).toBeNull();
    expect(parseChecksumFile('abc  AgentProbe-v1.3.0.apk', 'AgentProbe-v1.3.0.apk')).toBeNull();
    expect(parseChecksumFile('Not Found', 'AgentProbe-v1.3.0.apk')).toBeNull();
  });
});

describe('updateVerdict', () => {
  it('offers only a newer version', () => {
    expect(updateVerdict(release('1.3.0'), '1.2.1', null)).toBe('available');
    expect(updateVerdict(release('1.2.1'), '1.2.1', null)).toBe('current');
    // A local build ahead of the latest release is not offered a downgrade.
    expect(updateVerdict(release('1.2.1'), '1.3.0', null)).toBe('current');
  });

  it('respects a skipped version, and only that version', () => {
    expect(updateVerdict(release('1.3.0'), '1.2.1', '1.3.0')).toBe('skipped');
    expect(updateVerdict(release('1.3.1'), '1.2.1', '1.3.0')).toBe('available');
  });
});

describe('checkDue', () => {
  const day = 24 * 60 * 60 * 1000;
  it('checks once a day', () => {
    expect(checkDue(null, 1_000)).toBe(true);
    expect(checkDue(1_000, 1_000 + day - 1)).toBe(false);
    expect(checkDue(1_000, 1_000 + day)).toBe(true);
  });

  it('treats a clock that went backwards as due, rather than never checking again', () => {
    expect(checkDue(10 * day, day)).toBe(true);
  });
});

describe('shouldCheckOnLaunch', () => {
  const base = { lastCheckedAt: 1_000, now: 2_000, pendingVersion: null, skippedVersion: null, installed: '1.2.1' };
  it('waits a day when nothing was found', () => {
    expect(shouldCheckOnLaunch(base)).toBe(false);
  });

  it('looks again on every launch while a found update is not installed', () => {
    expect(shouldCheckOnLaunch({ ...base, pendingVersion: '1.3.0' })).toBe(true);
  });

  it('stops once it is installed or skipped', () => {
    expect(shouldCheckOnLaunch({ ...base, pendingVersion: '1.3.0', installed: '1.3.0' })).toBe(false);
    expect(shouldCheckOnLaunch({ ...base, pendingVersion: '1.3.0', skippedVersion: '1.3.0' })).toBe(false);
  });
});

describe('display helpers', () => {
  it('keeps the hand-written notes and drops the generated list', () => {
    const summary = releaseSummary(githubRelease().body as string);
    expect(summary).toBe('Install on Android: download it.');
  });

  it('shortens long notes', () => {
    expect(releaseSummary('word '.repeat(200), 40).length).toBeLessThanOrEqual(40);
  });

  it('formats sizes and progress', () => {
    expect(formatBytes(111_062_950)).toBe('111 MB');
    expect(formatBytes(2_500_000)).toBe('2.5 MB');
    expect(downloadFraction(50, 200)).toBe(0.25);
    expect(downloadFraction(50, -1)).toBeNull();
  });
});

describe('createSha256', () => {
  it('matches a reference SHA-256 when fed in chunks', () => {
    const data = new Uint8Array(3_000_000).map((_, i) => (i * 31 + 7) & 0xff);
    const hash = createSha256();
    for (let offset = 0; offset < data.length; offset += 1 << 20) {
      hash.update(data.subarray(offset, offset + (1 << 20)));
    }
    expect(hash.hex()).toBe(createHash('sha256').update(data).digest('hex'));
  });

  it('hashes the empty input to the known value', () => {
    expect(createSha256().hex()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});
