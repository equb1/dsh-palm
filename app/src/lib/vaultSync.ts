export interface VaultStats {
  safBound: boolean;
  safUri: string | null;
  localSessionCount: number;
  lastBackupAt: number | null;
}

import type { WorkspaceMetaState } from './workspaceList';
import type { VaultMcpServerBackup } from './mcpCore';

export interface VaultUiMeta {
  sessionPins?: Record<string, 'light' | 'full'>;
  sessionFolders?: Record<string, string>;
  workspaceMeta?: WorkspaceMetaState;
  links?: unknown[];
  /** 脱敏后的 MCP 连接器列表（严禁含明文 Token / 敏感 Header），供还原时由用户勾选导入 */
  mcpServers?: VaultMcpServerBackup[];
  exportedAt?: number;
}

export type VaultEntryEngine = 'light' | 'full' | 'meta' | 'workspace';

export interface VaultEntry {
  key: string;
  bytes: Uint8Array;
  encoding: 'utf8' | 'base64';
  updatedAt: number;
  engine: VaultEntryEngine;
  title?: string;
}

export interface VaultTransferEntry {
  key: string;
  encoding: 'utf8' | 'base64';
  content: string;
  updatedAt: number;
  engine: VaultEntryEngine;
  title?: string;
}

export interface VaultCollectOptions {
  /** 是否包含工作区生成/引用的文件，默认 true */
  includeWorkspaceFiles?: boolean;
  /** 单文件大小上限（字节） */
  maxSingleWorkspaceBytes?: number;
  /** 工作区文件总预算上限（字节） */
  maxTotalWorkspaceBytes?: number;
}

export interface VaultBackupSummary {
  ok: boolean;
  path?: string;
  sessionCount?: number;
  workspaceCount?: number;
  skippedWorkspaceCount?: number;
  error?: string;
}

export interface VaultRestoreResult {
  count: number;
  /** 还原的工作区文件数量（包含在 count 外单独统计，便于 UI 清晰展示） */
  workspaceCount?: number;
  /** 备份包中因体积超限被跳过的原文件数（来自 metadata.json） */
  skippedWorkspaceCount?: number;
  canceled?: boolean;
  meta?: VaultUiMeta;
  error?: string;
}

export interface VaultWorkspaceSummary {
  fileCount: number;
  totalBytes: number;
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

export async function summarizeLocalWorkspaceFiles(): Promise<VaultWorkspaceSummary> {
  return { fileCount: 0, totalBytes: 0 };
}

export async function collectLocalVaultEntries(
  _meta?: VaultUiMeta,
  _options?: VaultCollectOptions,
): Promise<VaultEntry[]> {
  return [];
}

export async function collectLocalVaultPayloads(
  _meta?: VaultUiMeta,
  _options?: VaultCollectOptions,
): Promise<VaultTransferEntry[]> {
  return [];
}

export async function syncBackupToSaf(_options?: {
  onlyDirty?: boolean;
  meta?: VaultUiMeta;
  includeWorkspaceFiles?: boolean;
}): Promise<{ count: number; workspaceCount?: number; skipped?: boolean; error?: string }> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function restoreFromSaf(): Promise<VaultRestoreResult> {
  return { count: 0, error: '仅在 Android 真机环境可用' };
}

export async function exportZipBackup(
  _meta?: VaultUiMeta,
  _options?: VaultCollectOptions,
): Promise<VaultBackupSummary> {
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
