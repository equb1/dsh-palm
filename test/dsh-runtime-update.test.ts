import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareDshVersions,
  formatBytesCompact,
  parseRuntimeManifest,
} from '../app/src/lib/dshRuntimeUpdate';

test('compareDshVersions orders semver and prereleases correctly', () => {
  assert.ok(compareDshVersions('0.2.2-rc.5', '0.2.1-rc.5') > 0);
  assert.ok(compareDshVersions('0.2.2', '0.2.2-rc.5') > 0);
  assert.ok(compareDshVersions('0.2.3-alpha.1', '0.2.2') > 0);
  assert.ok(compareDshVersions('0.2.3-alpha.10', '0.2.3-alpha.2') > 0);
  assert.ok(compareDshVersions('0.2.3-rc.1', '0.2.3-alpha.9') > 0);
  assert.equal(compareDshVersions('0.2.2-rc.5', '0.2.2-rc.5'), 0);
});

test('parseRuntimeManifest validates required fields and sha256', () => {
  const validSha = 'a'.repeat(64);
  const parsed = parseRuntimeManifest({
    version: '0.2.3',
    tarUrl: 'https://example.com/dsh-layer-0.2.3.tar.gz',
    sha256: validSha.toUpperCase(),
    bytes: 82_000_000,
    publishedAt: '2026-11-27T00:00:00Z',
    pluginCompatUrl: 'https://example.com/plugin-compat.json',
    notes: '升级到 DSH 0.2.3',
  });
  assert.ok(parsed);
  assert.equal(parsed.version, '0.2.3');
  assert.equal(parsed.sha256, validSha);
  assert.equal(parsed.pluginCompatUrl, 'https://example.com/plugin-compat.json');

  assert.equal(parseRuntimeManifest({ version: '0.2.3', tarUrl: 'http://x', sha256: 'bad' }), null);
  assert.equal(parseRuntimeManifest({ version: '0.2.3', tarUrl: 'ftp://x', sha256: validSha }), null);
  assert.equal(parseRuntimeManifest(null), null);
});

test('formatBytesCompact formats MB/KB cleanly', () => {
  assert.equal(formatBytesCompact(75 * 1024 * 1024), '75.0 MB');
  assert.equal(formatBytesCompact(512 * 1024), '512 KB');
  assert.equal(formatBytesCompact(0), '—');
});
