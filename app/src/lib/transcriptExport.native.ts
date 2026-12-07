/**
 * 会话导出（Android/iOS 原生端）：Markdown + metadata + 完整 session JSON 打成 ZIP，
 * 写到 document/exports，再交给原生 ACTION_SEND。
 *
 * 和 `transcriptExport.ts` 的纯函数共用内容格式；ZIP 用 fflate（vault 备份同款）。
 */
import { Directory, File, Paths } from 'expo-file-system';
import { zipSync } from 'fflate';

import { shareWorkspaceFileNative } from './host';
import {
  buildTranscriptFiles,
  transcriptFileName,
  type TranscriptExportResult,
} from './transcriptExport';
import {
  extractSessionWorkspacePaths,
  VAULT_MAX_SINGLE_WORKSPACE_BYTES,
  VAULT_MAX_TOTAL_WORKSPACE_BYTES,
} from './vaultWorkspaceCore';
import type { SessionDetail } from '../protocol';

export async function exportTranscriptZip(session: SessionDetail): Promise<TranscriptExportResult> {
  try {
    const exportedAt = new Date();
    const files = buildTranscriptFiles(session, exportedAt);
    // 顺手附带该会话生成/引用的工作区文件（≤15MB 单文件，总计 ≤60MB），避免单会话导出的链接失效
    const workspaceRoot = new Directory(Paths.document, 'workspace');
    if (workspaceRoot.exists) {
      let totalAttached = 0;
      for (const relPath of extractSessionWorkspacePaths(session.turns)) {
        try {
          const target = new File(workspaceRoot, ...relPath.split('/'));
          if (!target.exists) continue;
          const size = typeof target.size === 'number' ? target.size : 0;
          if (size <= 0 || size > VAULT_MAX_SINGLE_WORKSPACE_BYTES) continue;
          if (totalAttached + size > VAULT_MAX_TOTAL_WORKSPACE_BYTES) continue;
          const buf = await target.arrayBuffer();
          if (buf.byteLength <= 0) continue;
          files[`files/${relPath}`] = new Uint8Array(buf);
          totalAttached += buf.byteLength;
        } catch {
          // 跳过单个不可读文件，不阻塞导出
        }
      }
    }
    const zipBytes = zipSync(files);
    const dir = new Directory(Paths.document, 'exports');
    if (!dir.exists) dir.create({ intermediates: true });
    const file = new File(dir, transcriptFileName(session.title, exportedAt));
    await file.write(new Uint8Array(zipBytes));
    const contentUri = String(file.contentUri ?? '');
    if (!contentUri.startsWith('content://')) {
      return { ok: false, mode: 'zip', path: file.uri, error: '导出包没有可分享的 content:// 地址' };
    }
    const shared = await shareWorkspaceFileNative(contentUri, 'application/zip', session.title);
    if (!shared) {
      return {
        ok: false,
        mode: 'zip',
        path: file.uri,
        error: '系统分享不可用；文件已保存到应用文档目录 exports/',
      };
    }
    return { ok: true, mode: 'zip', path: file.uri };
  } catch (error) {
    return {
      ok: false,
      mode: 'zip',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
