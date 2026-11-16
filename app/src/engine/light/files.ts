/**
 * DeepSeek Files API 客户端（/v1/files）。
 *
 * 用于让轻引擎直接解析 PDF / PPTX / DOC / PPT / 复杂排版文档，
 * 不再必须拉起 proot 完整引擎。
 */
import type { FileRef } from '../../protocol';
import { deepSeekAuthHeaders, deepSeekRootUrl, supportsDeepSeekFilesApi } from './deepseekCaps';
import type { LightModelConfig } from './types';

export type DeepSeekFilePurpose = 'text_recognition' | 'rich_layout_recognition';

export interface UploadedDeepSeekFile {
  fileId: string;
  filename: string;
  bytes: number;
  purpose: DeepSeekFilePurpose;
}

/** 轻引擎本地尚未支持直接读取、交给 Files API 解析的扩展名 */
const FILES_API_PRIORITY_EXT = new Set(['pdf', 'pptx', 'ppt', 'doc', 'rtf', 'odt', 'odp']);
const FILES_API_SUPPORTED_EXT = new Set([
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'png',
  'jpg',
  'jpeg',
  'webp',
]);
const RICH_LAYOUT_EXT = new Set(['ppt', 'pptx', 'png', 'jpg', 'jpeg', 'webp']);

/** 单文件上传上限（避免手机端大包 OOM） */
export const MAX_DEEPSEEK_FILE_BYTES = 50 * 1024 * 1024;

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}

export function shouldUploadViaDeepSeekFiles(file: Pick<FileRef, 'name' | 'mime' | 'bytes'>): boolean {
  const ext = extOf(file.name);
  if (typeof file.bytes === 'number' && file.bytes > MAX_DEEPSEEK_FILE_BYTES) return false;
  if (FILES_API_PRIORITY_EXT.has(ext)) return true;
  if (file.mime === 'application/pdf') return true;
  if (file.mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return true;
  if (file.mime === 'application/vnd.ms-powerpoint' || file.mime === 'application/msword') return true;
  return false;
}

export function isSupportedDeepSeekFile(name: string, mime?: string): boolean {
  const ext = extOf(name);
  if (FILES_API_SUPPORTED_EXT.has(ext)) return true;
  return Boolean(mime && /^(application\/pdf|image\/)/i.test(mime));
}

export function purposeForFile(name: string): DeepSeekFilePurpose {
  return RICH_LAYOUT_EXT.has(extOf(name)) ? 'rich_layout_recognition' : 'text_recognition';
}

export interface UploadDeepSeekFileOptions {
  purpose?: DeepSeekFilePurpose;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 允许自定义读取字节（用于 Node 单测或 Expo FileSystem） */
  readBytes?: () => Promise<Uint8Array>;
  /** React Native 环境下可直接传本地 file:// URI，走 FormData 原生流式上传 */
  fileUri?: string;
}

export async function uploadDeepSeekFile(
  config: LightModelConfig,
  file: Pick<FileRef, 'name' | 'mime' | 'bytes' | 'path'>,
  options: UploadDeepSeekFileOptions = {},
): Promise<UploadedDeepSeekFile> {
  if (!supportsDeepSeekFilesApi(config)) {
    throw new Error('当前模型渠道不支持 DeepSeek Files API');
  }
  if (!isSupportedDeepSeekFile(file.name, file.mime)) {
    throw new Error(`不支持的文件格式：${file.name}`);
  }
  if (typeof file.bytes === 'number' && file.bytes > MAX_DEEPSEEK_FILE_BYTES) {
    throw new Error(`文件超过 50MB 上限：${file.name}`);
  }

  const purpose = options.purpose ?? purposeForFile(file.name);
  const fetchImpl = options.fetchImpl ?? fetch;
  const form = new FormData();
  form.append('purpose', purpose);

  if (options.readBytes) {
    const bytes = await options.readBytes();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: file.mime || 'application/octet-stream' });
    form.append('file', blob, file.name);
  } else {
    const uri = options.fileUri ?? (file.path.startsWith('file://') ? file.path : `file://${file.path}`);
    form.append(
      'file',
      {
        uri,
        name: file.name,
        type: file.mime || 'application/octet-stream',
      } as unknown as Blob,
    );
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);

  try {
    const res = await fetchImpl(`${deepSeekRootUrl(config.baseURL)}/v1/files`, {
      method: 'POST',
      headers: deepSeekAuthHeaders(config),
      body: form as unknown as RequestInit['body'],
      signal: controller.signal as unknown as RequestInit['signal'],
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message || parsed.message || detail;
      } catch {
        // ignore
      }
      throw new Error(`文件上传解析失败（HTTP ${res.status}）：${detail}`);
    }
    const json = JSON.parse(text) as {
      id?: string;
      filename?: string;
      bytes?: number;
      purpose?: string;
    };
    if (!json.id) {
      throw new Error('Files API 未返回 file_id');
    }
    return {
      fileId: json.id,
      filename: json.filename || file.name,
      bytes: typeof json.bytes === 'number' ? json.bytes : file.bytes ?? 0,
      purpose: json.purpose === 'rich_layout_recognition' ? 'rich_layout_recognition' : purpose,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
