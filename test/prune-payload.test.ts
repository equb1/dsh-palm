/**
 * payload 裁剪规则回归测试。
 *
 * 0.2.8 的教训：按目录名无脑删 `doc`，把 `yaml/dist/doc`（YAML 运行时模块）删掉，
 * 完整引擎启动直接 MODULE_NOT_FOUND。这里用一个小 fixture 钉住：
 *  - 被运行时 JS 相对引用的目录必须保护；
 *  - 包本身就叫 spec/test/docs 时不能整个包删；
 *  - 手机架构 linux-arm64 的原生模块不能当“非目标平台”删掉。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  REQUIRED_PAYLOAD_FILES,
  collectDrops,
  isSafeAfterPrune,
  missingFiles,
  requiredWouldBeDropped,
} from '../scripts/lib/prune-rules.mjs';

function write(root: string, rel: string, content = ''): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeStage(): string {
  const stage = mkdtempSync(path.join(tmpdir(), 'dsh-prune-'));
  // 运行时必需文件
  write(stage, 'bin/sh');
  write(stage, 'opt/node/bin/node');
  write(stage, 'opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js');
  write(stage, 'opt/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  write(stage, 'opt/dsh/node_modules/yaml/package.json', '{}');
  write(stage, 'opt/dsh/node_modules/yaml/dist/index.js', "require('./doc/Document.js');\n");
  write(stage, 'opt/dsh/node_modules/yaml/dist/doc/Document.js', 'module.exports = {};\n');

  // 手机架构的原生模块：必须保留
  write(stage, 'opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node');
  write(stage, 'opt/dsh/node_modules/koffi/linux_arm64/koffi.node');
  write(stage, 'opt/dsh/node_modules/@img/sharp-linux-arm64/lib/sharp-linux-arm64-0.35.5.node');
  // 非目标平台的原生模块：可以删
  write(stage, 'opt/dsh/node_modules/node-pty/prebuilds/linux-x64/pty.node');
  write(stage, 'opt/dsh/node_modules/koffi/musl_arm64/koffi.node');
  write(stage, 'opt/dsh/node_modules/node-pty/prebuilds/win32-x64/conpty.node');

  // 包名本身叫 spec：整个目录是包，不能删
  write(stage, 'opt/dsh/node_modules/@standard-schema/spec/package.json', '{}');
  write(stage, 'opt/dsh/node_modules/@standard-schema/spec/index.js', 'export {};\n');

  // 普通文档/测试/类型：可以删
  write(stage, 'opt/dsh/node_modules/foo/index.js', 'module.exports = 1;\n');
  write(stage, 'opt/dsh/node_modules/foo/docs/guide.md');
  write(stage, 'opt/dsh/node_modules/foo/README.md');
  write(stage, 'opt/dsh/node_modules/foo/index.d.ts');
  write(stage, 'opt/dsh/node_modules/foo/dist/index.js.map');
  // 明确不用的重资源
  write(stage, 'opt/dsh/node_modules/sherpa-onnx-linux-arm64/sherpa-onnx.node');
  write(stage, 'opt/dsh/node_modules/@img/sharp-wasm32/lib/sharp-wasm32.wasm');
  return stage;
}

describe('prune rules', () => {
  const stage = makeStage();
  const report = collectDrops(stage);

  after(() => {
    rmSync(stage, { recursive: true, force: true });
  });

  it('protects runtime-referenced directories (yaml/dist/doc)', () => {
    assert.ok(isSafeAfterPrune(report, 'opt/dsh/node_modules/yaml/dist/doc/Document.js'));
    assert.ok(
      report.protected.some((item) => item.path === 'opt/dsh/node_modules/yaml/dist/doc'),
      `protected=${JSON.stringify(report.protected)}`,
    );
    assert.equal(requiredWouldBeDropped(stage, report).length, 0);
  });

  it('never drops linux-arm64 native binaries', () => {
    assert.ok(isSafeAfterPrune(report, 'opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node'));
    assert.ok(isSafeAfterPrune(report, 'opt/dsh/node_modules/koffi/linux_arm64/koffi.node'));
    assert.ok(
      isSafeAfterPrune(report, 'opt/dsh/node_modules/@img/sharp-linux-arm64/lib/sharp-linux-arm64-0.35.5.node'),
    );
  });

  it('drops foreign-platform native binaries and conpty', () => {
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/node-pty/prebuilds/linux-x64/pty.node'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/koffi/musl_arm64/koffi.node'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/node-pty/prebuilds/win32-x64/conpty.node'));
  });

  it('keeps packages whose own directory is named spec/test/docs', () => {
    assert.ok(isSafeAfterPrune(report, 'opt/dsh/node_modules/@standard-schema/spec/index.js'));
  });

  it('drops ordinary docs/tests/types/sourcemaps', () => {
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/foo/docs/guide.md'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/foo/README.md'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/foo/index.d.ts'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/foo/dist/index.js.map'));
  });

  it('drops unused sherpa/sharp wasm layers', () => {
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/sherpa-onnx-linux-arm64/sherpa-onnx.node'));
    assert.ok(!isSafeAfterPrune(report, 'opt/dsh/node_modules/@img/sharp-wasm32/lib/sharp-wasm32.wasm'));
  });

  it('reports missing required files', () => {
    assert.deepEqual(missingFiles(stage, REQUIRED_PAYLOAD_FILES), []);
    const broken = mkdtempSync(path.join(tmpdir(), 'dsh-prune-broken-'));
    try {
      assert.deepEqual(missingFiles(broken, REQUIRED_PAYLOAD_FILES), REQUIRED_PAYLOAD_FILES);
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});
