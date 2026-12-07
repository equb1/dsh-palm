/**
 * 会话备份携带工作区生成文件的纯逻辑模块（Node 可测，无 react-native / expo 依赖）。
 *
 * 供 `vaultSync.native.ts`、`transcriptExport.native.ts` 与单测共同调用，
 * 避免 `.native.ts` 反向 runtime import 同名 `.ts` 触发 Metro 循环白屏。
 */
import type { Turn } from '../protocol';
import {
  collectGeneratedFiles,
  looksLikeWorkspaceFileRef,
  normalizeWorkspaceRelPath,
} from './generatedFiles';

/** 离线 ZIP / SAF 备份单个工作区文件上限（15 MB） */
export const VAULT_MAX_SINGLE_WORKSPACE_BYTES = 15 * 1024 * 1024;
/** 离线 ZIP / SAF 备份工作区文件总预算上限（60 MB，防止 fflate zipSync 内存溢出） */
export const VAULT_MAX_TOTAL_WORKSPACE_BYTES = 60 * 1024 * 1024;
/** 电脑宿主 Vault 远程同步单文件上限（8 MB） */
export const VAULT_REMOTE_MAX_SINGLE_WORKSPACE_BYTES = 8 * 1024 * 1024;
/** 工作区兜底扫描最大目录深度 */
export const VAULT_WORKSPACE_SCAN_MAX_DEPTH = 4;
/** 工作区兜底扫描最多遍历条目数 */
export const VAULT_WORKSPACE_SCAN_MAX_ENTRIES = 600;

/** 永不打包进会话备份的系统/依赖/缓存目录名 */
export const VAULT_SKIP_WORKSPACE_DIRS = new Set([
  '.git',
  'node_modules',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.tmp',
  'tmp',
  'backups',
  '.ds_store',
]);

/** SAF 外部目录平铺前缀：将 `workspace/<relPath>` 编码为 `ws__<encoded>` */
export const SAF_WORKSPACE_PREFIX = 'ws__';

export interface WorkspaceCandidateFile {
  relPath: string;
  size: number;
  mtime: number;
  /** 是否被任意已导出会话显式引用（工具产物或正文超链接） */
  referenced: boolean;
}

export interface WorkspaceBudgetSelection {
  selected: WorkspaceCandidateFile[];
  skipped: Array<{ relPath: string; size: number; reason: 'too-large' | 'budget-exceeded' }>;
  totalBytes: number;
}

/** 校验并规范化工作区相对路径；拒绝空路径、`.`、`..`、反斜杠、NUL 与黑名单目录 */
export function isSafeWorkspaceRelPath(relPath: string): string | null {
  const raw = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!raw || raw.includes('\0')) return null;
  const segments = raw.split('/');
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
    if (shouldSkipWorkspaceSegment(seg)) return null;
  }
  return segments.join('/');
}

/** 目录或文件名是否应被工作区备份跳过（隐藏目录、依赖目录、缓存目录等） */
export function shouldSkipWorkspaceSegment(name: string): boolean {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('.')) return true;
  return VAULT_SKIP_WORKSPACE_DIRS.has(trimmed.toLowerCase());
}

const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\r\n]+)\)/g;
const INLINE_CODE_RE = /`([^`\r\n]{3,220})`/g;

/**
 * 从会话 turns 中提取所有关联的工作区相对路径：
 * 1. 工具调用生成的文件（复用 `collectGeneratedFiles`）；
 * 2. 正文 Markdown 超链接 / 图片链接中的工作区路径；
 * 3. 正文行内代码中的产物路径（如 `` `docs/周报.docx` ``）。
 */
export function extractSessionWorkspacePaths(turns: Turn[]): string[] {
  const found = new Set<string>();
  const addRaw = (candidate: string | null | undefined): void => {
    if (!candidate) return;
    const safe = isSafeWorkspaceRelPath(candidate);
    if (safe) found.add(safe);
  };

  for (const file of collectGeneratedFiles(turns)) {
    addRaw(file.relPath);
  }

  for (const turn of turns) {
    const texts: string[] = [];
    const legacyText = (turn as { text?: unknown }).text;
    if (typeof legacyText === 'string' && legacyText) texts.push(legacyText);
    for (const block of turn.blocks ?? []) {
      if (block.kind === 'text' && block.text) texts.push(block.text);
    }
    for (const text of texts) {
      for (const match of text.matchAll(MARKDOWN_LINK_RE)) {
        const href = (match[1] ?? '').trim().replace(/^<|>$/g, '');
        const rel = normalizeWorkspaceRelPath(href);
        if (rel) addRaw(rel);
      }
      for (const match of text.matchAll(INLINE_CODE_RE)) {
        const rel = looksLikeWorkspaceFileRef(match[1] ?? '');
        if (rel) addRaw(rel);
      }
    }
  }

  return [...found];
}

/**
 * 从已收集的轻引擎会话 JSON 文本列表中提取所有关联工作区相对路径。
 */
export function extractWorkspacePathsFromLightSessionJsons(jsonTexts: string[]): Set<string> {
  const refs = new Set<string>();
  for (const raw of jsonTexts) {
    try {
      const parsed = JSON.parse(raw) as { turns?: unknown };
      if (!Array.isArray(parsed?.turns)) continue;
      for (const rel of extractSessionWorkspacePaths(parsed.turns as Turn[])) {
        refs.add(rel);
      }
    } catch {
      // 跳过单个损坏 JSON
    }
  }
  return refs;
}

/**
 * 按优先级与体积预算筛选要打包进备份的工作区文件：
 * - 会话显式引用的文件优先，同优先级按 mtime 从新到旧；
 * - 超过单文件上限或总预算上限的记入 `skipped`，保证不 OOM 且 UI 可如实反馈。
 */
export function selectWorkspaceEntriesWithBudget(
  candidates: WorkspaceCandidateFile[],
  options: {
    maxSingleBytes?: number;
    maxTotalBytes?: number;
  } = {},
): WorkspaceBudgetSelection {
  const maxSingle = options.maxSingleBytes ?? VAULT_MAX_SINGLE_WORKSPACE_BYTES;
  const maxTotal = options.maxTotalBytes ?? VAULT_MAX_TOTAL_WORKSPACE_BYTES;

  const deduped = new Map<string, WorkspaceCandidateFile>();
  for (const item of candidates) {
    const safe = isSafeWorkspaceRelPath(item.relPath);
    if (!safe || !Number.isFinite(item.size) || item.size <= 0) continue;
    const prev = deduped.get(safe);
    if (!prev) {
      deduped.set(safe, { ...item, relPath: safe });
    } else {
      deduped.set(safe, {
        relPath: safe,
        size: item.size,
        mtime: Math.max(prev.mtime, item.mtime),
        referenced: prev.referenced || item.referenced,
      });
    }
  }

  const ordered = [...deduped.values()].sort((a, b) => {
    if (a.referenced !== b.referenced) return a.referenced ? -1 : 1;
    if (b.mtime !== a.mtime) return b.mtime - a.mtime;
    return a.relPath.localeCompare(b.relPath);
  });

  const selected: WorkspaceCandidateFile[] = [];
  const skipped: WorkspaceBudgetSelection['skipped'] = [];
  let totalBytes = 0;

  for (const item of ordered) {
    if (item.size > maxSingle) {
      skipped.push({ relPath: item.relPath, size: item.size, reason: 'too-large' });
      continue;
    }
    if (totalBytes + item.size > maxTotal) {
      skipped.push({ relPath: item.relPath, size: item.size, reason: 'budget-exceeded' });
      continue;
    }
    selected.push(item);
    totalBytes += item.size;
  }

  return { selected, skipped, totalBytes };
}

/**
 * SAF 外部目录平铺文件名编码：`docs/周报.docx` → `ws__docs%2F%E5%91%A8%E6%8A%A5.docx`
 * （对 `/` 做 `%2F` 编码，保留可读 ASCII 与中文或标准百分号编码，确保双向无损还原）。
 */
export function encodeSafWorkspaceFileName(relPath: string): string | null {
  const safe = isSafeWorkspaceRelPath(relPath);
  if (!safe) return null;
  const encoded = safe
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('%2F');
  return `${SAF_WORKSPACE_PREFIX}${encoded}`;
}

/** SAF 平铺工作区文件名解码；非法或路径穿越返回 null */
export function decodeSafWorkspaceFileName(fileName: string): string | null {
  if (!fileName.startsWith(SAF_WORKSPACE_PREFIX)) return null;
  const body = fileName.slice(SAF_WORKSPACE_PREFIX.length);
  if (!body) return null;
  try {
    const decoded = decodeURIComponent(body);
    return isSafeWorkspaceRelPath(decoded);
  } catch {
    return null;
  }
}

/** ZIP 内 `workspace/<relPath>` 路径提取与校验 */
export function extractZipWorkspaceRelPath(zipEntryPath: string): string | null {
  const normalized = String(zipEntryPath ?? '').replace(/\\/g, '/');
  if (!normalized.startsWith('workspace/') || normalized.endsWith('/')) return null;
  return isSafeWorkspaceRelPath(normalized.slice('workspace/'.length));
}

/** 文本后缀判定（决定远程 Vault 传输用 utf8 还是 base64） */
const UTF8_EXT_RE = /\.(json|jsonl|txt|md|markdown|csv|tsv|html|htm|svg|xml|yaml|yml|toml|js|ts|tsx|jsx|py|sh|css|sql)$/i;

export function isUtf8WorkspacePath(relPath: string): boolean {
  return UTF8_EXT_RE.test(relPath);
}
