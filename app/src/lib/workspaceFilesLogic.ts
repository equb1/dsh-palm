import type { WorkspaceEntry } from '../protocol';
import { isHtmlFilePath } from './htmlPreview';

export type WorkspaceFileSortMode = 'recent' | 'name';
export type WorkspaceEntryTone = 'blue' | 'green' | 'violet' | 'amber' | 'slate';
export type WorkspaceEntryIcon =
  | 'folder'
  | 'folderOpen'
  | 'upload'
  | 'globe'
  | 'fileText'
  | 'image'
  | 'terminal'
  | 'file';

export interface WorkspaceEntryDisplay {
  icon: WorkspaceEntryIcon;
  tone: WorkspaceEntryTone;
  subtitle: string;
  badge?: string;
  inAppHtml: boolean;
  /** 根目录排序权重：普通与核心成果目录靠前，uploads 等系统收件目录排后 */
  groupRank: number;
}

const SYSTEM_NOISE_NAMES = new Set([
  'node_modules',
  '__pycache__',
  '.git',
  '.dsh',
  '.cache',
  '.venv',
  '.npm',
  '.expo',
  '.pytest_cache',
  '.tmp',
  'lost+found',
]);

const KNOWN_ROOT_DIRS: Record<
  string,
  { subtitle: string; icon: WorkspaceEntryIcon; tone: WorkspaceEntryTone; rank: number }
> = {
  docs: { subtitle: '生成文档与网页', icon: 'fileText', tone: 'blue', rank: 0 },
  images: { subtitle: '生成图片', icon: 'image', tone: 'green', rank: 0 },
  output: { subtitle: '导出产物', icon: 'folderOpen', tone: 'violet', rank: 0 },
  outputs: { subtitle: '导出产物', icon: 'folderOpen', tone: 'violet', rank: 0 },
  uploads: { subtitle: '对话上传附件', icon: 'upload', tone: 'slate', rank: 2 },
};

const DOC_EXT_RE = /\.(docx?|xlsx?|pptx?|pdf|md|markdown|txt|csv|rtf)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp|heic|avif)$/i;
const CODE_EXT_RE = /\.(tsx?|jsx?|py|json|ya?ml|toml|sh|bash|css|scss|sql|xml|go|rs|java|kt|c|cpp|h)$/i;

export function normalizeWorkspaceDirPath(raw: string): string {
  const trimmed = String(raw ?? '').trim().replace(/\\/g, '/');
  if (!trimmed || trimmed === '/') return '/';
  const parts = trimmed.split('/').filter((s) => s.length > 0 && s !== '.');
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.length === 0 ? '/' : `/${resolved.join('/')}`;
}

/** 计算工作区目录的上一级路径；已在根目录 `/` 时返回 `null` */
export function parentWorkspacePath(path: string): string | null {
  const norm = normalizeWorkspaceDirPath(path);
  if (norm === '/') return null;
  const idx = norm.lastIndexOf('/');
  return idx <= 0 ? '/' : norm.slice(0, idx);
}

/** 识别隐藏点文件/目录与常见运行时/构建缓存噪点 */
export function isSystemOrHiddenEntry(name: string): boolean {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('.')) return true;
  return SYSTEM_NOISE_NAMES.has(trimmed.toLowerCase());
}

export function friendlyDirTitle(path: string): string {
  const norm = normalizeWorkspaceDirPath(path);
  if (norm === '/') return '工作区文件';
  const leaf = norm.split('/').filter(Boolean).pop() ?? '工作区文件';
  if (norm === `/${leaf}`) {
    const known = KNOWN_ROOT_DIRS[leaf.toLowerCase()];
    if (known) return `${leaf} · ${known.subtitle}`;
  }
  return leaf;
}

export function classifyWorkspaceEntry(
  entry: WorkspaceEntry,
  currentPath: string,
): WorkspaceEntryDisplay {
  const normPath = normalizeWorkspaceDirPath(currentPath);
  if (entry.kind === 'dir') {
    if (normPath === '/') {
      const known = KNOWN_ROOT_DIRS[entry.name.toLowerCase()];
      if (known) {
        return {
          icon: known.icon,
          tone: known.tone,
          subtitle: known.subtitle,
          inAppHtml: false,
          groupRank: known.rank,
        };
      }
    }
    if (isSystemOrHiddenEntry(entry.name)) {
      return {
        icon: 'folder',
        tone: 'slate',
        subtitle: '系统/缓存目录',
        inAppHtml: false,
        groupRank: 3,
      };
    }
    return {
      icon: 'folder',
      tone: 'blue',
      subtitle: '文件夹',
      inAppHtml: false,
      groupRank: 1,
    };
  }

  if (isHtmlFilePath(entry.name)) {
    return {
      icon: 'globe',
      tone: 'blue',
      subtitle: 'HTML 网页 · 应用内预览',
      badge: 'HTML',
      inAppHtml: true,
      groupRank: 1,
    };
  }
  if (DOC_EXT_RE.test(entry.name)) {
    return {
      icon: 'fileText',
      tone: 'violet',
      subtitle: '文档',
      inAppHtml: false,
      groupRank: 1,
    };
  }
  if (IMAGE_EXT_RE.test(entry.name)) {
    return {
      icon: 'image',
      tone: 'green',
      subtitle: '图片',
      inAppHtml: false,
      groupRank: 1,
    };
  }
  if (CODE_EXT_RE.test(entry.name)) {
    return {
      icon: 'terminal',
      tone: 'amber',
      subtitle: '代码/配置',
      inAppHtml: false,
      groupRank: 1,
    };
  }
  return {
    icon: 'file',
    tone: 'slate',
    subtitle: '文件',
    inAppHtml: false,
    groupRank: 1,
  };
}

export function filterAndSortWorkspaceEntries(
  entries: WorkspaceEntry[],
  options: {
    query: string;
    showSystem: boolean;
    sortMode: WorkspaceFileSortMode;
    currentPath: string;
  },
): { visible: WorkspaceEntry[]; hiddenSystemCount: number } {
  const keyword = options.query.trim().toLowerCase();
  let hiddenSystemCount = 0;
  const filtered: WorkspaceEntry[] = [];

  for (const entry of entries) {
    const isSystem = isSystemOrHiddenEntry(entry.name);
    if (isSystem && !options.showSystem && !keyword) {
      hiddenSystemCount += 1;
      continue;
    }
    if (keyword && !entry.name.toLowerCase().includes(keyword)) {
      continue;
    }
    filtered.push(entry);
  }

  const normPath = normalizeWorkspaceDirPath(options.currentPath);
  filtered.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    if (a.kind === 'dir' && normPath === '/') {
      const rankA = classifyWorkspaceEntry(a, normPath).groupRank;
      const rankB = classifyWorkspaceEntry(b, normPath).groupRank;
      if (rankA !== rankB) return rankA - rankB;
    }
    if (options.sortMode === 'recent') {
      const timeDiff = (b.mtime ?? 0) - (a.mtime ?? 0);
      if (timeDiff !== 0) return timeDiff;
    }
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });

  return { visible: filtered, hiddenSystemCount };
}
