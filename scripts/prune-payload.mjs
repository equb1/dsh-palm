#!/usr/bin/env node
/**
 * 裁剪完整引擎 payload（runtime/build/stage → payload.bin）。
 *
 * 默认 dry-run：只打印会删什么、保护了什么、预计释放多少；加 --write 才真正删除并重打 tar.gz。
 *
 *   node scripts/prune-payload.mjs                  # dry-run
 *   node scripts/prune-payload.mjs --check          # CI：规则自检，危险删除会非 0 退出
 *   node scripts/prune-payload.mjs --write          # 真删 + 重打 payload.bin
 *   node scripts/prune-payload.mjs --stage <dir>    # 指定 stage（测试用）
 *
 * 规则本体在 scripts/lib/prune-rules.mjs：
 *  - 名字叫 doc/test/spec 的目录先做包根 + 运行时引用保护（yaml/dist/doc 就是被这个救回来的）；
 *  - 原生二进制只删非目标平台（win32/darwin/linux-x64/musl），linux-arm64 保留。
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REQUIRED_PAYLOAD_FILES,
  collectDrops,
  missingFiles,
  requiredWouldBeDropped,
} from './lib/prune-rules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const write = process.argv.includes('--write');
const check = process.argv.includes('--check');
const json = process.argv.includes('--json');

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const stage = path.resolve(argValue('--stage') ?? path.join(root, 'runtime/build/stage'));
const asset = path.resolve(
  argValue('--asset') ?? path.join(root, 'app/android/app/src/main/assets/payload.bin'),
);

if (!existsSync(stage)) {
  console.error(`stage not found: ${stage}\n先准备 runtime/build/stage（见 docs/archive/17-handoff.md）`);
  process.exit(1);
}

const report = collectDrops(stage);
const missingBefore = missingFiles(stage, REQUIRED_PAYLOAD_FILES);
const wouldDrop = requiredWouldBeDropped(stage, report, REQUIRED_PAYLOAD_FILES);

if (json) {
  console.log(
    JSON.stringify(
      {
        stage,
        asset,
        drops: report.drops.map((item) => ({ ...item })),
        protected: report.protected,
        bytes: report.bytes,
        files: report.files,
        dirs: report.dirs,
        missingBefore,
        wouldDrop,
      },
      null,
      2,
    ),
  );
} else {
  for (const item of report.drops) {
    console.log(
      `${write ? 'drop' : 'would drop'} ${(item.bytes / 1024 / 1024).toFixed(1).padStart(7)} MB  ${item.path}`,
    );
  }
  for (const item of report.protected) {
    console.log(`protect ${item.path}  ← ${item.by}（${item.reason}）`);
  }
  console.log(
    `\n${write ? '已删除' : '将删除'} ${report.drops.length} 项，约 ${(report.bytes / 1024 / 1024).toFixed(1)} MB`,
  );
  console.log(`stage：${report.files} 个文件 / ${report.dirs} 个目录`);
  if (report.protected.length > 0) {
    console.log(`保护了 ${report.protected.length} 个会被运行时引用的目录`);
  }
}

const problems = [];
if (missingBefore.length > 0) {
  problems.push(`stage 本身缺少运行时必需文件：${missingBefore.join(', ')}`);
}
if (wouldDrop.length > 0) {
  problems.push(`裁剪规则会误删运行时必需文件：${wouldDrop.join(', ')}`);
}

if (problems.length > 0) {
  console.error('\n✗ 裁剪自检失败');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(2);
}

if (!json) console.log('\n✓ 裁剪规则自检通过（必需文件不会被删）');

if (check) {
  process.exit(0);
}

if (write) {
  for (const item of report.drops) {
    console.log(`删除 ${item.path}`);
    try {
      rmSync(path.join(stage, item.path), { recursive: true, force: true });
    } catch (error) {
      console.error(`  failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }

  const tar = path.join(root, 'runtime/build/payload.pruned.tar.gz');
  console.log(`打包 ${tar} …`);
  execFileSync('tar', ['-czf', tar, '-C', stage, '.'], { stdio: 'inherit' });

  // 打包后从 tar 里再列一次：确认关键文件真的还在（防止打包路径/权限问题）
  const listing = execFileSync('tar', ['-tzf', tar], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const entries = new Set(
    listing
      .split('\n')
      .map((line) => line.replace(/^\.\//, '').replace(/\/$/, ''))
      .filter(Boolean),
  );
  const missingInTar = REQUIRED_PAYLOAD_FILES.filter((rel) => !entries.has(rel));
  if (missingInTar.length > 0) {
    console.error(`✗ 打包后的 payload 仍缺必需文件：${missingInTar.join(', ')}`);
    process.exit(1);
  }

  copyFileSync(tar, asset);
  console.log(`已写入 ${asset}（${(statSync(asset).size / 1024 / 1024).toFixed(1)} MB）`);
  console.log(
    '别忘了：升级 RuntimeInstaller.VERSION、更新 scripts/setup-android.sh 的 payload hash、上传 release 资产、跑完整引擎 smoke。',
  );
}
