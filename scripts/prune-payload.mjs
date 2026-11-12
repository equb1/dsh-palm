#!/usr/bin/env node
/**
 * 裁剪完整引擎 payload（runtime/build/stage → payload.bin）。
 *
 * 默认 dry-run，只打印会删什么、预计释放多少；加 --write 才真正删除并重打 tar.gz。
 * 只删“运行时不需要”的东西：类型声明、source map、测试/文档、Windows 调试
 * 二进制、未使用的 voice/wasm。source `.ts` 先不自动删（有些包 exports 指到 .ts），
 * 只报告，确认完整引擎 smoke 通过后再手动处理。
 *
 *   node scripts/prune-payload.mjs
 *   node scripts/prune-payload.mjs --write
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(root, 'runtime/build/stage');
const asset = path.join(root, 'app/android/app/src/main/assets/payload.bin');
const write = process.argv.includes('--write');

if (!existsSync(stage)) {
  console.error(`stage not found: ${stage}\n先准备 runtime/build/stage（见 docs/archive/17-handoff.md）`);
  process.exit(1);
}

const KEEP = new Set(['package.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt']);
const TEXT_EXT = new Set(['.d.ts', '.d.mts', '.d.cts', '.map']);
const DROP_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'docs', 'doc', 'examples', 'example']);
const DROP_FILES = new Set(['.pdb', '.exe', '.dll']);

function sizeOf(file) {
  try {
    const info = statSync(file);
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const child of readdirSync(file)) total += sizeOf(path.join(file, child));
    return total;
  } catch {
    return 0;
  }
}

function shouldDropFile(file) {
  const ext = path.extname(file);
  if (TEXT_EXT.has(ext) || DROP_FILES.has(ext)) return true;
  if (/(^|[\\/])README(\.[a-z]{2})?\.md$/i.test(file)) return true;
  if (/(^|[\\/])(CHANGELOG|HISTORY|CONTRIBUTING)(\.[a-z]{2})?\.md$/i.test(file)) return true;
  // node-pty 的 Windows conpty 调试/运行文件
  if (/[\\/](win32|windows|darwin|macos|linux-x64|linux-arm64)[\\/]/.test(file)) {
    return /\.(pdb|exe|dll|node)$/i.test(file) || /conpty/i.test(file);
  }
  return false;
}

const toDrop = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (DROP_DIRS.has(entry.name)) {
        toDrop.push(full);
        continue;
      }
      // 未使用的 voice：没有电话端语音 UI，sherpa 原生库很大
      if (entry.name === 'sherpa-onnx-linux-arm64' || entry.name === 'sharp-wasm32') {
        toDrop.push(full);
        continue;
      }
      if (entry.name === 'node_modules' && dir !== path.join(stage, 'opt/dsh')) {
        walk(full);
        continue;
      }
      walk(full);
      continue;
    }
    if (KEEP.has(entry.name)) continue;
    if (shouldDropFile(full)) toDrop.push(full);
  }
}
walk(stage);

let freed = 0;
for (const target of toDrop) {
  const bytes = sizeOf(target);
  freed += bytes;
  const rel = path.relative(stage, target);
  console.log(`${write ? 'drop' : 'would drop'} ${(bytes / 1024 / 1024).toFixed(1).padStart(7)} MB  ${rel}`);
  if (write) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch (error) {
      console.error(`  failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

console.log(`\n${write ? '已删除' : '将删除'} ${toDrop.length} 项，约 ${(freed / 1024 / 1024).toFixed(1)} MB`);

const before = sizeOf(stage);
console.log(`stage 当前大小：${(before / 1024 / 1024).toFixed(1)} MB`);

if (write) {
  const tar = path.join(root, 'runtime/build/payload.pruned.tar.gz');
  console.log(`打包 ${tar} …`);
  execFileSync('tar', ['-czf', tar, '-C', stage, '.'], { stdio: 'inherit' });
  copyFileSync(tar, asset);
  console.log(`已写入 ${asset}（${(statSync(asset).size / 1024 / 1024).toFixed(1)} MB）`);
  console.log('别忘了：升级 RuntimeInstaller.VERSION、更新 setup-android.sh 的 payload hash、跑完整引擎 smoke。');
}
