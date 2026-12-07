import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { unzipSync, zipSync } from 'fflate';
import { Buffer } from 'buffer';
import { shareWorkspaceFileNative } from './host';
import {
  decodeSafWorkspaceFileName,
  encodeSafWorkspaceFileName,
  extractWorkspacePathsFromLightSessionJsons,
  extractZipWorkspaceRelPath,
  isSafeWorkspaceRelPath,
  isUtf8WorkspacePath,
  SAF_WORKSPACE_PREFIX,
  selectWorkspaceEntriesWithBudget,
  shouldSkipWorkspaceSegment,
  VAULT_MAX_SINGLE_WORKSPACE_BYTES,
  VAULT_MAX_TOTAL_WORKSPACE_BYTES,
  VAULT_REMOTE_MAX_SINGLE_WORKSPACE_BYTES,
  VAULT_WORKSPACE_SCAN_MAX_DEPTH,
  VAULT_WORKSPACE_SCAN_MAX_ENTRIES,
  type WorkspaceCandidateFile,
} from './vaultWorkspaceCore';
import type {
  VaultBackupSummary,
  VaultCollectOptions,
  VaultEntry,
  VaultEntryEngine,
  VaultRestoreResult,
  VaultStats,
  VaultTransferEntry,
  VaultUiMeta,
  VaultWorkspaceSummary,
} from './vaultSync';

export type {
  VaultBackupSummary,
  VaultCollectOptions,
  VaultEntry,
  VaultEntryEngine,
  VaultRestoreResult,
  VaultStats,
  VaultTransferEntry,
  VaultUiMeta,
  VaultWorkspaceSummary,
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

function getWorkspaceDir(): Directory {
  return new Directory(Paths.document, 'workspace');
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

interface WorkspaceCollectionResult {
  entries: VaultEntry[];
  skipped: Array<{ relPath: string; size: number; reason: 'too-large' | 'budget-exceeded' }>;
}

async function scanWorkspaceCandidates(
  referencedPaths: Set<string>,
): Promise<WorkspaceCandidateFile[]> {
  const root = getWorkspaceDir();
  if (!root.exists) return [];
  const candidates: WorkspaceCandidateFile[] = [];
  const seen = new Set<string>();

  // 1. 优先精确探测会话显式引用的路径
  for (const relPath of referencedPaths) {
    const safe = isSafeWorkspaceRelPath(relPath);
    if (!safe || seen.has(safe)) continue;
    try {
      const target = new File(root, ...safe.split('/'));
      if (!target.exists) continue;
      const size = typeof target.size === 'number' ? target.size : 0;
      if (size <= 0) continue;
      const mtime =
        typeof (target as unknown as { modificationTime?: number }).modificationTime === 'number'
          ? (target as unknown as { modificationTime: number }).modificationTime
          : Date.now();
      seen.add(safe);
      candidates.push({ relPath: safe, size, mtime, referenced: true });
    } catch {
      // 跳过单个不可读文件
    }
  }

  // 2. 有界广度扫描工作区常规产物文件（兜底完整引擎 .zstd 会话与未在正文显式链接的生成文件）
  let scanned = 0;
  const queue: Array<{ dir: Directory; prefix: string[]; depth: number }> = [
    { dir: root, prefix: [], depth: 0 },
  ];

  while (queue.length > 0 && scanned < VAULT_WORKSPACE_SCAN_MAX_ENTRIES) {
    const current = queue.shift()!;
    let list: Array<Directory | File> = [];
    try {
      list = current.dir.list();
    } catch {
      continue;
    }
    for (const item of list) {
      scanned += 1;
      if (scanned > VAULT_WORKSPACE_SCAN_MAX_ENTRIES) break;
      const name = item.name;
      if (!name || shouldSkipWorkspaceSegment(name)) continue;
      if (item instanceof Directory) {
        if (current.depth < VAULT_WORKSPACE_SCAN_MAX_DEPTH) {
          queue.push({ dir: item, prefix: [...current.prefix, name], depth: current.depth + 1 });
        }
        continue;
      }
      if (item instanceof File) {
        const rel = [...current.prefix, name].join('/');
        const safe = isSafeWorkspaceRelPath(rel);
        if (!safe || seen.has(safe)) continue;
        const size = typeof item.size === 'number' ? item.size : 0;
        if (size <= 0) continue;
        const mtime =
          typeof (item as unknown as { modificationTime?: number }).modificationTime === 'number'
            ? (item as unknown as { modificationTime: number }).modificationTime
            : Date.now();
        seen.add(safe);
        candidates.push({
          relPath: safe,
          size,
          mtime,
          referenced: referencedPaths.has(safe),
        });
      }
    }
  }

  return candidates;
}

async function collectWorkspaceVaultEntries(
  referencedPaths: Set<string>,
  options: VaultCollectOptions = {},
): Promise<WorkspaceCollectionResult> {
  const root = getWorkspaceDir();
  if (!root.exists) return { entries: [], skipped: [] };
  const candidates = await scanWorkspaceCandidates(referencedPaths);
  const { selected, skipped } = selectWorkspaceEntriesWithBudget(candidates, {
    maxSingleBytes: options.maxSingleWorkspaceBytes ?? VAULT_MAX_SINGLE_WORKSPACE_BYTES,
    maxTotalBytes: options.maxTotalWorkspaceBytes ?? VAULT_MAX_TOTAL_WORKSPACE_BYTES,
  });

  const entries: VaultEntry[] = [];
  for (const item of selected) {
    try {
      const target = new File(root, ...item.relPath.split('/'));
      if (!target.exists) continue;
      const buf = await target.arrayBuffer();
      if (buf.byteLength <= 0) continue;
      entries.push({
        key: `workspace/${item.relPath}`,
        bytes: new Uint8Array(buf),
        encoding: isUtf8WorkspacePath(item.relPath) ? 'utf8' : 'base64',
        updatedAt: item.mtime,
        engine: 'workspace',
      });
    } catch {
      // 跳过单个不可读工作区文件
    }
  }
  return { entries, skipped };
}

/** 统计当前可随备份打包的工作区生成文件数量与总大小（供 VaultScreen 展示） */
export async function summarizeLocalWorkspaceFiles(): Promise<VaultWorkspaceSummary> {
  try {
    const candidates = await scanWorkspaceCandidates(new Set());
    const { selected, totalBytes } = selectWorkspaceEntriesWithBudget(candidates);
    return { fileCount: selected.length, totalBytes };
  } catch {
    return { fileCount: 0, totalBytes: 0 };
  }
}

async function collectLocalVaultEntriesDetailed(
  meta?: VaultUiMeta,
  options: VaultCollectOptions = {},
): Promise<{
  entries: VaultEntry[];
  skippedWorkspace: Array<{ relPath: string; size: number; reason: 'too-large' | 'budget-exceeded' }>;
}> {
  const entries: VaultEntry[] = [];
  const lightJsonTexts: string[] = [];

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
            lightJsonTexts.push(text);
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

  let skippedWorkspace: Array<{ relPath: string; size: number; reason: 'too-large' | 'budget-exceeded' }> =
    [];
  if (options.includeWorkspaceFiles !== false) {
    const referenced = extractWorkspacePathsFromLightSessionJsons(lightJsonTexts);
    const ws = await collectWorkspaceVaultEntries(referenced, options);
    entries.push(...ws.entries);
    skippedWorkspace = ws.skipped;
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

  return { entries, skippedWorkspace };
}

/** 收集本地所有轻引擎 + 完整引擎会话条目（及默认关联的工作区生成文件） */
export async function collectLocalVaultEntries(
  meta?: VaultUiMeta,
  options: VaultCollectOptions = {},
): Promise<VaultEntry[]> {
  const { entries } = await collectLocalVaultEntriesDetailed(meta, options);
  return entries;
}

/** 打包为可直接通过 RPC 发送的 utf8 / base64 Vault 条目 */
export async function collectLocalVaultPayloads(
  meta?: VaultUiMeta,
  options: VaultCollectOptions = {},
): Promise<VaultTransferEntry[]> {
  const raw = await collectLocalVaultEntries(meta, {
    includeWorkspaceFiles: true,
    maxSingleWorkspaceBytes: VAULT_REMOTE_MAX_SINGLE_WORKSPACE_BYTES,
    ...options,
  });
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
  const entries = await collectLocalVaultEntries(undefined, { includeWorkspaceFiles: false });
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

function encodeSafFileName(entryKey: string): string | null {
  if (entryKey.startsWith('light/')) {
    return `light_${entryKey.slice('light/'.length)}`;
  }
  if (entryKey.startsWith('full/')) {
    const rel = entryKey.slice('full/'.length);
    return `${SAF_FULL_PREFIX}${rel.replace(/\//g, '__')}`;
  }
  if (entryKey.startsWith('workspace/')) {
    return encodeSafWorkspaceFileName(entryKey.slice('workspace/'.length));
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

/** 增量镜像备份到外部 SAF 目录（卸载防丢，同时镜像会话与关联生成文件） */
export async function syncBackupToSaf(options?: {
  onlyDirty?: boolean;
  meta?: VaultUiMeta;
  includeWorkspaceFiles?: boolean;
}): Promise<{ count: number; workspaceCount?: number; skipped?: boolean; error?: string }> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const targetDir = new Directory(safUri);
    if (!targetDir.exists) {
      targetDir.create({ intermediates: true });
    }

    const entries = await collectLocalVaultEntries(options?.meta, {
      includeWorkspaceFiles: options?.includeWorkspaceFiles !== false,
    });
    let synced = 0;
    let workspaceSynced = 0;

    for (const entry of entries) {
      const sig = `${entry.bytes.byteLength}:${entry.updatedAt}`;
      if (options?.onlyDirty && safSyncedFingerprint.get(entry.key) === sig) {
        continue;
      }
      const fileName = encodeSafFileName(entry.key);
      if (!fileName) continue;
      const file = new File(targetDir, fileName);
      await file.write(entry.bytes);
      safSyncedFingerprint.set(entry.key, sig);
      synced += 1;
      if (entry.engine === 'workspace') workspaceSynced += 1;
    }

    if (synced > 0) {
      await setLastVaultBackupAt(Date.now());
    }
    return { count: synced, workspaceCount: workspaceSynced, skipped: synced === 0 };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 从绑定的 SAF 外部目录还原所有会话与工作区生成文件 */
export async function restoreFromSaf(): Promise<VaultRestoreResult> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const sourceDir = new Directory(safUri);
    if (!sourceDir.exists) return { count: 0, error: '外部目录不可访问' };

    let restored = 0;
    let workspaceRestored = 0;
    let meta: VaultUiMeta | undefined;
    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });
    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });
    const workspaceDir = getWorkspaceDir();
    if (!workspaceDir.exists) workspaceDir.create({ intermediates: true });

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
        } else if (name.startsWith(SAF_WORKSPACE_PREFIX)) {
          const rel = decodeSafWorkspaceFileName(name);
          if (rel) {
            const target = ensureNestedFileTarget(workspaceDir, rel);
            await target.write(new Uint8Array(await entry.arrayBuffer()));
            workspaceRestored += 1;
          }
        }
      } catch {
        // 单个损坏条目不阻塞其它会话还原
      }
    }

    return {
      count: restored,
      workspaceCount: workspaceRestored,
      ...(meta ? { meta } : {}),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 导出一键 ZIP 备份包（v3：同时包含轻/完整引擎会话与工作区生成文件） */
export async function exportZipBackup(
  meta?: VaultUiMeta,
  options: VaultCollectOptions = {},
): Promise<VaultBackupSummary> {
  try {
    const { entries, skippedWorkspace } = await collectLocalVaultEntriesDetailed(meta, {
      includeWorkspaceFiles: true,
      ...options,
    });
    const fileEntries: Record<string, Uint8Array> = {};

    for (const item of entries) {
      if (item.engine === 'meta') {
        fileEntries[SAF_META_FILE] = item.bytes;
      } else if (item.engine === 'workspace') {
        fileEntries[item.key] = item.bytes;
      } else {
        fileEntries[`sessions/${item.key}`] = item.bytes;
      }
    }
    const sessionCount = entries.filter(
      (item) => item.engine === 'light' || item.engine === 'full',
    ).length;
    const workspaceFileCount = entries.filter((item) => item.engine === 'workspace').length;
    fileEntries['metadata.json'] = new Uint8Array(
      Buffer.from(
        JSON.stringify(
          {
            version: 3,
            exportedAt: new Date().toISOString(),
            sessionCount,
            workspaceFileCount,
            ...(skippedWorkspace.length > 0
              ? { skippedWorkspaceFiles: skippedWorkspace.map((s) => s.relPath) }
              : {}),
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
    return {
      ok: true,
      path: zipFile.uri,
      sessionCount,
      workspaceCount: workspaceFileCount,
      skippedWorkspaceCount: skippedWorkspace.length,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

/** 导入 ZIP 备份包解压还原（兼容 v1 平铺、v2 目录结构、v3 含 workspace 生成文件） */
export async function importZipBackup(zipBytes: Uint8Array): Promise<VaultRestoreResult> {
  try {
    const unzipped = unzipSync(zipBytes);
    let count = 0;
    let workspaceCount = 0;
    let skippedWorkspaceCount = 0;
    let meta: VaultUiMeta | undefined;

    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });
    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });
    const workspaceDir = getWorkspaceDir();
    if (!workspaceDir.exists) workspaceDir.create({ intermediates: true });

    for (const [path, bytes] of Object.entries(unzipped)) {
      if (path === 'metadata.json') {
        try {
          const parsedMeta = JSON.parse(Buffer.from(bytes).toString('utf8')) as {
            skippedWorkspaceFiles?: unknown[];
          };
          if (Array.isArray(parsedMeta.skippedWorkspaceFiles)) {
            skippedWorkspaceCount = parsedMeta.skippedWorkspaceFiles.length;
          }
        } catch {
          // ignore
        }
        continue;
      }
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
      } else if (path.startsWith('workspace/')) {
        const rel = extractZipWorkspaceRelPath(path);
        if (rel && bytes.byteLength > 0) {
          const target = ensureNestedFileTarget(workspaceDir, rel);
          await target.write(new Uint8Array(bytes));
          workspaceCount += 1;
        }
      }
    }

    return {
      count,
      workspaceCount,
      ...(skippedWorkspaceCount > 0 ? { skippedWorkspaceCount } : {}),
      ...(meta ? { meta } : {}),
    };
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

/** 把从电脑端 Vault 拉回的条目写回手机本地目录（含会话与工作区生成文件） */
export async function applyRemoteVaultEntries(
  entries: Array<{
    key: string;
    encoding: 'utf8' | 'base64';
    content: string;
  }>,
): Promise<VaultRestoreResult> {
  let count = 0;
  let workspaceCount = 0;
  let meta: VaultUiMeta | undefined;
  const lightDir = getLightSessionsDir();
  if (!lightDir.exists) lightDir.create({ intermediates: true });
  const fullDir = getFullSessionsDir();
  if (!fullDir.exists) fullDir.create({ intermediates: true });
  const workspaceDir = getWorkspaceDir();
  if (!workspaceDir.exists) workspaceDir.create({ intermediates: true });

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
    } else if (item.key.startsWith('workspace/')) {
      const rel = isSafeWorkspaceRelPath(item.key.slice('workspace/'.length));
      if (rel && bytes.byteLength > 0) {
        const target = ensureNestedFileTarget(workspaceDir, rel);
        await target.write(bytes);
        workspaceCount += 1;
      }
    }
  }

  return { count, workspaceCount, ...(meta ? { meta } : {}) };
}
