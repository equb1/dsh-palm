export interface VaultStats {
  safBound: boolean;
  safUri: string | null;
  localSessionCount: number;
  lastBackupAt: number | null;
}

import type { WorkspaceMetaState } from './workspaceList';

export interface VaultUiMeta {
  sessionPins?: Record<string, 'light' | 'full'>;
  sessionFolders?: Record<string, string>;
  workspaceMeta?: WorkspaceMetaState;
  links?: unknown[];
  exportedAt?: number;
}

export interface VaultEntry {
  key: string;
  bytes: Uint8Array;
  encoding: 'utf8' | 'base64';
  updatedAt: number;
  engine: 'light' | 'full' | 'meta';
  title?: string;
}

export interface VaultTransferEntry {
  key: string;
  encoding: 'utf8' | 'base64';
  content: string;
  updatedAt: number;
  engine: 'light' | 'full' | 'meta';
  title?: string;
}

export interface VaultRestoreResult {
  count: number;
  canceled?: boolean;
  meta?: VaultUiMeta;
  error?: string;
}

export async function getVaultSafUri(): Promise<string | null> {
  return null;
}

export async function setVaultSafUri(_uri: string | null): Promise<void> {}

export async function getLastVaultBackupAt(): Promise<number | null> {
  return null;
}

export async function requestBindSafDirectory(): Promise<string | null> {
  return null;
}

export async function collectLocalSessions(): Promise<Record<string, string>> {
  return {};
}

export async function collectLocalVaultEntries(_meta?: VaultUiMeta): Promise<VaultEntry[]> {
  return [];
}

export async function collectLocalVaultPayloads(
  _meta?: VaultUiMeta,
): Promise<VaultTransferEntry[]> {
  return [];
}

export async function syncBackupToSaf(_options?: {
  onlyDirty?: boolean;
  meta?: VaultUiMeta;
}): Promise<{ count: number; skipped?: boolean; error?: string }> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function restoreFromSaf(): Promise<VaultRestoreResult> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function exportZipBackup(
  _meta?: VaultUiMeta,
): Promise<{ ok: boolean; path?: string; error?: string }> {
  return { ok: false, error: '仅在 Android 真机环境可用' };
}

export async function importZipBackup(_zipBytes: Uint8Array): Promise<VaultRestoreResult> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function pickAndImportZipBackup(): Promise<VaultRestoreResult> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function applyRemoteVaultEntries(
  _entries: Array<{
    key: string;
    encoding: 'utf8' | 'base64';
    content: string;
  }>,
): Promise<VaultRestoreResult> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}
