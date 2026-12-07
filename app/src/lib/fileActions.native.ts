/**
 * 打开/分享工作区文件（Android / iOS）。
 *
 * 工作区是 `<document>/workspace`，和轻引擎、proot 完整引擎用的是同一个目录。
 * 打开走 `File.preview`（系统 ACTION_VIEW）；分享走 expo File 的 `contentUri`
 * + 原生 `HostModule.shareFile`（ACTION_SEND，带读权限）。
 * expo-file-system 已注册 FileProvider（files-path "." 覆盖 workspace），不需要改 Manifest。
 */
import { Directory, File, Paths } from 'expo-file-system';

import { shareWorkspaceFileNative } from './host';
import type { OpenFileResult, ReadWorkspaceTextResult } from './fileActions.types';

export type { OpenFileResult, ReadWorkspaceTextResult } from './fileActions.types';

const MAX_INAPP_TEXT_BYTES = 4 * 1024 * 1024;

const COMMON_WORKSPACE_SUBDIRS = ['docs', 'output', 'outputs', 'images', 'uploads'] as const;
const SKIP_SCAN_DIRS = new Set(['.git', 'node_modules', '.cache', '__pycache__', '.venv']);
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_ENTRIES = 300;

function invalidPath(): OpenFileResult {
  return { ok: false, reason: 'invalid-path', message: '文件路径不合法：只能打开工作区里的文件。' };
}

/** 拆路径并拒绝 . / .. / 反斜杠 / NUL；自动兼容 /workspace/、/root/work/ 前缀与 URL 编码中文 */
function workspaceSegments(relPath: string): string[] {
  let normalized = String(relPath ?? '').trim();
  try {
    if (/%[0-9a-fA-F]{2}/.test(normalized)) {
      normalized = decodeURIComponent(normalized);
    }
  } catch {
    // keep raw path if malformed encoding
  }
  normalized = normalized
    .replace(/^file:\/\//i, '')
    .replace(/^\/?(?:workspace|root\/work)\//i, '')
    .replace(/^\/+/, '');
  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some(
      (segment) => segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0'),
    )
  ) {
    return [];
  }
  return segments;
}

/**
 * 在 `<document>/workspace` 中定位目标文件：
 * 1. 先精确查 `<workspace>/<segments>`；
 * 2. 若模型在正文链接里省略了子目录（如把 `docs/悲惨世界_资料汇编.md` 或子工作区文件简写成裸文件名），
 *    依次探测常见产物目录（`docs/`、`output/`、`outputs/`、`images/`、`uploads/`），再做有界广度扫描兜底；
 * 3. 优先命中完整相对后缀匹配，其次精确文件名匹配，确保正文超链接与右上角文件夹面板行为一致。
 */
function resolveWorkspaceFile(segments: string[]): File | null {
  const root = new Directory(Paths.document, 'workspace');
  const direct = new File(root, ...segments);
  if (direct.exists) return direct;

  for (const sub of COMMON_WORKSPACE_SUBDIRS) {
    if (segments[0] === sub) continue;
    const candidate = new File(root, sub, ...segments);
    if (candidate.exists) return candidate;
  }

  if (!root.exists) return null;
  const leaf = segments[segments.length - 1] ?? '';
  const leafLower = leaf.toLowerCase();
  const suffix = segments.join('/').toLowerCase();
  let exactLeafMatch: File | null = null;
  let ciLeafMatch: File | null = null;
  let scanned = 0;

  const queue: Array<{ dir: Directory; prefix: string[]; depth: number }> = [
    { dir: root, prefix: [], depth: 0 },
  ];

  while (queue.length > 0 && scanned < MAX_SCAN_ENTRIES) {
    const current = queue.shift()!;
    let entries: Array<File | Directory>;
    try {
      entries = current.dir.list();
    } catch {
      continue;
    }
    for (const entry of entries) {
      scanned += 1;
      if (scanned > MAX_SCAN_ENTRIES) break;
      const name = entry.name;
      if (!name || name.startsWith('.') || SKIP_SCAN_DIRS.has(name)) continue;
      if (entry instanceof Directory) {
        if (current.depth < MAX_SCAN_DEPTH) {
          queue.push({ dir: entry, prefix: [...current.prefix, name], depth: current.depth + 1 });
        }
        continue;
      }
      if (entry instanceof File) {
        const rel = [...current.prefix, name].join('/').toLowerCase();
        if (rel === suffix || rel.endsWith(`/${suffix}`)) {
          return entry;
        }
        if (!exactLeafMatch && name === leaf) {
          exactLeafMatch = entry;
        } else if (!ciLeafMatch && name.toLowerCase() === leafLower) {
          ciLeafMatch = entry;
        }
      }
    }
  }

  return exactLeafMatch ?? ciLeafMatch;
}

export async function workspaceFileExists(relPath: string): Promise<boolean> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) return false;
  try {
    return resolveWorkspaceFile(segments) !== null;
  } catch {
    return false;
  }
}

/** 读取工作区 UTF-8 文本文件（用于 App 内 HTML 预览等场景） */
export async function readWorkspaceTextFile(relPath: string): Promise<ReadWorkspaceTextResult> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) {
    return {
      ok: false,
      reason: 'invalid-path',
      message: '文件路径不合法：只能查看工作区里的文件。',
    };
  }
  try {
    const file = resolveWorkspaceFile(segments);
    if (!file) {
      return {
        ok: false,
        reason: 'missing',
        message: '文件不在了：可能被清理、改名，或还没生成完。',
      };
    }
    const size = typeof file.size === 'number' ? file.size : 0;
    if (size > MAX_INAPP_TEXT_BYTES) {
      return {
        ok: false,
        reason: 'error',
        message: '文件超过 4 MB，暂不支持应用内直接预览，请用系统应用打开或分享。',
      };
    }
    const text = await file.text();
    const name = file.name || segments[segments.length - 1] || 'preview.html';
    const uri = typeof file.uri === 'string' ? file.uri : '';
    const lastSlash = uri.lastIndexOf('/');
    const baseUrl = lastSlash > 0 ? uri.slice(0, lastSlash + 1) : undefined;
    return {
      ok: true,
      text,
      name,
      relPath: segments.join('/'),
      ...(baseUrl ? { baseUrl } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: 'error',
      message: `读取文件失败：${detail.slice(0, 160)}`,
    };
  }
}

/** 将 UTF-8 文本写入 `<document>/workspace/<relPath>`（如把对话 HTML 代码块保存到工作区） */
export async function writeWorkspaceTextFile(
  relPath: string,
  content: string,
): Promise<OpenFileResult> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) return invalidPath();
  try {
    const root = new Directory(Paths.document, 'workspace');
    if (!root.exists) {
      root.create({ intermediates: true, idempotent: true });
    }
    if (segments.length > 1) {
      const parent = new Directory(root, ...segments.slice(0, -1));
      if (!parent.exists) {
        parent.create({ intermediates: true, idempotent: true });
      }
    }
    const target = new File(root, ...segments);
    target.write(content);
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: 'error',
      message: `保存文件失败：${detail.slice(0, 160)}`,
    };
  }
}

export async function openWorkspaceFile(relPath: string, mime?: string): Promise<OpenFileResult> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) return invalidPath();

  try {
    const file = resolveWorkspaceFile(segments);
    if (!file) {
      return {
        ok: false,
        reason: 'missing',
        message: '文件不在了：可能被清理、改名，或还没生成完。回到会话里重新生成一次。',
      };
    }

    const mimeType = mime || file.type || 'application/octet-stream';
    const name = file.name || segments[segments.length - 1] || '';
    let canPreview = false;
    try {
      canPreview = await file.canPreview({ mimeType });
    } catch {
      canPreview = false;
    }
    if (!canPreview) {
      return {
        ok: false,
        reason: 'no-viewer',
        message: `手机上没有能打开「${name}」的应用。可以让模型换个格式（例如 docx/xlsx），或导出后再看。`,
      };
    }
    await file.preview({ mimeType, title: name });
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: 'error',
      message: `打开文件失败：${detail.slice(0, 160)}`,
    };
  }
}

/** 分享工作区文件：contentUri 交给原生 ACTION_SEND，接收方拿临时读权限 */
export async function resolveWorkspaceFileUri(
  relPath: string,
): Promise<{ ok: boolean; uri?: string; name?: string; bytes?: number; message?: string }> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) return { ok: false, message: '文件路径不合法。' };
  try {
    const file = resolveWorkspaceFile(segments);
    if (!file) {
      return { ok: false, message: '文件不存在或已被清理。' };
    }
    const uri = String(file.uri ?? '');
    if (!uri) {
      return { ok: false, message: '无法获取文件地址。' };
    }
    return {
      ok: true,
      uri,
      name: file.name || segments[segments.length - 1] || relPath,
      bytes: typeof file.size === 'number' ? file.size : undefined,
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function shareWorkspaceFile(relPath: string, mime?: string): Promise<OpenFileResult> {
  const segments = workspaceSegments(relPath);
  if (segments.length === 0) return invalidPath();

  try {
    const file = resolveWorkspaceFile(segments);
    if (!file) {
      return {
        ok: false,
        reason: 'missing',
        message: '文件不在了：可能被清理、改名，或还没生成完。回到会话里重新生成一次。',
      };
    }
    const name = file.name || segments[segments.length - 1] || '';
    const mimeType = mime || file.type || 'application/octet-stream';
    const contentUri = String(file.contentUri ?? '');
    if (!contentUri.startsWith('content://')) {
      return {
        ok: false,
        reason: 'error',
        message: '这个文件没有可分享的 content:// 地址，可能是系统文件服务不可用。',
      };
    }
    const ok = await shareWorkspaceFileNative(contentUri, mimeType, name);
    if (!ok) {
      return {
        ok: false,
        reason: 'unsupported',
        message: '当前安装包还没有原生分享能力（老 APK），请升级后重试。',
      };
    }
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: 'error',
      message: `分享文件失败：${detail.slice(0, 160)}`,
    };
  }
}
