import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { unzipSync, zipSync } from 'fflate';
import { Buffer } from 'buffer';
import { shareWorkspaceFileNative } from './host';
import type {
  VaultEntry,
  VaultRestoreResult,
  VaultStats,
  VaultTransferEntry,
  VaultUiMeta,
} from './vaultSync';

export type {
  VaultEntry,
  VaultRestoreResult,
  VaultStats,
  VaultTransferEntry,
  VaultUiMeta,
};

const SAF_KEY = 'dsh-palm.vault.saf_uri';
const LAST_BACKUP_KEY = 'dsh-palm.vault.last_backup_at';
const FULL_FILE_EXTS = ['.json', '.jsonl', '.zstd'];
const MAX_FULL_FILE_BYTES = 16 * 1024 * 1024;
const SAF_FULL_PREFIX = 'full__';
const SAF_META_FILE = 'vault_ui_meta.json';

/** 本次运行中已同步到 SAF 的指纹（key -> size:updatedAt），用于增量防抖写盘 */
const safSyncedFingerprint = new Map<string, string>();

function getLightSessionsDir(): Directory {
  return new Directory(Paths.document, '.dsh-light/sessions');
}

function getFullSessionsDir(): Directory {
  return new Directory(Paths.document, 'home/.dsh/sessions');
}

export async function getVaultSafUri(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(SAF_KEY);
  } catch {
    return null;
  }
}

export async function setVaultSafUri(uri: string | null): Promise<void> {
  try {
    safSyncedFingerprint.clear();
    if (uri) {
      await SecureStore.setItemAsync(SAF_KEY, uri);
    } else {
      await SecureStore.deleteItemAsync(SAF_KEY);
    }
  } catch {
    // ignore
  }
}

export async function getLastVaultBackupAt(): Promise<number | null> {
  try {
    const raw = await SecureStore.getItemAsync(LAST_BACKUP_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function setLastVaultBackupAt(at: number): Promise<void> {
  try {
    await SecureStore.setItemAsync(LAST_BACKUP_KEY, String(at));
  } catch {
    // ignore
  }
}

/** 唤起系统目录选择器绑定持久化目录 (SAF) */
export async function requestBindSafDirectory(): Promise<string | null> {
  try {
    const dir = await Directory.pickDirectoryAsync();
    if (dir && dir.uri) {
      await setVaultSafUri(dir.uri);
      return dir.uri;
    }
    return null;
  } catch {
    return null;
  }
}

function isSupportedFullFile(name: string): boolean {
  const lower = name.toLowerCase();
  return FULL_FILE_EXTS.some((ext) => lower.endsWith(ext));
}

async function walkFullSessions(
  dir: Directory,
  relPrefix: string,
  depth: number,
  out: VaultEntry[],
): Promise<void> {
  if (depth > 4 || !dir.exists) return;
  let entries: Array<Directory | File> = [];
  try {
    entries = dir.list();
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry instanceof Directory) {
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      await walkFullSessions(entry, nextRel, depth + 1, out);
      continue;
    }
    if (entry instanceof File && isSupportedFullFile(entry.name)) {
      try {
        const buf = await entry.arrayBuffer();
        if (buf.byteLength <= 0 || buf.byteLength > MAX_FULL_FILE_BYTES) continue;
        // 跳过 0 轮仅含会话头的空壳完整会话（实测约 400B），防止备份导出/恢复带入「(未命名会话)」
        if (entry.name.toLowerCase().endsWith('.zstd') && buf.byteLength < 600) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const isJson = entry.name.toLowerCase().endsWith('.json');
        out.push({
          key: `full/${rel}`,
          bytes: new Uint8Array(buf),
          encoding: isJson ? 'utf8' : 'base64',
          updatedAt: Date.now(),
          engine: 'full',
        });
      } catch {
        // ignore unreadable session file
      }
    }
  }
}

/** 收集本地所有轻引擎 + 完整引擎会话条目 */
export async function collectLocalVaultEntries(meta?: VaultUiMeta): Promise<VaultEntry[]> {
  const entries: VaultEntry[] = [];

  const lightDir = getLightSessionsDir();
  if (lightDir.exists) {
    try {
      for (const entry of lightDir.list()) {
        if (entry instanceof File && entry.name.endsWith('.json')) {
          try {
            const text = await entry.text();
            let updatedAt = Date.now();
            let title: string | undefined;
            let skipEmptyLight = false;
            try {
              const parsed = JSON.parse(text) as {
                updatedAt?: unknown;
                title?: unknown;
                turns?: unknown[];
              };
              if (Array.isArray(parsed.turns) && parsed.turns.length === 0) {
                skipEmptyLight = true;
              }
              if (typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)) {
                updatedAt = parsed.updatedAt;
              }
              if (typeof parsed.title === 'string' && parsed.title.trim()) {
                title = parsed.title.trim();
              }
            } catch {
              // ignore non-standard json
            }
            if (skipEmptyLight) continue;
            entries.push({
              key: `light/${entry.name}`,
              bytes: new Uint8Array(Buffer.from(text, 'utf8')),
              encoding: 'utf8',
              updatedAt,
              engine: 'light',
              ...(title ? { title } : {}),
            });
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const fullDir = getFullSessionsDir();
  if (fullDir.exists) {
    await walkFullSessions(fullDir, '', 0, entries);
  }

  if (meta) {
    const payload = JSON.stringify({ ...meta, exportedAt: Date.now() }, null, 2);
    entries.push({
      key: `meta/${SAF_META_FILE}`,
      bytes: new Uint8Array(Buffer.from(payload, 'utf8')),
      encoding: 'utf8',
      updatedAt: Date.now(),
      engine: 'meta',
    });
  }

  return entries;
}

/** 打包为可直接通过 RPC 发送的 utf8 / base64 Vault 条目 */
export async function collectLocalVaultPayloads(
  meta?: VaultUiMeta,
): Promise<VaultTransferEntry[]> {
  const raw = await collectLocalVaultEntries(meta);
  return raw.map((item) => ({
    key: item.key,
    encoding: item.encoding,
    content: Buffer.from(item.bytes).toString(item.encoding),
    updatedAt: item.updatedAt,
    engine: item.engine,
    ...(item.title ? { title: item.title } : {}),
  }));
}

/** 统计本地会话数量（轻引擎按文件，完整引擎按 sessionId 目录计数） */
export async function collectLocalSessions(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const entries = await collectLocalVaultEntries();
  for (const item of entries) {
    if (item.engine === 'light') {
      out[item.key] = Buffer.from(item.bytes).toString('utf8');
    } else if (item.engine === 'full') {
      // 仅用于计数的占位摘要（真正字节写入走 collectLocalVaultEntries）
      const sessionFolder = item.key.split('/').slice(0, 3).join('/');
      if (!out[sessionFolder]) {
        out[sessionFolder] = `full-binary:${item.bytes.byteLength}`;
      }
    }
  }
  return out;
}

function encodeSafFileName(entryKey: string): string {
  if (entryKey.startsWith('light/')) {
    return `light_${entryKey.slice('light/'.length)}`;
  }
  if (entryKey.startsWith('full/')) {
    const rel = entryKey.slice('full/'.length);
    return `${SAF_FULL_PREFIX}${rel.replace(/\//g, '__')}`;
  }
  if (entryKey === `meta/${SAF_META_FILE}`) {
    return SAF_META_FILE;
  }
  return entryKey.replace(/\//g, '__');
}

function ensureNestedFileTarget(baseDir: Directory, relPath: string): File {
  const parts = relPath.split('/').filter((seg) => seg && seg !== '.' && seg !== '..');
  if (parts.length <= 1) {
    if (!baseDir.exists) baseDir.create({ intermediates: true });
    return new File(baseDir, parts[0] ?? 'session.json');
  }
  let cursor = baseDir;
  if (!cursor.exists) cursor.create({ intermediates: true });
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = new Directory(cursor, parts[i]!);
    if (!cursor.exists) cursor.create({ intermediates: true });
  }
  return new File(cursor, parts[parts.length - 1]!);
}

/** 增量镜像备份到外部 SAF 目录（卸载防丢） */
export async function syncBackupToSaf(options?: {
  onlyDirty?: boolean;
  meta?: VaultUiMeta;
}): Promise<{ count: number; skipped?: boolean; error?: string }> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const targetDir = new Directory(safUri);
    if (!targetDir.exists) {
      targetDir.create({ intermediates: true });
    }

    const entries = await collectLocalVaultEntries(options?.meta);
    let synced = 0;

    for (const entry of entries) {
      const sig = `${entry.bytes.byteLength}:${entry.updatedAt}`;
      if (options?.onlyDirty && safSyncedFingerprint.get(entry.key) === sig) {
        continue;
      }
      const fileName = encodeSafFileName(entry.key);
      const file = new File(targetDir, fileName);
      await file.write(entry.bytes);
      safSyncedFingerprint.set(entry.key, sig);
      synced += 1;
    }

    if (synced > 0) {
      await setLastVaultBackupAt(Date.now());
    }
    return { count: synced, skipped: synced === 0 };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 从绑定的 SAF 外部目录还原所有会话 */
export async function restoreFromSaf(): Promise<VaultRestoreResult> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const sourceDir = new Directory(safUri);
    if (!sourceDir.exists) return { count: 0, error: '外部目录不可访问' };

    let restored = 0;
    let meta: VaultUiMeta | undefined;
    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });
    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });

    for (const entry of sourceDir.list()) {
      if (!(entry instanceof File)) continue;
      const name = entry.name;
      try {
        if (name === SAF_META_FILE) {
          const text = await entry.text();
          meta = JSON.parse(text) as VaultUiMeta;
        } else if (name.startsWith('light_') && name.endsWith('.json')) {
          const realName = name.slice('light_'.length);
          const target = new File(lightDir, realName);
          await target.write(new Uint8Array(await entry.arrayBuffer()));
          restored += 1;
        } else if (name.startsWith(SAF_FULL_PREFIX)) {
          const rel = name.slice(SAF_FULL_PREFIX.length).replace(/__/g, '/');
          const target = ensureNestedFileTarget(fullDir, rel);
          await target.write(new Uint8Array(await entry.arrayBuffer()));
          restored += 1;
        } else if (name.startsWith('full_') && name.endsWith('.json')) {
          // 兼容旧版平铺命名
          const realName = name.slice('full_'.length);
          const target = new File(fullDir, realName);
          await target.write(new Uint8Array(await entry.arrayBuffer()));
          restored += 1;
        }
      } catch {
        // 单个损坏条目不阻塞其它会话还原
      }
    }

    return { count: restored, ...(meta ? { meta } : {}) };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 导出一键 ZIP 备份包（同时包含轻引擎与完整引擎全目录） */
export async function exportZipBackup(
  meta?: VaultUiMeta,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const entries = await collectLocalVaultEntries(meta);
    const fileEntries: Record<string, Uint8Array> = {};

    for (const item of entries) {
      if (item.engine === 'meta') {
        fileEntries[SAF_META_FILE] = item.bytes;
      } else {
        fileEntries[`sessions/${item.key}`] = item.bytes;
      }
    }
    const sessionCount = entries.filter((item) => item.engine !== 'meta').length;
    fileEntries['metadata.json'] = new Uint8Array(
      Buffer.from(
        JSON.stringify(
          {
            version: 2,
            exportedAt: new Date().toISOString(),
            sessionCount,
          },
          null,
          2,
        ),
        'utf8',
      ),
    );

    const zipBuffer = zipSync(fileEntries);
    const dateStr = new Date().toISOString().slice(0, 10);
    const backupDir = new Directory(Paths.document, 'backups');
    if (!backupDir.exists) backupDir.create({ intermediates: true });

    const zipFile = new File(backupDir, `crabstack-backup-${dateStr}.zip`);
    await zipFile.write(new Uint8Array(zipBuffer));

    const contentUri = String(zipFile.contentUri ?? '');
    if (!contentUri.startsWith('content://')) {
      return { ok: false, path: zipFile.uri, error: '备份包没有可分享的 content:// 地址' };
    }
    const shared = await shareWorkspaceFileNative(
      contentUri,
      'application/zip',
      `会话备份包 ${dateStr}`,
    );
    if (!shared) {
      return { ok: false, path: zipFile.uri, error: '系统分享不可用，请检查安装包是否为最新原生基线' };
    }
    await setLastVaultBackupAt(Date.now());
    return { ok: true, path: zipFile.uri };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

/** 导入 ZIP 备份包解压还原（同时兼容 v1 平铺格式与 v2 目录结构） */
export async function importZipBackup(zipBytes: Uint8Array): Promise<VaultRestoreResult> {
  try {
    const unzipped = unzipSync(zipBytes);
    let count = 0;
    let meta: VaultUiMeta | undefined;

    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });
    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });

    for (const [path, bytes] of Object.entries(unzipped)) {
      if (path === SAF_META_FILE || path === `meta/${SAF_META_FILE}`) {
        try {
          meta = JSON.parse(Buffer.from(bytes).toString('utf8')) as VaultUiMeta;
        } catch {
          // ignore
        }
        continue;
      }
      if (path.startsWith('sessions/light/') && path.endsWith('.json')) {
        const rel = path.slice('sessions/light/'.length);
        const target = ensureNestedFileTarget(lightDir, rel);
        await target.write(new Uint8Array(bytes));
        count += 1;
      } else if (path.startsWith('sessions/full/')) {
        const rel = path.slice('sessions/full/'.length);
        if (rel && !rel.endsWith('/')) {
          const target = ensureNestedFileTarget(fullDir, rel);
          await target.write(new Uint8Array(bytes));
          count += 1;
        }
      } else if (path.startsWith('sessions/light_') && path.endsWith('.json')) {
        const name = path.replace('sessions/light_', '');
        const target = new File(lightDir, name);
        await target.write(new Uint8Array(bytes));
        count += 1;
      } else if (path.startsWith('sessions/full_') && path.endsWith('.json')) {
        const name = path.replace('sessions/full_', '');
        const target = new File(fullDir, name);
        await target.write(new Uint8Array(bytes));
        count += 1;
      }
    }

    return { count, ...(meta ? { meta } : {}) };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 唤起系统文件选择器导入 .zip 备份包 */
export async function pickAndImportZipBackup(): Promise<VaultRestoreResult> {
  try {
    const picked = await File.pickFileAsync({
      mimeTypes: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', '*/*'],
    });
    if (picked.canceled || !picked.result) {
      return { count: 0, canceled: true };
    }
    const buf = await picked.result.arrayBuffer();
    return await importZipBackup(new Uint8Array(buf));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 把从电脑端 Vault 拉回的条目写回手机本地目录 */
export async function applyRemoteVaultEntries(
  entries: Array<{
    key: string;
    encoding: 'utf8' | 'base64';
    content: string;
  }>,
): Promise<VaultRestoreResult> {
  let count = 0;
  let meta: VaultUiMeta | undefined;
  const lightDir = getLightSessionsDir();
  if (!lightDir.exists) lightDir.create({ intermediates: true });
  const fullDir = getFullSessionsDir();
  if (!fullDir.exists) fullDir.create({ intermediates: true });

  for (const item of entries) {
    const bytes =
      item.encoding === 'base64'
        ? new Uint8Array(Buffer.from(item.content, 'base64'))
        : new Uint8Array(Buffer.from(item.content, 'utf8'));
    if (item.key === `meta/${SAF_META_FILE}`) {
      try {
        meta = JSON.parse(item.content) as VaultUiMeta;
      } catch {
        // ignore
      }
      continue;
    }
    if (item.key.startsWith('light/')) {
      const rel = item.key.slice('light/'.length);
      const target = ensureNestedFileTarget(lightDir, rel);
      await target.write(bytes);
      count += 1;
    } else if (item.key.startsWith('full/')) {
      const rel = item.key.slice('full/'.length);
      const target = ensureNestedFileTarget(fullDir, rel);
      await target.write(bytes);
      count += 1;
    }
  }

  return { count, ...(meta ? { meta } : {}) };
}
