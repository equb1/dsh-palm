/**
 * tar 条目解析回归测试。
 *
 * 0.2.8 的教训：Windows 上 bsdtar 写 stdout 走文本模式，`tar -tzf` 每行是 CRLF。
 * 旧代码 `split('\n')` 得到 `usr/bin/sh\r`，runtime 自检会把所有资产判成缺文件，
 * `prune-payload --write` 也会在删完 stage 后才报错。这里钉住两件事：
 *  - normalize 去掉 CR / 前导 `./` / 目录尾 `/`；
 *  - 真实 tar 包列出来的条目能直接和 `REQUIRED_*` 里的路径对上。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { listTarEntries, normalizeTarEntry } from '../scripts/lib/tar-entries.mjs';

describe('tar entry parsing', () => {
  it('normalizes CRLF, leading ./ and directory slashes', () => {
    assert.equal(normalizeTarEntry('usr/bin/sh\r'), 'usr/bin/sh');
    assert.equal(normalizeTarEntry('usr/bin/sh\r\n'), 'usr/bin/sh');
    assert.equal(normalizeTarEntry('./opt/node/bin/node'), 'opt/node/bin/node');
    assert.equal(normalizeTarEntry('usr/bin/\r'), 'usr/bin');
    assert.equal(normalizeTarEntry('./'), '');
    assert.equal(normalizeTarEntry('.'), '');
  });

  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tar-'));
  const archive = path.join(dir, 'payload.tar.gz');

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists a real archive with browser-independent paths', () => {
    const write = (rel: string, content = '') => {
      const file = path.join(dir, 'stage', rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    write('usr/bin/sh', '#!/bin/sh\n');
    write('opt/dsh/node_modules/yaml/dist/doc/Document.js', "module.exports = {};\n");
    write('opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node');

    execFileSync('tar', ['-czf', archive, '-C', path.join(dir, 'stage'), '.'], {
      stdio: 'ignore',
    });

    const entries = listTarEntries(archive);
    assert.ok(entries.has('usr/bin/sh'), `missing usr/bin/sh: ${[...entries].slice(0, 5)}`);
    assert.ok(entries.has('opt/dsh/node_modules/yaml/dist/doc/Document.js'));
    assert.ok(entries.has('opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node'));
    assert.ok([...entries].every((entry) => !entry.endsWith('\r')));
  });
});
