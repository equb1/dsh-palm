export interface VaultStats {
  safBound: boolean;
  safUri: string | null;
  localSessionCount: number;
  lastBackupAt: number | null;
}

export async function getVaultSafUri(): Promise<string | null> {
  return null;
}

export async function setVaultSafUri(_uri: string | null): Promise<void> {}

export async function requestBindSafDirectory(): Promise<string | null> {
  return null;
}

export async function collectLocalSessions(): Promise<Record<string, string>> {
  return {};
}

export async function syncBackupToSaf(): Promise<{ count: number; error?: string }> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function restoreFromSaf(): Promise<{ count: number; error?: string }> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function exportZipBackup(): Promise<{ ok: boolean; path?: string; error?: string }> {
  return { ok: false, error: '仅在 Android 真机环境可用' };
}

export async function importZipBackup(_zipBytes: Uint8Array): Promise<{ count: number; error?: string }> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

