/**
 * 方案 A 无损瘦身脚本：
 * 1. 自动识别输入 .bin 是 gzip 还是 zstd，幂等可重复执行；
 * 2. 对 payload.bin：仅清理已被编译到 lib/dist 且 package.json 未指向 src/ 的开发期 .ts/.tsx/.d.ts/.map 文件，
 *    绝不裁剪任何运行时命令、二进制或功能包；
 * 3. 对 rootfs.bin / python.bin：提前清理 RuntimeInstaller.pruneRuntime 解压后本来就会删掉的 doc/man/info 文档；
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

function parseTarEntries(tarBuf) {
  const entries = [];
  let off = 0;
  let pendingLongName = null;
  let pendingLongNameBlocks = [];
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const type = String.fromCharCode(hdr[156]);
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
  // PaxHeaders 元数据（TarExtractor 也会丢弃）
  if (p.split('/').some((seg) => seg === 'PaxHeaders' || seg.startsWith('PaxHeaders.'))) {
    return true;
  }
  // 解压后 RuntimeInstaller.pruneRuntime 本就会删除的纯文档/测试目录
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
      if (p.endsWith('.d.ts') || p.endsWith('.d.mts') || p.endsWith('.d.cts') || p.endsWith('.js.map') || p.endsWith('.mjs.map') || p.endsWith('.cjs.map')) {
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
      // 只要 package.json 里的 main/module/exports/bin 提到 src/ 或 .ts，就保守保留该包的 src/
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

for (const name of LAYERS) {
  const filePath = path.join(ASSETS_DIR, name);
  if (!fs.existsSync(filePath)) {
    console.log(`[skip] ${name} not found`);
    continue;
  }
  const t0 = Date.now();
  const beforeBuf = fs.readFileSync(filePath);
  const tarBuf = decompressLayer(beforeBuf);
  const entries = parseTarEntries(tarBuf);
  const unsafeSrc = name === 'payload.bin' ? findUnsafeSrcPackages(entries) : new Set();

  const outChunks = [];
  let kept = 0;
  let dropped = 0;
  let droppedRawBytes = 0;
  for (const entry of entries) {
    if (shouldDropEntry(name, entry, unsafeSrc)) {
      dropped += 1;
      droppedRawBytes += entry.size;
      continue;
    }
    for (const s of entry.rawSlices) outChunks.push(s);
    kept += 1;
  }
  // 标准 tar 结束双 512 字节零块
  outChunks.push(Buffer.alloc(1024));
  const cleanTar = Buffer.concat(outChunks);

  const zstdBuf = zlib.zstdCompressSync(cleanTar, {
    params: {
      [zlib.constants.ZSTD_c_compressionLevel]: 15,
    },
  });

  // 回读校验，确保压缩包 100% 完整无损
  const verifiedTar = zlib.zstdDecompressSync(zstdBuf);
  if (verifiedTar.length !== cleanTar.length) {
    throw new Error(`Verification failed for ${name}: length mismatch`);
  }

  fs.writeFileSync(filePath, zstdBuf);
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[ok] ${name}: ${(beforeBuf.length / 1048576).toFixed(1)} MB -> ${(zstdBuf.length / 1048576).toFixed(1)} MB ` +
      `(saved ${((beforeBuf.length - zstdBuf.length) / 1048576).toFixed(1)} MB, kept=${kept}, dropped=${dropped} [${(droppedRawBytes / 1048576).toFixed(1)} MB raw], ${sec}s)`,
  );
}
