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
 * 列出 tar.gz 里的所有条目（已 normalize、去重、去空行）。
 *
 * @param {string} archive
 * @param {{ maxBuffer?: number }} [options]
 * @returns {Set<string>}
 */
export function listTarEntries(archive, options = {}) {
  const output = execFileSync('tar', ['-tzf', archive], {
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? 256 * 1024 * 1024,
  });
  return new Set(output.split(/\r?\n/).map(normalizeTarEntry).filter(Boolean));
}
