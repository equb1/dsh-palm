#!/usr/bin/env node
/**
 * 构建可独立热更新的 DSH 运行时层（仅含裁剪校验后的 `node_modules/` + `package.json`），
 * 以及配套的 `plugin-compat.json` 与 `dsh-runtime-latest.json` 清单。
 *
 * 用法：
 *   node scripts/build-dsh-layer.mjs [--version latest|0.2.2-rc.5] [--out dist/dsh-runtime] [--base-url https://...]
 *
 * 供本机发版与 GitHub Actions `.github/workflows/sync-dsh-runtime.yml` 共同调用。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectDrops } from './lib/prune-rules.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const requestedVersion = arg('--version', 'latest');
const outDir = path.resolve(arg('--out', path.join(repoRoot, 'dist/dsh-runtime')));
const baseUrl = arg(
  '--base-url',
  'https://github.com/equb1/dsh-palm/releases/download/dsh-runtime-latest',
).replace(/\/$/, '');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const resolvedVersion = execFileSync(
  npmCmd,
  ['view', `@deepseek-ai/dsh@${requestedVersion}`, 'version'],
  { encoding: 'utf8' },
)
  .trim()
  .split(/\r?\n/)
  .pop()
  .trim();

if (!resolvedVersion) {
  throw new Error(`无法解析 @deepseek-ai/dsh@${requestedVersion} 的版本号`);
}
console.log(`[dsh-layer] 目标版本：@deepseek-ai/dsh@${resolvedVersion}`);

const workDir = path.join(outDir, '_work');
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

writeFileSync(
  path.join(workDir, 'package.json'),
  JSON.stringify({ dependencies: { '@deepseek-ai/dsh': resolvedVersion } }, null, 2) + '\n',
);

console.log('[dsh-layer] 安装 linux-arm64 运行时依赖…');
execFileSync(
  npmCmd,
  [
    'install',
    '--os=linux',
    '--cpu=arm64',
    '--libc=glibc',
    '--omit=dev',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
  ],
  { cwd: workDir, stdio: 'inherit' },
);

// 校验必需运行时入口
const requiredRel = [
  'node_modules/@deepseek-ai/dsh/lib/bin.js',
  'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
  'node_modules/yaml/dist/index.js',
  'node_modules/yaml/dist/doc/Document.js',
];
for (const rel of requiredRel) {
  if (!existsSync(path.join(workDir, rel))) {
    throw new Error(`[dsh-layer] 缺少必需文件：${rel}`);
  }
}

// 复用统一裁剪规则（保留所有运行时引用目录与 linux-arm64 原生二进制）
const pruneReport = collectDrops(workDir);
console.log(
  `[dsh-layer] 裁剪 ${pruneReport.drops.length} 项（约 ${(pruneReport.bytes / 1024 / 1024).toFixed(1)} MB）`,
);
for (const drop of pruneReport.drops) {
  rmSync(path.join(workDir, drop.path), { recursive: true, force: true });
}
for (const rel of requiredRel) {
  if (!existsSync(path.join(workDir, rel))) {
    throw new Error(`[dsh-layer] 裁剪后缺少必需文件：${rel}`);
  }
}

// 生成配套插件兼容清单
const reportDir = path.join(outDir, '_report');
mkdirSync(reportDir, { recursive: true });
execFileSync(
  process.execPath,
  [
    '--import',
    'tsx',
    path.join(repoRoot, 'scripts/plugin-compat.ts'),
    path.join(workDir, 'node_modules'),
    reportDir,
  ],
  { cwd: repoRoot, stdio: 'inherit' },
);
const compatSrc = path.join(reportDir, 'plugin-compat.json');
const compatOut = path.join(outDir, 'plugin-compat.json');
writeFileSync(compatOut, readFileSync(compatSrc));

// 打 tar.gz（条目以 node_modules/... 与 package.json 为根，解压到 dsh-override/current/）
const tarName = `dsh-layer-${resolvedVersion}.tar.gz`;
const tarPath = path.join(outDir, tarName);
rmSync(tarPath, { force: true });
execFileSync('tar', ['-czf', tarPath, '-C', workDir, 'package.json', 'node_modules'], {
  stdio: 'inherit',
});

const sha256 = createHash('sha256').update(readFileSync(tarPath)).digest('hex');
const bytes = statSync(tarPath).size;
const manifest = {
  version: resolvedVersion,
  tarUrl: `${baseUrl}/${tarName}`,
  sha256,
  bytes,
  publishedAt: new Date().toISOString(),
  pluginCompatUrl: `${baseUrl}/plugin-compat.json`,
  notes: `自动同步官方 @deepseek-ai/dsh@${resolvedVersion}（已裁剪与校验 linux-arm64 运行时）`,
};
const manifestPath = path.join(outDir, 'dsh-runtime-latest.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

rmSync(workDir, { recursive: true, force: true });
rmSync(reportDir, { recursive: true, force: true });

console.log(
  `[dsh-layer] 完成：${tarName} (${(bytes / 1024 / 1024).toFixed(1)} MB) sha256=${sha256}`,
);
console.log(`[dsh-layer] 清单：${manifestPath}`);
