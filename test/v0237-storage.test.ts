import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';

const ROOT = join(__dirname, '..');

function scanTarEntries(fileBuf: Buffer): Array<{ path: string; type: string; size: number; linkName: string }> {
  const tarBuf =
    fileBuf[0] === 0x28 && fileBuf[1] === 0xb5 && fileBuf[2] === 0x2f && fileBuf[3] === 0xfd
      ? zlib.zstdDecompressSync(fileBuf)
      : zlib.gunzipSync(fileBuf);
  const out: Array<{ path: string; type: string; size: number; linkName: string }> = [];
  let off = 0;
  let pendingLong: string | null = null;
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8) || 0;
    const type = String.fromCharCode(hdr[156]!);
    const linkName = hdr.subarray(157, 257).toString('utf8').replace(/\0.*$/, '');
    const padded = Math.ceil(size / 512) * 512;
    if (type === 'L') {
      pendingLong = tarBuf.subarray(off + 512, off + 512 + size).toString('utf8').replace(/\0.*$/, '');
      off += 512 + padded;
      continue;
    }
    const full = (pendingLong ?? (prefix ? `${prefix}/${rawName}` : rawName)).replace(/^\.?\//, '');
    pendingLong = null;
    out.push({ path: full, type, size, linkName });
    off += 512 + padded;
  }
  return out;
}

describe('v0.2.37 无损磁盘存储瘦身（符号链接去重 + opt/node 前置按需解压）', () => {
  it('payload.bin 将 67 份嵌套 zod@4.6.6 合并为单份 .shared-zod-4.6.6 + 相对软链，且 opt/node 位于最前部', async (t) => {
    const payloadPath = join(ROOT, 'app/android/app/src/main/assets/payload.bin');
    if (!existsSync(payloadPath)) {
      t.skip('payload.bin 未随仓库提交（CI 环境跳过二进制资产校验）');
      return;
    }
    const buf = await readFile(payloadPath);
    const entries = scanTarEntries(buf);

    // 1. opt/node 必须连续排在 payload.bin 最前部，使 TarExtractor 可以早停
    const firstNonNodeIdx = entries.findIndex(
      (e) => e.path !== 'opt' && e.path !== 'opt/' && !e.path.startsWith('opt/node'),
    );
    assert.ok(firstNonNodeIdx > 0, 'payload.bin 开头应为 opt/node 条目');
    const strayNodeAfter = entries
      .slice(firstNonNodeIdx)
      .filter((e) => e.path.startsWith('opt/node'));
    assert.equal(strayNodeAfter.length, 0, 'opt/node 条目不应散落在 opt/dsh 之后');

    // 2. 共享 zod@4.6.6 目录与符号链接完好
    const hasSharedZodPkg = entries.some(
      (e) => e.path === 'opt/dsh/node_modules/@deepseek-ai/.shared-zod-4.6.6/package.json',
    );
    assert.equal(hasSharedZodPkg, true, '应包含去重后的 .shared-zod-4.6.6/package.json');

    const zodSymlinks = entries.filter(
      (e) => e.type === '2' && e.linkName === '../../.shared-zod-4.6.6',
    );
    assert.ok(zodSymlinks.length >= 60, `期望 >=60 条 zod 软链，实际 ${zodSymlinks.length}`);

    // 3. 去重后解压原文体积应明显低于 400 MB（原 580.6 MB）
    const totalRawBytes = entries
      .filter((e) => e.type === '0' || e.type === '\0')
      .reduce((sum, e) => sum + e.size, 0);
    assert.ok(
      totalRawBytes < 400 * 1024 * 1024,
      `去重后 payload.bin 原文应小于 400MB，实际 ${(totalRawBytes / 1048576).toFixed(1)}MB`,
    );
  });

  it('TarExtractor、RuntimeInstaller 与 HostRuntime 具备轻量底座按需解压与缓存清理能力', async () => {
    const tarKt = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/TarExtractor.kt'),
      'utf8',
    );
    const installerKt = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/RuntimeInstaller.kt'),
      'utf8',
    );
    const hostKt = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/HostRuntime.kt'),
      'utf8',
    );

    assert.match(tarKt, /includePrefix:\s*String\?/);
    assert.match(tarKt, /excludePrefix:\s*String\?/);
    assert.match(tarKt, /stopAfterPrefix:\s*Boolean/);
    assert.match(installerKt, /fun installLightBase\(/);
    assert.match(installerKt, /fun lightBaseInstalled\(/);
    assert.match(installerKt, /fun clearFullRuntimeCache\(/);
    assert.match(installerKt, /excludePrefix = "opt\/node"/);
    assert.match(hostKt, /RuntimeInstaller\.installLightBase\(/);
  });
});
