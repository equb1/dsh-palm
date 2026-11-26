/**
 * payload 裁剪规则（纯 Node，无第三方依赖，可在测试里直接调用）。
 *
 * 0.2.8 踩过的坑：
 *  - 目录名 `doc` 不能见名就删：`yaml/dist/doc` 是 YAML 包的**运行时模块**，
 *    删掉后完整引擎一启动就 MODULE_NOT_FOUND（完整模式启动失败的直接原因）。
 *  - `linux-arm64` 是手机自己的架构，不能当“非目标平台”删掉：
 *    `node-pty/prebuilds/linux-arm64/pty.node` 被删后终端/Python 交互会坏。
 *
 * 所以规则分三层：
 *  1. 明确的非运行时文件（.d.ts/.map/README/.exe/.dll/.pdb）；
 *  2. 目录名命中 test/docs/spec… 时，先做“包根 + 运行时引用”保护，再删；
 *  3. 原生二进制只删**非目标平台**（win32/darwin/linux-x64/musl），arm64 永远保留。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** 这些目录名通常只是测试/文档；但必须经过 protect 检查才能删 */
export const DROP_DIR_NAMES = new Set([
  'test',
  'tests',
  '__tests__',
  'spec',
  'docs',
  'doc',
  'examples',
  'example',
]);

/** 明确不是运行时需要的大文件 */
export const DROP_EXTENSIONS = new Set(['.d.ts', '.d.mts', '.d.cts', '.map', '.pdb', '.exe', '.dll']);

/** 运行时永远不直接引用的语音/图片/桌面 wasm 兜底层（体积大；手机端没有对应 UI） */
export const DROP_ALWAYS_DIRS = new Set([
  'sherpa-onnx-linux-arm64',
  'sharp-wasm32',
  'libreoffice-kit-wasm',
]);

export const KEEP_NAMES = new Set(['package.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt']);

const JS_EXTENSIONS = new Set(['.js', '.cjs', '.mjs']);

/** 目标架构（手机）需要保留的原生二进制所在目录段 */
function isTargetNativeSegment(segment) {
  return (
    segment === 'glibc' ||
    /^(linux-arm64|linux_arm64|android-arm64)([-_]|$)/.test(segment)
  );
}

/** 非目标平台（桌面 / x64 / musl）；对应目录下的 .node 才删 */
function isForeignNativeSegment(segment) {
  return (
    /^(win32|windows|darwin|macos|linux-x64)([-_]|$)/.test(segment) ||
    segment === 'musl' ||
    segment.startsWith('musl_') ||
    segment.endsWith('-musl')
  );
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walk(root, rel, out) {
  let entries;
  try {
    entries = readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.dirs.push(child);
      walk(root, child, out);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      out.files.push(child);
    }
  }
}

function sizeOf(root, rel) {
  try {
    const info = statSync(path.join(root, rel));
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      total += sizeOf(root, `${rel}/${entry.name}`);
    }
    return total;
  } catch {
    return 0;
  }
}

function isPackageRoot(root, rel) {
  if (existsSync(path.join(root, rel, 'package.json'))) return true;
  // node_modules/@scope 本身不是包；node_modules/@scope/pkg 才算
  const parts = rel.split('/');
  const last = parts[parts.length - 1] ?? '';
  if (last.startsWith('@')) return false;
  const parent = parts[parts.length - 2] ?? '';
  if (parent === 'node_modules') return true;
  // scoped package 的父目录是 @scope，祖父目录是 node_modules
  const grand = parts[parts.length - 3] ?? '';
  return parent.startsWith('@') && grand === 'node_modules';
}

function shouldDropFile(rel) {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (KEEP_NAMES.has(name)) return false;
  if (/\.d\.[cm]?ts$/i.test(name)) return true;
  const ext = path.posix.extname(name).toLowerCase();
  if (DROP_EXTENSIONS.has(ext)) return true;
  if (/^README(\.[a-z]{2})?\.md$/i.test(name)) return true;
  if (/^(CHANGELOG|HISTORY|CONTRIBUTING)(\.[a-z]{2})?\.md$/i.test(name)) return true;
  if (ext === '.node') return shouldDropNative(rel);
  return false;
}

function shouldDropNative(rel) {
  const segments = rel.split('/').slice(0, -1).map((segment) => segment.toLowerCase());
  if (segments.some(isTargetNativeSegment)) return false;
  if (segments.some(isForeignNativeSegment)) return true;
  // 认不出平台的原生模块一律保留：宁可多 5MB，也不要让完整引擎起不来
  return false;
}

/** 运行时入口文件里真正 require/import 的相对路径（忽略类型导入） */
function relativeImports(source) {
  const specs = new Set();
  const patterns = [
    /\brequire\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /\bfrom\s*['"](\.[^'"]+)['"]/g,
    /\bimport\s+['"](\.[^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) specs.add(match[1]);
  }
  return specs;
}

function candidateCovers(candidate, file) {
  return file === candidate || file.startsWith(`${candidate}/`);
}

/**
 * 保护被存活 JS 相对引用的候选目录。
 *
 * yaml/dist/index.js -> require('./doc/Document.js') 会保住 yaml/dist/doc；
 * 这是一条通用兜底，不针对 yaml 写死。
 *
 * 性能：从 import 解析出的路径逐级向上找候选目录（O(depth)），
 * 不做 candidates × imports 的笛卡尔积——stage 里有几千个候选。
 */
function protectReferenced(root, files, candidates) {
  const dirCandidates = new Map(
    candidates.filter((item) => item.kind === 'dir').map((item) => [item.path, item]),
  );
  if (dirCandidates.size === 0) return [];
  const protectedMap = new Map();
  const fileCandidates = new Set(candidates.filter((item) => item.kind === 'file').map((item) => item.path));
  const isDropped = (rel) => {
    if (fileCandidates.has(rel)) return true;
    let cursor = rel;
    while (cursor && cursor !== '.') {
      if (dirCandidates.has(cursor)) return true;
      const parent = path.posix.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    return false;
  };

  for (const file of files) {
    const ext = path.posix.extname(file).toLowerCase();
    if (!JS_EXTENSIONS.has(ext)) continue;
    if (isDropped(file)) continue;
    let source;
    try {
      source = readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    const dir = path.posix.dirname(file);
    for (const spec of relativeImports(source)) {
      let cursor = path.posix.normalize(path.posix.join(dir, spec)).replace(/\/$/, '');
      while (cursor && cursor !== '.' && cursor !== '/') {
        const hit = dirCandidates.get(cursor);
        if (hit) {
          if (!protectedMap.has(cursor)) {
            protectedMap.set(cursor, { path: cursor, reason: 'runtime-reference', by: file });
          }
          break;
        }
        const parent = path.posix.dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }
    }
  }
  return [...protectedMap.values()];
}

/**
 * 计算 stage 目录里应该删除什么。
 *
 * @param {string} stage 解压后的 payload 根目录
 * @returns {{
 *   stage: string,
 *   drops: Array<{path: string, kind: 'dir'|'file', bytes: number}>,
 *   protected: Array<{path: string, reason: string, by: string}>,
 *   files: number,
 *   dirs: number,
 *   bytes: number,
 * }}
 */
export function collectDrops(stage) {
  const out = { dirs: [], files: [] };
  walk(stage, '', out);

  /** @type {Array<{path: string, kind: 'dir'|'file'}>} */
  const candidates = [];
  for (const dir of out.dirs) {
    const name = dir.slice(dir.lastIndexOf('/') + 1);
    if (DROP_ALWAYS_DIRS.has(name)) {
      candidates.push({ path: dir, kind: 'dir' });
      continue;
    }
    if (!DROP_DIR_NAMES.has(name)) continue;
    // 包根本身叫 spec/test/docs 时不能整个删（例如 @standard-schema/spec）
    if (isPackageRoot(stage, dir)) continue;
    candidates.push({ path: dir, kind: 'dir' });
  }
  for (const file of out.files) {
    if (shouldDropFile(file)) candidates.push({ path: file, kind: 'file' });
  }

  // 只保留最外层的候选：父目录删掉后子项不需要单独列
  candidates.sort((a, b) => a.path.length - b.path.length);
  const top = [];
  for (const candidate of candidates) {
    if (top.some((item) => item.kind === 'dir' && candidateCovers(item.path, candidate.path))) continue;
    top.push(candidate);
  }

  const protectedItems = protectReferenced(stage, out.files, top);
  const protectedSet = new Set(protectedItems.map((item) => item.path));
  const drops = top
    .filter((item) => !protectedSet.has(item.path))
    .map((item) => ({ ...item, bytes: sizeOf(stage, item.path) }))
    .sort((a, b) => b.bytes - a.bytes);

  return {
    stage,
    drops,
    protected: protectedItems,
    files: out.files.length,
    dirs: out.dirs.length,
    bytes: drops.reduce((total, item) => total + item.bytes, 0),
  };
}

/**
 * 完整引擎启动必须存在的文件。
 *
 * 和 `RuntimeInstaller.kt` 的 `verifyRuntime()` 保持同步；Android 侧没法 import JS，
 * 只能各写一份。`verify-runtime.mjs` 会同时校验两边（至少校验 JS 这份）。
 */
export const REQUIRED_PAYLOAD_FILES = [
  'opt/node/bin/node',
  'opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
  'opt/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
  'opt/dsh/node_modules/yaml/dist/index.js',
  'opt/dsh/node_modules/yaml/dist/doc/Document.js',
];

/** payload 之外的 base rootfs 必须存在的文件 */
export const REQUIRED_ROOTFS_FILES = [
  // rootfs 里 bin 是 -> usr/bin 的软链，tar 条目只有 usr/bin/sh
  'usr/bin/sh',
  'usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1',
];

/** 完整安装（rootfs + payload 叠加）后必须存在的文件；Kotlin 侧 verifyRuntime 用同一份 */
export const REQUIRED_RUNTIME_FILES = [...REQUIRED_ROOTFS_FILES, ...REQUIRED_PAYLOAD_FILES];

/** 完整引擎可选但很常用的原生模块：缺了不会启动失败，但终端/图片会坏 */
export const OPTIONAL_RUNTIME_FILES = [
  'opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node',
  'opt/dsh/node_modules/@deepseek-ai/node-addon-system-linux-arm64/bin/glibc/system.node',
];

/**
 * 检查 stage 目录缺哪些必须文件。
 * @param {string} stage
 * @param {string[]} required
 * @returns {string[]}
 */
export function missingFiles(stage, required = REQUIRED_RUNTIME_FILES) {
  return required.filter((rel) => !existsSync(path.join(stage, rel)));
}

/**
 * 模拟裁剪后，检查 required 文件是否会被删。
 * @param {string} stage
 * @param {ReturnType<typeof collectDrops>} report
 * @param {string[]} required
 * @returns {string[]} 会被误删的 required 路径
 */
export function requiredWouldBeDropped(stage, report, required = REQUIRED_RUNTIME_FILES) {
  return required.filter((rel) => {
    if (!existsSync(path.join(stage, rel))) return false;
    return report.drops.some((item) => item.path === rel || rel.startsWith(`${item.path}/`));
  });
}

/** 给测试/脚本用：列出 payload 里某个路径是否安全（不参与删除） */
export function isSafeAfterPrune(report, rel) {
  return !report.drops.some((item) => item.path === rel || rel.startsWith(`${item.path}/`));
}

export { toPosix };
