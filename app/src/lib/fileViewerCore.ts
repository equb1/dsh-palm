/**
 * 应用内通用文件查看器纯逻辑核心（零 RN 依赖，Node 可测）。
 *
 * 负责：
 * 1. 按扩展名 / MIME 判定应用内预览类型（Markdown / 代码高亮 / CSV 表格 / 纯文本 / 图片 / HTML / 外部应用）；
 * 2. RFC-4180 容错 CSV/TSV 解析；
 * 3. 全局应用内文件预览器开关总线（供 GeneratedFilesSheet / FilesScreen / MarkdownView / AttachmentChips 统一调用）。
 */

export type InAppFileKind = 'markdown' | 'code' | 'csv' | 'text' | 'image' | 'html' | 'external';

export interface FileViewerClassification {
  kind: InAppFileKind;
  /** 给 syntax.ts 的高亮语言标识 */
  syntaxLang: string;
  /** 面板顶部类型标签 */
  badgeLabel: string;
}

const CODE_EXT_TO_LANG: Record<string, { lang: string; label: string }> = {
  py: { lang: 'py', label: 'Python' },
  ts: { lang: 'js', label: 'TypeScript' },
  tsx: { lang: 'js', label: 'TSX' },
  js: { lang: 'js', label: 'JavaScript' },
  jsx: { lang: 'js', label: 'JSX' },
  mjs: { lang: 'js', label: 'JS' },
  cjs: { lang: 'js', label: 'JS' },
  json: { lang: 'json', label: 'JSON' },
  jsonl: { lang: 'json', label: 'JSONL' },
  sh: { lang: 'sh', label: 'Shell' },
  bash: { lang: 'sh', label: 'Bash' },
  zsh: { lang: 'sh', label: 'Zsh' },
  xml: { lang: 'html', label: 'XML' },
  svg: { lang: 'html', label: 'SVG' },
  css: { lang: 'css', label: 'CSS' },
  scss: { lang: 'css', label: 'SCSS' },
  yaml: { lang: 'yaml', label: 'YAML' },
  yml: { lang: 'yaml', label: 'YAML' },
  toml: { lang: 'toml', label: 'TOML' },
  sql: { lang: 'sql', label: 'SQL' },
  kt: { lang: 'js', label: 'Kotlin' },
  java: { lang: 'js', label: 'Java' },
  go: { lang: 'js', label: 'Go' },
  rs: { lang: 'js', label: 'Rust' },
  c: { lang: 'js', label: 'C' },
  cpp: { lang: 'js', label: 'C++' },
  h: { lang: 'js', label: 'Header' },
  ini: { lang: 'plain', label: 'INI' },
  conf: { lang: 'plain', label: 'Config' },
  env: { lang: 'sh', label: 'ENV' },
};

const TEXT_EXTS = new Set(['txt', 'log', 'text', 'rst', 'gitignore', 'license']);
const MD_EXTS = new Set(['md', 'markdown', 'mdx']);
const CSV_EXTS = new Set(['csv', 'tsv']);
const HTML_EXTS = new Set(['html', 'htm']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);

export function classifyFileForViewer(relPath: string, mime?: string): FileViewerClassification {
  const leaf = String(relPath ?? '').split('/').pop() ?? '';
  const lower = leaf.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 ? lower.slice(dot + 1) : '';
  const lowMime = String(mime ?? '').toLowerCase();

  if (HTML_EXTS.has(ext) || lowMime.includes('text/html')) {
    return { kind: 'html', syntaxLang: 'html', badgeLabel: 'HTML' };
  }
  if (MD_EXTS.has(ext) || lowMime.includes('text/markdown')) {
    return { kind: 'markdown', syntaxLang: 'plain', badgeLabel: 'Markdown' };
  }
  if (CSV_EXTS.has(ext) || lowMime.includes('text/csv') || lowMime.includes('tab-separated')) {
    return { kind: 'csv', syntaxLang: 'plain', badgeLabel: ext === 'tsv' ? 'TSV 表格' : 'CSV 表格' };
  }
  if (IMAGE_EXTS.has(ext) || lowMime.startsWith('image/')) {
    return { kind: 'image', syntaxLang: 'plain', badgeLabel: '图片' };
  }
  const code = CODE_EXT_TO_LANG[ext];
  if (code) {
    return { kind: 'code', syntaxLang: code.lang, badgeLabel: code.label };
  }
  if (
    TEXT_EXTS.has(ext) ||
    lower === 'makefile' ||
    lower === 'dockerfile' ||
    lower === 'readme' ||
    lowMime.startsWith('text/')
  ) {
    return { kind: 'text', syntaxLang: 'plain', badgeLabel: '文本' };
  }
  return { kind: 'external', syntaxLang: 'plain', badgeLabel: ext ? ext.toUpperCase() : '文件' };
}

export interface ParsedCsvTable {
  header: string[];
  rows: string[][];
  truncated: boolean;
  totalRows: number;
}

/** 轻量 RFC-4180 CSV/TSV 解析器（支持引号转义、逗号/制表符与单元格内换行，最大 500 行防卡顿） */
export function parseCsvOrTsv(
  raw: string,
  options: { delimiter?: ',' | '\t'; maxRows?: number } = {},
): ParsedCsvTable {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  const maxRows = options.maxRows ?? 500;
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter: ',' | '\t' =
    options.delimiter ??
    ((firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',');

  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        records.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    return { header: [], rows: [], truncated: false, totalRows: 0 };
  }
  const header = records[0]!;
  const colCount = Math.max(header.length, ...records.slice(0, maxRows + 1).map((r) => r.length));
  const pad = (r: string[]): string[] =>
    r.length >= colCount ? r.slice(0, colCount) : [...r, ...Array(colCount - r.length).fill('')];

  const dataRecords = records.slice(1);
  const truncated = dataRecords.length > maxRows;
  return {
    header: pad(header),
    rows: dataRecords.slice(0, maxRows).map(pad),
    truncated,
    totalRows: dataRecords.length,
  };
}

export interface InAppFileViewerRequest {
  id: string;
  relPath: string;
  fallbackRelPath?: string | null;
  mime?: string;
  title?: string;
}

type ViewerListener = (req: InAppFileViewerRequest | null) => void;
const viewerListeners = new Set<ViewerListener>();
let viewerSeq = 1;
let currentViewerReq: InAppFileViewerRequest | null = null;

function emitViewer(): void {
  for (const fn of viewerListeners) {
    try {
      fn(currentViewerReq);
    } catch {
      // ignore
    }
  }
}

export function getInAppFileViewerRequest(): InAppFileViewerRequest | null {
  return currentViewerReq;
}

export function subscribeInAppFileViewer(listener: ViewerListener): () => void {
  viewerListeners.add(listener);
  return () => {
    viewerListeners.delete(listener);
  };
}

export function openInAppFileViewer(input: {
  relPath: string;
  fallbackRelPath?: string | null;
  mime?: string;
  title?: string;
}): void {
  currentViewerReq = {
    id: `fv-${Date.now()}-${viewerSeq++}`,
    relPath: input.relPath,
    ...(input.fallbackRelPath ? { fallbackRelPath: input.fallbackRelPath } : {}),
    ...(input.mime ? { mime: input.mime } : {}),
    ...(input.title ? { title: input.title } : {}),
  };
  emitViewer();
}

export function closeInAppFileViewer(): void {
  if (!currentViewerReq) return;
  currentViewerReq = null;
  emitViewer();
}
