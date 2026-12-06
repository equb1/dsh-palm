/**
 * 从会话回合里提取“生成的文件”（P0 1.5）。
 *
 * 轻引擎的工具结果是一段中文文本，例如
 *   `已生成 Word 文档 /workspace/docs/会议 纪要 _1 100_.docx（3 个块，2.1 KB）`
 * 完整引擎的同一文件在 `/root/work/...`，工具名/结果格式也不同。
 * 这里同时接受两种物理根，并保留一个“工作区最近文件”兜底入口，避免
 * “工作区明明能看到、生成文件面板却说没有”。
 *
 * 只收 `state=done` 且能完整拿到工作区路径的块：
 *  - 失败 / 被拒的块跳过；
 *  - 结果被截断（detail 以 `…` 结尾且没有 `（` 边界）时跳过；
 *  - 同一路径只留最后一次（模型可能先写废再覆盖）。
 */
import type { Block, Turn, WorkspaceEntry } from '../protocol';
import { mimeForKey } from './filenames';

export type GeneratedFileKind = 'docx' | 'xlsx' | 'pptx' | 'image' | 'html' | 'file';

export interface GeneratedFile {
  /** 工作区相对路径，例如 `docs/会议 纪要 _1 100_.docx` */
  relPath: string;
  /** 文件名（relPath 最后一段） */
  name: string;
  mime: string;
  kind: GeneratedFileKind;
  /** 工作区列表兜底时的修改时间，用于排序 */
  mtime?: number;
  /** 面板打开时校验工作区磁盘，已不存在时标记为 true */
  deleted?: boolean;
}

type ToolBlock = Extract<Block, { kind: 'tool' }>;

interface ResultSpec {
  prefix: string;
  kind: GeneratedFileKind;
  fallbackMime: string;
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const RESULT_SPECS: Record<string, ResultSpec> = {
  create_docx: {
    prefix: '已生成 Word 文档 ',
    kind: 'docx',
    fallbackMime: DOCX_MIME,
  },
  create_xlsx: {
    prefix: '已生成 Excel ',
    kind: 'xlsx',
    fallbackMime: XLSX_MIME,
  },
  create_pptx: {
    prefix: '已生成 PPT ',
    kind: 'pptx',
    fallbackMime: PPTX_MIME,
  },
  generate_image: {
    prefix: '已生成图片 ',
    kind: 'image',
    fallbackMime: 'image/png',
  },
  write_file: {
    prefix: '已写入 ',
    kind: 'file',
    fallbackMime: 'text/plain',
  },
};

const WORKSPACE_ROOTS = ['/root/work/', '/workspace/', 'files/workspace/', 'workspace/'] as const;
const EXTERNAL_URL_RE = /^(https?|mailto|tel|sms|data|blob|javascript|dshpalm):/i;
const FILE_SCHEME_RE = /^(?:file:\/\/localhost(?=\/)|file:\/\/|sandbox:\/\/|sandbox:|dshfile:\/\/|dshfile:)/i;
const TRAILING_EXT_HASH_QUERY_RE = /(\.[A-Za-z0-9]{1,8})[?#].*$/;
const DOC_OR_MEDIA_EXT_RE =
  /\.(docx|doc|xlsx|xls|pptx|ppt|pdf|png|jpe?g|webp|gif|svg|csv|html|htm|zip|mp3|wav|mp4)$/i;
const WORKSPACE_PATH_EXT_RE =
  /\.(docx|doc|xlsx|xls|pptx|ppt|pdf|png|jpe?g|webp|gif|svg|csv|txt|md|json|html|htm|zip|mp3|wav|mp4)$/i;

/**
 * 把轻引擎 `/workspace/...`、完整引擎 `/root/work/...`、原生 files/workspace、
 * `sandbox:` / `file://` URL、URL 编码中文路径以及相对路径统一成工作区 relPath。非法或外链返回 null。
 */
export function normalizeWorkspaceRelPath(input: string): string | null {
  let raw = String(input ?? '').trim();
  if (!raw) return null;
  if (EXTERNAL_URL_RE.test(raw)) return null;
  const schemeMatch = FILE_SCHEME_RE.exec(raw);
  if (schemeMatch) {
    raw = raw.slice(schemeMatch[0].length);
    const hashOrQuery = raw.search(/[?#]/);
    if (hashOrQuery >= 0) raw = raw.slice(0, hashOrQuery);
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return null;
    }
  } else {
    // 无协议前缀时仅剥离紧跟在扩展名后面的 #anchor / ?query（如 foo.md#intro），
    // 不误伤文件名本身含 `#` 的合法路径（如 `docs/报销 单 #2 50%.xlsx`）。
    raw = raw.replace(TRAILING_EXT_HASH_QUERY_RE, '$1');
    if (/%[0-9A-Fa-f]{2}/.test(raw)) {
      try {
        raw = decodeURIComponent(raw);
      } catch {
        // 普通文件名含 `%` 时保留原文
      }
    }
  }
  raw = raw.replace(/\\/g, '/');
  // 去掉首尾引号/反引号/中文括号等包裹
  raw = raw.replace(/^[`'"“”‘’（(【\[]+/u, '').replace(/[`'"“”‘’）)】\]]+$/u, '');
  const root = WORKSPACE_ROOTS.find((prefix) => raw.startsWith(prefix));
  if (root) raw = raw.slice(root.length);
  else {
    const filesWsIdx = raw.indexOf('/files/workspace/');
    if (filesWsIdx >= 0) raw = raw.slice(filesWsIdx + '/files/workspace/'.length);
    else if (raw.startsWith('/')) return null;
    else raw = raw.replace(/^\/+/, '');
  }
  raw = raw.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!raw) return null;
  const segments = raw.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
}

/**
 * 识别正文行内代码（如 `` `docs/在职仲裁方案与取舍.docx` ``）是否为工作区产物文件引用。
 */
export function looksLikeWorkspaceFileRef(input: string): string | null {
  const trimmed = String(input ?? '').trim();
  if (!trimmed || trimmed.length > 220 || /[\r\n]/.test(trimmed)) return null;
  const relPath = normalizeWorkspaceRelPath(trimmed);
  if (!relPath) return null;
  if (relPath.includes('/')) {
    return WORKSPACE_PATH_EXT_RE.test(relPath) ? relPath : null;
  }
  return DOC_OR_MEDIA_EXT_RE.test(relPath) ? relPath : null;
}

/** UI 上显示当前引擎的物理工作区根 */
export function workspaceRootLabel(engine: 'light' | 'full'): string {
  return engine === 'full' ? '/root/work' : '/workspace';
}

function extensionOf(name: string): string {
  const leaf = name.split('/').pop() ?? name;
  const dot = leaf.lastIndexOf('.');
  return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '';
}

function kindFor(ext: string): GeneratedFileKind {
  if (ext === 'docx') return 'docx';
  if (ext === 'xlsx') return 'xlsx';
  if (ext === 'pptx') return 'pptx';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'bmp', 'avif'].includes(ext)) return 'image';
  return 'file';
}

function fallbackMimeFor(kind: GeneratedFileKind): string {
  switch (kind) {
    case 'docx':
      return DOCX_MIME;
    case 'xlsx':
      return XLSX_MIME;
    case 'pptx':
      return PPTX_MIME;
    case 'html':
      return 'text/html';
    case 'image':
      return 'image/png';
    default:
      return 'application/octet-stream';
  }
}

/** relPath → 面板条目；供工具结果解析和工作区列表兜底共用 */
export function generatedFileFromRelPath(
  input: string,
  options: { kind?: GeneratedFileKind; mtime?: number } = {},
): GeneratedFile | null {
  const relPath = normalizeWorkspaceRelPath(input);
  if (!relPath) return null;
  const name = relPath.split('/').pop() ?? relPath;
  const ext = extensionOf(name);
  const kind = options.kind ?? kindFor(ext);
  const mime = (ext ? mimeForKey(ext) : '') || fallbackMimeFor(kind);
  return {
    relPath,
    name,
    mime,
    kind,
    ...(typeof options.mtime === 'number' ? { mtime: options.mtime } : {}),
  };
}

function parseSandboxPath(detail: string, spec: ResultSpec): string | null {
  if (!detail.startsWith(spec.prefix)) return null;
  const rest = detail.slice(spec.prefix.length);
  const boundary = rest.indexOf('（');
  // 结果被 clip 到 200 字且没截到 `（`：路径可能不完整，宁可跳过
  if (boundary < 0 && detail.endsWith('…')) return null;
  const raw = (boundary >= 0 ? rest.slice(0, boundary) : rest).trim();
  return normalizeWorkspaceRelPath(raw);
}

/** 完整引擎/兼容工具：从 detail/summary 里抓绝对工作区路径 */
const WORKSPACE_PATH_RE =
  /(?:\/root\/work|\/workspace)\/[^\n\r（）()]*?\.(?:docx|xlsx|pptx|pdf|png|jpe?g|webp|gif|heic|bmp|avif|md|markdown|txt|csv|json|zip|html|svg|ts|tsx|js|jsx|py|sh|yaml|yml|toml|xml|sql|css|scss|java|kt|go|rs|c|cpp|h)\b/giu;

function collectPathsFromText(text: string | undefined): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const match of text.matchAll(WORKSPACE_PATH_RE)) {
    const relPath = normalizeWorkspaceRelPath(match[0]);
    if (relPath) found.push(relPath);
  }
  return found;
}

/** 哪些工具名值得做通用路径提取（bash 不在这里，避免把普通输出误判成文件） */
const GENERIC_FILE_TOOLS =
  /(?:write|edit|patch|create|generate|save|export|present|deliver|docx|xlsx|pptx|image)/iu;

/** 扫描回合里的工具块，返回去重后的生成文件（按首次出现顺序） */
export function collectGeneratedFiles(turns: Turn[]): GeneratedFile[] {
  const found = new Map<string, GeneratedFile>();
  const add = (file: GeneratedFile | null): void => {
    if (file) found.set(file.relPath, file);
  };

  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind !== 'tool') continue;
      if (block.state !== 'done') continue;
      const detail = block.detail ?? '';
      if (!detail && !block.summary) continue;
      if (detail.startsWith('[错误]') || detail.startsWith('[已拒绝]')) continue;

      const spec = RESULT_SPECS[block.name];
      if (spec) {
        const relPath = parseSandboxPath(detail, spec);
        if (relPath) add(generatedFileFromRelPath(relPath, { kind: spec.kind }));
        // 已知工具也可能被完整引擎改写结果格式，继续走通用路径提取
      }

      if (!GENERIC_FILE_TOOLS.test(block.name)) continue;
      for (const text of [detail, block.summary]) {
        for (const relPath of collectPathsFromText(text)) add(generatedFileFromRelPath(relPath));
      }
    }
  }
  return [...found.values()];
}

/**
 * 工作区列表兜底：工具结果解析不到时，把最近文件给用户看到。
 * entries 来自 `fs.list`；path 是接口返回的工作区绝对路径（/、/docs...）。
 */
export function generatedFilesFromWorkspace(
  path: string,
  entries: WorkspaceEntry[],
  limit = 30,
): GeneratedFile[] {
  const base = path && path !== '/' ? path.replace(/^\/+|\/+$/g, '') : '';
  const files: GeneratedFile[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'file') continue;
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    const file = generatedFileFromRelPath(relPath, { mtime: entry.mtime });
    if (file) files.push(file);
  }
  files.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0));
  return files.slice(0, limit);
}

/** 面板上的类型标签 */
export function generatedFileLabel(kind: GeneratedFileKind): string {
  switch (kind) {
    case 'docx':
      return 'Word';
    case 'xlsx':
      return 'Excel';
    case 'pptx':
      return 'PPT';
    case 'html':
      return 'HTML';
    case 'image':
      return '图片';
    case 'file':
      return '文件';
  }
}
