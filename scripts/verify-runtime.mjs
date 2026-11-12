#!/usr/bin/env node
/**
 * 运行时资产自检：payload.bin / rootfs.bin / python.bin 里该有的文件在不在。
 *
 * 完整模式启动失败最常见的原因不是 Android 代码，而是裁剪/打包时把运行时文件删了
 * （0.2.8 的 `yaml/dist/doc` 就是这样）。这个脚本在打包前、上传前都能跑：
 *
 *   node scripts/verify-runtime.mjs                 # 校验默认 assets
 *   node scripts/verify-runtime.mjs --payload <bin> # 只校验某个 payload
 *   node scripts/verify-runtime.mjs --stage <dir>   # 校验解压后的 stage
 *   node scripts/verify-runtime.mjs --json
 *
 * 退出码：0 通过；1 缺文件；2 参数/读取错误。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OPTIONAL_RUNTIME_FILES,
  REQUIRED_PAYLOAD_FILES,
  REQUIRED_ROOTFS_FILES,
  collectDrops,
  missingFiles,
  requiredWouldBeDropped,
} from './lib/prune-rules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function normalize(entry) {
  return entry.replace(/^\.\//, '').replace(/\/$/, '');
}

function listTar(archive) {
  const output = execFileSync('tar', ['-tzf', archive], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return new Set(output.split('\n').map(normalize).filter(Boolean));
}

function humanSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function checkPayload(file) {
  const info = { kind: 'payload', file, ok: true, errors: [], warnings: [], entries: 0 };
  const entries = listTar(file);
  info.entries = entries.size;
  info.bytes = statSync(file).size;

  for (const rel of REQUIRED_PAYLOAD_FILES) {
    if (!entries.has(rel)) info.errors.push(`缺必需文件：${rel}`);
  }

  // 可选原生模块：包存在时，对应 arm64 二进制必须存在（删了不会启动失败，但功能会坏）
  const has = (fragment) => [...entries].some((entry) => entry.includes(fragment));
  if (has('node_modules/node-pty/')) {
    for (const rel of OPTIONAL_RUNTIME_FILES.filter((item) => item.includes('node-pty'))) {
      if (!entries.has(rel)) info.errors.push(`有 node-pty 但缺 arm64 预编译：${rel}`);
    }
  }
  if (has('node_modules/sharp/') && has('@img/sharp-linux-arm64/')) {
    const hasSharpArm64 = [...entries].some(
      (entry) => entry.includes('/@img/sharp-linux-arm64/lib/') && entry.endsWith('.node'),
    );
    if (!hasSharpArm64) info.errors.push('有 sharp 但缺 @img/sharp-linux-arm64/lib/*.node');
  }
  if (has('@koromix/koffi-linux-arm64/')) {
    const hasKoffiGlibc = [...entries].some(
      (entry) => entry.includes('/@koromix/koffi-linux-arm64/linux_arm64/') && entry.endsWith('.node'),
    );
    if (!hasKoffiGlibc) info.errors.push('有 koffi 但缺 linux_arm64（glibc）的 koffi.node');
  }
  if (has('node-addon-require-builtin')) {
    const hasLoader = [...entries].some(
      (entry) => entry.includes('node-addon-require-builtin') && entry.endsWith('.node'),
    );
    if (!hasLoader) info.errors.push('有 node-addon-require-builtin 但缺 arm64 的 .node');
  }

  info.ok = info.errors.length === 0;
  return info;
}

function checkRootfs(file) {
  const info = { kind: 'rootfs', file, ok: true, errors: [], entries: 0 };
  const entries = listTar(file);
  info.entries = entries.size;
  info.bytes = statSync(file).size;
  for (const rel of [...REQUIRED_ROOTFS_FILES, 'etc/os-release']) {
    if (!entries.has(rel)) info.errors.push(`缺必需文件：${rel}`);
  }
  info.ok = info.errors.length === 0;
  return info;
}

function checkPython(file) {
  const info = { kind: 'python', file, ok: true, errors: [], warnings: [], entries: 0 };
  const entries = listTar(file);
  info.entries = entries.size;
  info.bytes = statSync(file).size;
  if (!entries.has('usr/bin/python3')) info.errors.push('缺 usr/bin/python3');
  const hasStdlib = [...entries].some((entry) => entry.startsWith('usr/lib/python3.12/'));
  if (!hasStdlib) info.errors.push('缺 usr/lib/python3.12/ 标准库');
  // Python 层是 Windows 打的，历史版本里带过 CRLF 的 xdg-user-dir；
  // 它会覆盖 HostService 写的 LF shim。当前 prepare 顺序已改为 Python → Shims，
  // 这里只提示，避免旧 release 资产直接判死。
  if (entries.has('usr/local/bin/xdg-user-dir')) {
    try {
      const text = execFileSync('tar', ['-xOzf', file, 'usr/local/bin/xdg-user-dir'], {
        encoding: 'utf8',
      });
      if (text.includes('\r')) {
        info.warnings.push(
          'Python 层里的 usr/local/bin/xdg-user-dir 是 CRLF；' +
            '已由 prepare 顺序（ensurePython → ensureShims）覆盖，建议下次重建该层时改成 LF',
        );
      }
    } catch {
      info.warnings.push('无法读取 Python 层里的 xdg-user-dir，跳过 CRLF 检查');
    }
  }
  info.ok = info.errors.length === 0;
  return info;
}

function checkStage(dir) {
  const info = { kind: 'stage', file: dir, ok: true, errors: [], protected: [], drops: 0 };
  const missing = missingFiles(dir, REQUIRED_PAYLOAD_FILES);
  for (const rel of missing) info.errors.push(`stage 缺必需文件：${rel}`);
  const report = collectDrops(dir);
  info.drops = report.drops.length;
  info.protected = report.protected;
  for (const rel of requiredWouldBeDropped(dir, report, REQUIRED_PAYLOAD_FILES)) {
    info.errors.push(`裁剪会误删必需文件：${rel}`);
  }
  info.ok = info.errors.length === 0;
  return info;
}

function report(results) {
  let failed = false;
  for (const result of results) {
    const tag = result.ok ? '✓' : '✗';
    const extra =
      result.kind === 'stage'
        ? `${result.drops} 项待删 / ${result.protected.length} 项受保护`
        : `${result.entries} 个条目 / ${humanSize(result.bytes)}`;
    console.log(`${tag} ${result.kind}  ${extra}  ${result.file}`);
    for (const warning of result.warnings ?? []) console.log(`  ! ${warning}`);
    for (const error of result.errors) {
      failed = true;
      console.log(`  - ${error}`);
    }
  }
  return failed;
}

const results = [];
try {
  const stageArg = argValue('--stage');
  const payloadArg = argValue('--payload');
  const rootfsArg = argValue('--rootfs');
  const pythonArg = argValue('--python');
  const assetsDir = path.resolve(argValue('--assets-dir') ?? path.join(root, 'app/android/app/src/main/assets'));

  if (stageArg) {
    results.push(checkStage(path.resolve(stageArg)));
  } else if (payloadArg) {
    results.push(checkPayload(path.resolve(payloadArg)));
  } else if (rootfsArg || pythonArg) {
    if (rootfsArg) results.push(checkRootfs(path.resolve(rootfsArg)));
    if (pythonArg) results.push(checkPython(path.resolve(pythonArg)));
  } else {
    const payload = path.join(assetsDir, 'payload.bin');
    const rootfs = path.join(assetsDir, 'rootfs.bin');
    const python = path.join(assetsDir, 'python.bin');
    if (!existsSync(payload) && !existsSync(rootfs)) {
      console.error(`✗ ${assetsDir} 下没有 payload.bin / rootfs.bin（Lite 构建可忽略）`);
      process.exit(2);
    }
    if (existsSync(payload)) results.push(checkPayload(payload));
    if (existsSync(rootfs)) results.push(checkRootfs(rootfs));
    if (existsSync(python)) results.push(checkPython(python));
  }
} catch (error) {
  console.error(`✗ 读取运行时资产失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

if (json) {
  console.log(JSON.stringify(results, null, 2));
  process.exit(results.every((result) => result.ok) ? 0 : 1);
}

const failed = report(results);
if (failed) {
  console.error('\n✗ 运行时自检失败：先修 payload 再打 APK。');
  process.exit(1);
}
console.log('\n✓ 运行时自检通过');
