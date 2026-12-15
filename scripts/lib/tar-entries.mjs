/**
 * 读取 tar.gz 条目列表（verify-runtime / prune-payload 共用）。
 *
 * 为什么要单独一层：Windows 上 `tar` 是 bsdtar，写 stdout 时走文本模式，
 * 每行结尾变成 CRLF。原来各脚本直接 `output.split('\n')`，条目就成了
 * `usr/bin/sh\r`，和 `usr/bin/sh` 对不上——于是自检把所有资产都判成“缺文件”，
 * `prune-payload --write` 也会在删完 stage 后才报“打包后仍缺必需文件”。
 * 这里统一在解析时去掉行尾 `\r`，两个脚本不再各写一份 normalize。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function parseTarBufferEntries(tarBuf) {
  const entries = new Set();
  let off = 0;
  let pendingLongName = null;
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const type = String.fromCharCode(hdr[156]);
    const padded = Math.ceil(size / 512) * 512;
    if (type === 'L') {
      pendingLongName = tarBuf
        .subarray(off + 512, off + 512 + size)
        .toString('utf8')
        .replace(/\0.*$/, '');
      off += 512 + padded;
      continue;
    }
    const full = pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = null;
    const norm = normalizeTarEntry(full);
    if (norm) entries.add(norm);
    off += 512 + padded;
  }
  return entries;
}

/**
 * 把 tar 列表里的一行规范成相对路径：
 *  - 去掉行尾 CR（Windows bsdtar）；
 *  - 去掉开头的 `./`；
 *  - 去掉目录结尾的 `/`。
 *
 * @param {string} entry
 * @returns {string}
 */
export function normalizeTarEntry(entry) {
  return entry
    .replace(/[\r\n]+$/, '')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .replace(/^\.$/, '');
}

/**
 * 列出 tar.gz 或 tar.zst 里的所有条目（已 normalize、去重、去空行）。
 *
 * @param {string} archive
 * @param {{ maxBuffer?: number }} [options]
 * @returns {Set<string>}
 */
export function listTarEntries(archive, options = {}) {
  const raw = readFileSync(archive);
  if (raw.subarray(0, 4).equals(ZSTD_MAGIC)) {
    const tarBuf = zlib.zstdDecompressSync(raw);
    return parseTarBufferEntries(tarBuf);
  }
  const output = execFileSync('tar', ['-tzf', archive], {
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? 256 * 1024 * 1024,
  });
  return new Set(output.split(/\r?\n/).map(normalizeTarEntry).filter(Boolean));
}
