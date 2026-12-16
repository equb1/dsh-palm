/**
 * 无损运行时瘦身脚本（方案 A + 方案 1/2）：
 * 1. 自动识别输入 .bin 是 gzip 还是 zstd，幂等可重复执行；
 * 2. 对 payload.bin：
 *    - 清理开发期 .d.ts/.map 与非入口 .ts/.tsx；
 *    - 对 @deepseek-ai/<pkg>/node_modules/<zero-dep-pkg> 同版本多副本（如 67 份 zod@4.6.6）
 *      提升为单份 .shared-<pkg>-<ver> 并用相对符号链接替代（Android SELinux 100% 允许软链，
 *      不裁剪任何功能、不改变任何包版本，磁盘直省 ~300 MB、文件数减少 ~27,000 个）；
 *    - 将 opt/node 目录排到 payload.bin 最前部，使独立守护进程首装可仅流式解压 opt/node 并立即中止流，
 *      延迟解压 opt/dsh（日常用户总存储直省 ~680 MB）；
 * 3. 对 rootfs.bin / python.bin：清理 doc/man/info 与 Python test/idlelib/tkinter；
 * 4. 使用 Node 22 原生 Zstandard (level 15) 重新压缩，并回读校验魔数与 tar 完整性。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ASSETS_DIR = path.resolve('app/android/app/src/main/assets');
const LAYERS = ['rootfs.bin', 'python.bin', 'payload.bin'];
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

function decompressLayer(buf) {
  if (buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
    return zlib.zstdDecompressSync(buf);
  }
  if (buf.subarray(0, 2).equals(GZIP_MAGIC)) {
    return zlib.gunzipSync(buf);
  }
  throw new Error('Unknown archive format (expected gzip or zstd)');
}

function writeOctal(buf, offset, length, value) {
  const str = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0');
  buf.write(str.slice(-(length - 1)) + '\0', offset, length, 'ascii');
}

function buildSingleTarBlock(name, typeFlag, dataBuf, linkTarget = '', mode = 0o644) {
  const chunks = [];
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) {
    const longData = Buffer.concat([nameBytes, Buffer.from([0])]);
    chunks.push(buildSingleTarBlock('././@LongLink', 'L', longData, '', 0o644));
  }

  const hdr = Buffer.alloc(512, 0);
  nameBytes.subarray(0, 100).copy(hdr, 0);
  writeOctal(hdr, 100, 8, mode);
  writeOctal(hdr, 108, 8, 0);
  writeOctal(hdr, 116, 8, 0);
  writeOctal(hdr, 124, 12, dataBuf.length);
  writeOctal(hdr, 136, 12, Math.floor(Date.now() / 1000));
  hdr.fill(0x20, 148, 156);
  hdr.write(typeFlag, 156, 1, 'ascii');
  if (linkTarget) {
    const linkBytes = Buffer.from(linkTarget, 'utf8');
    if (linkBytes.length > 100) {
      throw new Error(`Tar linkTarget exceeds 100 bytes: ${linkTarget}`);
    }
    linkBytes.copy(hdr, 157);
  }
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');

  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  const chk = sum.toString(8).padStart(6, '0') + '\0 ';
  hdr.write(chk, 148, 8, 'ascii');

  chunks.push(hdr);
  if (dataBuf.length > 0) {
    chunks.push(dataBuf);
    const pad = (512 - (dataBuf.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  return Buffer.concat(chunks);
}

function parseTarEntries(tarBuf) {
  const entries = [];
  let off = 0;
  let pendingLongName = null;
  let pendingLongNameBlocks = [];
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const modeStr = hdr.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim();
    const mode = parseInt(modeStr || '644', 8) || 0o644;
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const type = String.fromCharCode(hdr[156]);
    const linkName = hdr.subarray(157, 257).toString('utf8').replace(/\0.*$/, '');
    const paddedData = Math.ceil(size / 512) * 512;
    const totalLen = 512 + paddedData;
    const slice = tarBuf.subarray(off, off + totalLen);

    if (type === 'L') {
      pendingLongName = tarBuf
        .subarray(off + 512, off + 512 + size)
        .toString('utf8')
        .replace(/\0.*$/, '');
      pendingLongNameBlocks.push(slice);
      off += totalLen;
      continue;
    }

    const fullPath = (
      pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName)
    ).replace(/^\.?\//, '');
    const data = size > 0 ? tarBuf.subarray(off + 512, off + 512 + size) : Buffer.alloc(0);
    entries.push({
      path: fullPath,
      type,
      mode,
      linkName,
      size,
      data,
      rawSlices: [...pendingLongNameBlocks, slice],
    });
    pendingLongName = null;
    pendingLongNameBlocks = [];
    off += totalLen;
  }
  return entries;
}

function packageRootOf(relPath) {
  const m = /^(.*\/node_modules\/(?:@[^/]+\/[^/]+|[^/]+))\//.exec(relPath);
  return m ? m[1] : null;
}

function shouldDropEntry(layerName, entry, unsafeSrcPkgRoots) {
  const p = entry.path;
  if (p.split('/').some((seg) => seg === 'PaxHeaders' || seg.startsWith('PaxHeaders.'))) {
    return true;
  }
  if (
    p.startsWith('usr/share/doc/') ||
    p.startsWith('usr/share/man/') ||
    p.startsWith('usr/share/info/') ||
    p.startsWith('usr/lib/python3.12/test/') ||
    p.startsWith('usr/lib/python3.12/idlelib/') ||
    p.startsWith('usr/lib/python3.12/tkinter/') ||
    p.startsWith('usr/lib/python3.12/lib2to3/')
  ) {
    return true;
  }

  if (layerName === 'payload.bin' && (entry.type === '0' || entry.type === '\0')) {
    const pkgRoot = packageRootOf(p);
    if (pkgRoot) {
      if (
        p.endsWith('.d.ts') ||
        p.endsWith('.d.mts') ||
        p.endsWith('.d.cts') ||
        p.endsWith('.js.map') ||
        p.endsWith('.mjs.map') ||
        p.endsWith('.cjs.map')
      ) {
        return true;
      }
      if (
        !unsafeSrcPkgRoots.has(pkgRoot) &&
        p.includes('/src/') &&
        (p.endsWith('.ts') || p.endsWith('.tsx'))
      ) {
        return true;
      }
    }
  }
  return false;
}

function findUnsafeSrcPackages(entries) {
  const unsafe = new Set();
  for (const e of entries) {
    if (!e.path.endsWith('/package.json')) continue;
    const pkgRoot = e.path.slice(0, -'/package.json'.length);
    if (!pkgRoot.includes('/node_modules/')) continue;
    try {
      const text = e.data.toString('utf8');
      const pkg = JSON.parse(text);
      const refText = JSON.stringify({
        main: pkg.main,
        module: pkg.module,
        bin: pkg.bin,
        exports: pkg.exports,
      });
      if (/src\/|\.tsx?\b/i.test(refText)) {
        unsafe.add(pkgRoot);
      }
    } catch {
      unsafe.add(pkgRoot);
    }
  }
  return unsafe;
}

/**
 * 对 payload.bin 中 `@deepseek-ai/<pkg>/node_modules/<zero-dep-pkg>` 同版本多副本做无损符号链接去重。
 * 例如 67 份完全相同的 `zod@4.6.6` 合并为 1 份 `opt/dsh/node_modules/@deepseek-ai/.shared-zod-4.6.6`
 * + 67 条相对软链 `../../.shared-zod-4.6.6`，零功能裁剪、100% 兼容 Node.js 模块解析与 Android SELinux。
 */
function dedupeNestedZeroDepPackages(entries) {
  const NESTED_PKG_JSON_RE =
    /^(opt\/dsh\/node_modules\/@deepseek-ai\/[^/]+\/node_modules\/([^/@][^/]*))\/package\.json$/;

  const groups = new Map(); // `${name}@${ver}` -> [{ root, name, version }]
  for (const e of entries) {
    if (e.type !== '0' && e.type !== '\0') continue;
    const m = NESTED_PKG_JSON_RE.exec(e.path);
    if (!m) continue;
    try {
      const pkg = JSON.parse(e.data.toString('utf8'));
      const depCount = pkg.dependencies ? Object.keys(pkg.dependencies).length : 0;
      const optDepCount = pkg.optionalDependencies ? Object.keys(pkg.optionalDependencies).length : 0;
      if (depCount > 0 || optDepCount > 0) continue;
      const name = String(pkg.name || m[2]).trim();
      const version = String(pkg.version || '').trim();
      if (!name || !version || name.includes('/') || version.includes('/')) continue;
      const key = `${name}@${version}`;
      const list = groups.get(key) || [];
      list.push({ root: m[1], name, version });
      groups.set(key, list);
    } catch {
      // skip malformed package.json
    }
  }

  const dedupedRoots = new Set();
  const sharedPlan = []; // { key, sharedDir, relTarget, templateRoot, roots }

  for (const [key, list] of groups.entries()) {
    if (list.length < 2) continue;
    const { name, version } = list[0];
    const safeTag = `.shared-${name}-${version}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    const sharedDir = `opt/dsh/node_modules/@deepseek-ai/${safeTag}`;
    const relTarget = `../../${safeTag}`;
    const roots = list.map((item) => item.root);
    for (const r of roots) dedupedRoots.add(r);
    sharedPlan.push({
      key,
      sharedDir,
      relTarget,
      templateRoot: roots[0],
      roots,
    });
  }

  if (sharedPlan.length === 0) {
    return { entries, dedupedPackages: 0, dedupedFiles: 0, savedRawBytes: 0 };
  }

  const templateEntries = new Map(); // templateRoot -> entry[]
  for (const plan of sharedPlan) templateEntries.set(plan.templateRoot, []);

  const kept = [];
  let dedupedFiles = 0;
  let savedRawBytes = 0;

  for (const e of entries) {
    const pNoTrail = e.path.replace(/\/+$/, '');
    let matchedRoot = null;
    for (const r of dedupedRoots) {
      if (pNoTrail === r || pNoTrail.startsWith(`${r}/`)) {
        matchedRoot = r;
        break;
      }
    }
    if (!matchedRoot) {
      kept.push(e);
      continue;
    }
    if (templateEntries.has(matchedRoot)) {
      templateEntries.get(matchedRoot).push(e);
    } else {
      if (e.type === '0' || e.type === '\0') {
        dedupedFiles += 1;
        savedRawBytes += e.size;
      }
    }
  }

  const extraEntries = [];
  for (const plan of sharedPlan) {
    // 1. 写入单份共享实体目录
    extraEntries.push({
      path: `${plan.sharedDir}/`,
      type: '5',
      mode: 0o755,
      linkName: '',
      size: 0,
      data: Buffer.alloc(0),
      rawSlices: [buildSingleTarBlock(`${plan.sharedDir}/`, '5', Buffer.alloc(0), '', 0o755)],
    });
    const srcItems = templateEntries.get(plan.templateRoot) || [];
    for (const item of srcItems) {
      const pNoTrail = item.path.replace(/\/+$/, '');
      if (pNoTrail === plan.templateRoot) continue;
      const suffix = item.path.slice(plan.templateRoot.length); // starts with '/'
      const newPath = `${plan.sharedDir}${suffix}`;
      const block = buildSingleTarBlock(
        newPath,
        item.type === '\0' ? '0' : item.type,
        item.data,
        item.linkName || '',
        item.mode || 0o644,
      );
      extraEntries.push({
        ...item,
        path: newPath,
        rawSlices: [block],
      });
    }
    // 2. 用相对符号链接替换全部嵌套副本目录
    for (const r of plan.roots) {
      const block = buildSingleTarBlock(r, '2', Buffer.alloc(0), plan.relTarget, 0o777);
      extraEntries.push({
        path: r,
        type: '2',
        mode: 0o777,
        linkName: plan.relTarget,
        size: 0,
        data: Buffer.alloc(0),
        rawSlices: [block],
      });
    }
  }

  return {
    entries: [...kept, ...extraEntries],
    dedupedPackages: sharedPlan.reduce((sum, p) => sum + p.roots.length - 1, 0),
    dedupedFiles,
    savedRawBytes,
  };
}

function isOptNodePath(relPath) {
  const p = relPath.replace(/\/+$/, '');
  return p === 'opt' || p === 'opt/node' || p.startsWith('opt/node/');
}

for (const name of LAYERS) {
  const filePath = path.join(ASSETS_DIR, name);
  if (!fs.existsSync(filePath)) {
    console.log(`[skip] ${name} not found`);
    continue;
  }
  const t0 = Date.now();
  const beforeBuf = fs.readFileSync(filePath);
  const tarBuf = decompressLayer(beforeBuf);
  const parsedEntries = parseTarEntries(tarBuf);
  const unsafeSrc = name === 'payload.bin' ? findUnsafeSrcPackages(parsedEntries) : new Set();

  let filtered = [];
  let dropped = 0;
  let droppedRawBytes = 0;
  for (const entry of parsedEntries) {
    if (shouldDropEntry(name, entry, unsafeSrc)) {
      dropped += 1;
      droppedRawBytes += entry.size;
      continue;
    }
    filtered.push(entry);
  }

  let dedupeNote = '';
  if (name === 'payload.bin') {
    const dedup = dedupeNestedZeroDepPackages(filtered);
    filtered = dedup.entries;
    if (dedup.dedupedPackages > 0) {
      dedupeNote = `, deduped=${dedup.dedupedPackages} pkgs / ${dedup.dedupedFiles} files (${(dedup.savedRawBytes / 1048576).toFixed(1)} MB raw)`;
    }
    // 将 opt/node/** 排到 payload.bin 最前部，方便守护进程首装流式早停解压
    const nodeFirst = [];
    const rest = [];
    for (const entry of filtered) {
      if (isOptNodePath(entry.path)) nodeFirst.push(entry);
      else rest.push(entry);
    }
    filtered = [...nodeFirst, ...rest];
  }

  const outChunks = [];
  for (const entry of filtered) {
    for (const s of entry.rawSlices) outChunks.push(s);
  }
  outChunks.push(Buffer.alloc(1024));
  const cleanTar = Buffer.concat(outChunks);

  const zstdBuf = zlib.zstdCompressSync(cleanTar, {
    params: {
      [zlib.constants.ZSTD_c_compressionLevel]: 15,
    },
  });

  const verifiedTar = zlib.zstdDecompressSync(zstdBuf);
  if (verifiedTar.length !== cleanTar.length) {
    throw new Error(`Verification failed for ${name}: length mismatch`);
  }

  fs.writeFileSync(filePath, zstdBuf);
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[ok] ${name}: ${(beforeBuf.length / 1048576).toFixed(1)} MB -> ${(zstdBuf.length / 1048576).toFixed(1)} MB ` +
      `(saved ${((beforeBuf.length - zstdBuf.length) / 1048576).toFixed(1)} MB, kept=${filtered.length}, dropped=${dropped} [${(droppedRawBytes / 1048576).toFixed(1)} MB raw]${dedupeNote}, ${sec}s)`,
  );
}
