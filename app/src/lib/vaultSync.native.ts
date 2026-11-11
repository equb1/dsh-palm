import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { zipSync, unzipSync } from 'fflate';
import { shareWorkspaceFileNative } from './host';

const SAF_KEY = 'dsh-palm.vault.saf_uri';

export interface VaultStats {
  safBound: boolean;
  safUri: string | null;
  localSessionCount: number;
  lastBackupAt: number | null;
}

/** 获取轻引擎会话目录 */
function getLightSessionsDir(): Directory {
  return new Directory(Paths.document, '.dsh-light/sessions');
}

/** 获取完整引擎会话目录 */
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
    if (uri) {
      await SecureStore.setItemAsync(SAF_KEY, uri);
    } else {
      await SecureStore.deleteItemAsync(SAF_KEY);
    }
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

/** 读取本地所有会话文件内容（轻引擎 + 完整引擎） */
export async function collectLocalSessions(): Promise<Record<string, string>> {
  const sessions: Record<string, string> = {};

  const lightDir = getLightSessionsDir();
  if (lightDir.exists) {
    try {
      for (const entry of lightDir.list()) {
        if (entry instanceof File && entry.name.endsWith('.json')) {
          try {
            sessions[`light_${entry.name}`] = await entry.text();
          } catch {}
        }
      }
    } catch {}
  }

  const fullDir = getFullSessionsDir();
  if (fullDir.exists) {
    try {
      for (const entry of fullDir.list()) {
        if (entry instanceof File && entry.name.endsWith('.json')) {
          try {
            sessions[`full_${entry.name}`] = await entry.text();
          } catch {}
        }
      }
    } catch {}
  }

  return sessions;
}

/** 增量镜像备份到外部 SAF 目录（卸载防丢） */
export async function syncBackupToSaf(): Promise<{ count: number; error?: string }> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const targetDir = new Directory(safUri);
    if (!targetDir.exists) {
      targetDir.create({ intermediates: true });
    }

    const sessions = await collectLocalSessions();
    let synced = 0;

    for (const [key, content] of Object.entries(sessions)) {
      const fileName = `${key}`;
      const file = new File(targetDir, fileName);
      await file.write(content);
      synced++;
    }

    return { count: synced };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 从绑定的 SAF 外部目录还原所有会话 */
export async function restoreFromSaf(): Promise<{ count: number; error?: string }> {
  const safUri = await getVaultSafUri();
  if (!safUri) return { count: 0, error: '未绑定外部持久化目录' };

  try {
    const sourceDir = new Directory(safUri);
    if (!sourceDir.exists) return { count: 0, error: '外部目录不可访问' };

    let restored = 0;
    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });

    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });

    for (const entry of sourceDir.list()) {
      if (entry instanceof File && entry.name.endsWith('.json')) {
        const name = entry.name;
        const content = await entry.text();
        if (name.startsWith('light_')) {
          const realName = name.replace(/^light_/, '');
          const target = new File(lightDir, realName);
          await target.write(content);
          restored++;
        } else if (name.startsWith('full_')) {
          const realName = name.replace(/^full_/, '');
          const target = new File(fullDir, realName);
          await target.write(content);
          restored++;
        }
      }
    }

    return { count: restored };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}

/** 导出一键 ZIP 备份包 */
export async function exportZipBackup(): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const sessions = await collectLocalSessions();
    const fileEntries: Record<string, Uint8Array> = {};

    for (const [key, content] of Object.entries(sessions)) {
      fileEntries[`sessions/${key}`] = Buffer.from(content, 'utf8');
    }
    fileEntries['metadata.json'] = Buffer.from(
      JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          sessionCount: Object.keys(sessions).length,
        },
        null,
        2,
      ),
      'utf8',
    );

    const zipBuffer = zipSync(fileEntries);
    const dateStr = new Date().toISOString().slice(0, 10);
    const backupDir = new Directory(Paths.document, 'backups');
    if (!backupDir.exists) backupDir.create({ intermediates: true });

    const zipFile = new File(backupDir, `crabstack-backup-${dateStr}.zip`);
    await zipFile.write(new Uint8Array(zipBuffer));

    // File.contentUri 由 expo-file-system 的 FileProvider 生成；原生分享只收 content://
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
    return { ok: true, path: zipFile.uri };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

/** 导入 ZIP 备份包解压还原 */
export async function importZipBackup(zipBytes: Uint8Array): Promise<{ count: number; error?: string }> {
  try {
    const unzipped = unzipSync(zipBytes);
    let count = 0;

    const lightDir = getLightSessionsDir();
    if (!lightDir.exists) lightDir.create({ intermediates: true });

    const fullDir = getFullSessionsDir();
    if (!fullDir.exists) fullDir.create({ intermediates: true });

    for (const [path, bytes] of Object.entries(unzipped)) {
      if (path.startsWith('sessions/light_') && path.endsWith('.json')) {
        const name = path.replace('sessions/light_', '');
        const target = new File(lightDir, name);
        await target.write(new Uint8Array(bytes));
        count++;
      } else if (path.startsWith('sessions/full_') && path.endsWith('.json')) {
        const name = path.replace('sessions/full_', '');
        const target = new File(fullDir, name);
        await target.write(new Uint8Array(bytes));
        count++;
      }
    }

    return { count };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { count: 0, error: msg };
  }
}
