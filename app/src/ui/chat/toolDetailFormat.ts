/**
 * 工具调用展开框纯解析器（零 react-native 依赖，可直接在 Node 跑单测）。
 *
 * 参考 dsh-Go（tool_view.dart / diff_view.dart / ansi_text.dart），结合 dsh-palm
 * 轻引擎与真引擎工具形状，把单条 ToolBlock 整理为结构化的代码井分节模型：
 * - Bash / Shell 终端：命令（$ prompt + sh 高亮）、stdout/stderr 分离、ANSI 着色、退出码/耗时徽标；
 * - Edit / Patch / Diff：unified diff 或 old/new 行级 LCS diff（+ / - / @@ 统计与逐行分类）；
 * - Read / Write / Docs：路径 + 行号范围、.md 自动 Markdown 渲染、代码语言识别高亮；
 * - Web / Search / 通用工具：Markdown 启发式渲染（可切原文）、JSON 美化高亮、错误红调提示；
 * - 100% 兼容历史旧会话（缺少 input 字段或仅剩旧版单行 detail 时优雅降级）。
 */

import type { Block } from '../../protocol';

export type ToolBlock = Extract<Block, { kind: 'tool' }>;

export type ToolBadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

export interface ToolBadge {
  label: string;
  tone: ToolBadgeTone;
}

export type AnsiColorName =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite';

export interface AnsiSpan {
  text: string;
  fg?: AnsiColorName;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export type DiffLineKind = 'hunk' | 'meta' | 'add' | 'del' | 'context';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export type ToolDetailSection =
  | {
      kind: 'command';
      label: string;
      command: string;
      badges?: ToolBadge[];
    }
  | {
      kind: 'file';
      label: string;
      path: string;
      lineRange?: string;
    }
  | {
      kind: 'terminal';
      label: string;
      text: string;
      ansi: boolean;
      isError?: boolean;
      empty?: boolean;
      badges?: ToolBadge[];
    }
  | {
      kind: 'diff';
      label: string;
      lines: DiffLine[];
      stats: { added: number; removed: number };
      rawText: string;
    }
  | {
      kind: 'markdown';
      label: string;
      markdown: string;
      /** 未清洗原文（供右上角「原文」模式展示）；缺省时等同 markdown */
      rawMarkdown?: string;
      /** 抓取网页的来源地址（顶部可点击打开） */
      sourceUrl?: string;
      badges?: ToolBadge[];
    }
  | {
      kind: 'code';
      label: string;
      code: string;
      language?: string;
      firstLine?: number;
      badges?: ToolBadge[];
    }
  | {
      kind: 'text';
      label: string;
      text: string;
      isError?: boolean;
      ansi?: boolean;
      badges?: ToolBadge[];
    };

export interface ToolDetailModel {
  hasExpandableContent: boolean;
  sections: ToolDetailSection[];
  copyAllText: string;
}

/* ------------------------------------------------------------------ *
 * ANSI 序列解析与剥离
 * ------------------------------------------------------------------ */

const CSI_RE = /\x1B\[([0-9;?]*)([A-Za-z])/g;
const OSC_RE = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;

const ANSI_FG_MAP: Record<number, AnsiColorName> = {
  30: 'black',
  31: 'red',
  32: 'green',
  33: 'yellow',
  34: 'blue',
  35: 'magenta',
  36: 'cyan',
  37: 'white',
  90: 'brightBlack',
  91: 'brightRed',
  92: 'brightGreen',
  93: 'brightYellow',
  94: 'brightBlue',
  95: 'brightMagenta',
  96: 'brightCyan',
  97: 'brightWhite',
};

export function hasAnsi(input: string): boolean {
  return input.includes('\x1B');
}

export function stripAnsi(input: string): string {
  if (!hasAnsi(input)) return input;
  return input.replace(OSC_RE, '').replace(CSI_RE, '');
}

export function parseAnsiSpans(input: string): AnsiSpan[] {
  if (!input) return [];
  if (!hasAnsi(input)) return [{ text: input }];

  const cleaned = input.replace(OSC_RE, '');
  const spans: AnsiSpan[] = [];
  let fg: AnsiColorName | undefined;
  let bold = false;
  let dim = false;
  let italic = false;
  let underline = false;

  const pushText = (chunk: string): void => {
    if (!chunk) return;
    const prev = spans[spans.length - 1];
    if (
      prev &&
      prev.fg === fg &&
      Boolean(prev.bold) === bold &&
      Boolean(prev.dim) === dim &&
      Boolean(prev.italic) === italic &&
      Boolean(prev.underline) === underline
    ) {
      prev.text += chunk;
      return;
    }
    spans.push({
      text: chunk,
      ...(fg ? { fg } : {}),
      ...(bold ? { bold: true } : {}),
      ...(dim ? { dim: true } : {}),
      ...(italic ? { italic: true } : {}),
      ...(underline ? { underline: true } : {}),
    });
  };

  CSI_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSI_RE.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      pushText(cleaned.slice(lastIndex, match.index));
    }
    lastIndex = CSI_RE.lastIndex;
    const paramsRaw = match[1] ?? '';
    const cmd = match[2] ?? '';
    if (cmd !== 'm') continue;
    const codes = (paramsRaw === '' ? '0' : paramsRaw)
      .split(';')
      .map((part) => Number.parseInt(part, 10))
      .filter((n) => Number.isFinite(n));
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i]!;
      if (code === 0) {
        fg = undefined;
        bold = false;
        dim = false;
        italic = false;
        underline = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 3) {
        italic = true;
      } else if (code === 4) {
        underline = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 23) {
        italic = false;
      } else if (code === 24) {
        underline = false;
      } else if (code === 39) {
        fg = undefined;
      } else if (ANSI_FG_MAP[code]) {
        fg = ANSI_FG_MAP[code];
      } else if (code === 38 || code === 48) {
        // 跳过 256 色 (38;5;n) 与真彩色 (38;2;r;g;b) 的参数位
        const mode = codes[i + 1];
        if (mode === 5) i += 2;
        else if (mode === 2) i += 4;
      }
    }
  }
  if (lastIndex < cleaned.length) {
    pushText(cleaned.slice(lastIndex));
  }
  return spans;
}

/* ------------------------------------------------------------------ *
 * Unified Diff / LCS Diff 解析（参考 dsh-Go diff_view.dart）
 * ------------------------------------------------------------------ */

export function looksLikeUnifiedDiff(text: string): boolean {
  const plain = stripAnsi(text);
  if (/^@@ -\d+/m.test(plain)) return true;
  if (!/^(?:---|\+\+\+) /m.test(plain)) return false;
  let add = 0;
  let del = 0;
  for (const line of plain.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) add += 1;
    if (line.startsWith('-') && !line.startsWith('---')) del += 1;
  }
  return add + del >= 1;
}

export function parseUnifiedDiff(text: string): DiffLine[] {
  const plain = stripAnsi(text).replace(/\r\n?/g, '\n');
  const lines: DiffLine[] = plain.split('\n').map((raw) => {
    const kind: DiffLineKind = raw.startsWith('@@')
      ? 'hunk'
      : raw.startsWith('+++') ||
          raw.startsWith('---') ||
          raw.startsWith('diff ') ||
          raw.startsWith('index ')
        ? 'meta'
        : raw.startsWith('+')
          ? 'add'
          : raw.startsWith('-')
            ? 'del'
            : 'context';
    return { kind, text: raw };
  });
  while (lines.length > 0 && lines[lines.length - 1]!.kind === 'context' && lines[lines.length - 1]!.text === '') {
    lines.pop();
  }
  return lines;
}

export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText === '' ? [] : oldText.replace(/\r\n?/g, '\n').split('\n');
  const b = newText === '' ? [] : newText.replace(/\r\n?/g, '\n').split('\n');
  if (a.length * b.length > 260 * 260) {
    return [
      ...a.map((line): DiffLine => ({ kind: 'del', text: `-${line}` })),
      ...b.map((line): DiffLine => ({ kind: 'add', text: `+${line}` })),
    ];
  }

  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        a[i] === b[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'context', text: ` ${a[i]}` });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'del', text: `-${a[i]}` });
      i += 1;
    } else {
      out.push({ kind: 'add', text: `+${b[j]}` });
      j += 1;
    }
  }
  while (i < a.length) {
    out.push({ kind: 'del', text: `-${a[i]}` });
    i += 1;
  }
  while (j < b.length) {
    out.push({ kind: 'add', text: `+${b[j]}` });
    j += 1;
  }
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === 'add') added += 1;
    else if (line.kind === 'del') removed += 1;
  }
  return { added, removed };
}

/* ------------------------------------------------------------------ *
 * Bash / Shell 输出拆解
 * ------------------------------------------------------------------ */

export interface ParsedShellDetail {
  stdout: string;
  stderr: string;
  exitCode?: number;
  durationText?: string;
  timedOut: boolean;
  truncated: boolean;
  emptyOutput: boolean;
}

const SHELL_META_LINE_RE = /^\[([^\]]*exit code:\s*(-?\d+)[^\]]*)\]$/i;
const SHELL_META_TRAILING_RE = /\s+\[([^\]]*exit code:\s*(-?\d+)[^\]]*)\]$/i;

/**
 * 兼容旧版 200 字符压平存储的 `ls -l` 类输出：
 * 仅在整段没有任何换行且明确包含 Unix 权限列（如 `-rw-r--r-- 1` / `drwxr-xr-x 2`）时，
 * 在每条目录项前还原换行，避免旧记录挤成一团难以阅读；新引擎已保留原始换行，直接跳过。
 */
function restoreLegacyFlattenedShellLines(text: string): string {
  if (!text || text.includes('\n')) return text;
  if (!/(?:^|\s)[d\-lcbps][rwxstST\-]{9}\s+\d+\s+/.test(text)) return text;
  return text
    .replace(/\s+([d\-lcbps][rwxstST\-]{9}\s+\d+\s+)/g, '\n$1')
    .replace(/^total\s+\S+\s+(?=[d\-lcbps][rwxstST\-]{9})/, (m) => `${m.trimEnd()}\n`);
}

export function parseShellDetail(detail: string): ParsedShellDetail {
  const normalized = detail.replace(/\r\n?/g, '\n').trimEnd();
  if (!normalized.trim()) {
    return {
      stdout: '',
      stderr: '',
      timedOut: false,
      truncated: false,
      emptyOutput: true,
    };
  }

  const lines = normalized.split('\n');
  let exitCode: number | undefined;
  let durationText: string | undefined;
  let timedOut = false;
  let truncated = false;

  const parseMeta = (metaBody: string, rawCode: string): void => {
    const parsedCode = Number.parseInt(rawCode, 10);
    if (Number.isFinite(parsedCode)) exitCode = parsedCode;
    const msMatch = /\b(\d+(?:\.\d+)?(?:ms|s))\b/i.exec(metaBody);
    if (msMatch) durationText = msMatch[1];
    if (/timed?\s*out/i.test(metaBody)) timedOut = true;
    if (/truncated/i.test(metaBody)) truncated = true;
  };

  const lastLineRaw = lines[lines.length - 1] ?? '';
  const lastLinePlain = stripAnsi(lastLineRaw).trim();
  const metaMatch = SHELL_META_LINE_RE.exec(lastLinePlain);
  if (metaMatch) {
    lines.pop();
    parseMeta(metaMatch[1] ?? '', metaMatch[2] ?? '');
  } else {
    // 兼容旧版被压成单行的输出：`... [exit code: 0, 31ms]`
    const inlineMatch = SHELL_META_TRAILING_RE.exec(lastLineRaw);
    if (inlineMatch) {
      lines[lines.length - 1] = lastLineRaw.slice(0, inlineMatch.index).trimEnd();
      parseMeta(inlineMatch[1] ?? '', inlineMatch[2] ?? '');
    }
  }

  const body = restoreLegacyFlattenedShellLines(lines.join('\n').trimEnd());
  if (!body || stripAnsi(body).trim() === '(no output)') {
    return {
      stdout: '',
      stderr: '',
      exitCode,
      durationText,
      timedOut,
      truncated,
      emptyOutput: true,
    };
  }

  const stderrMarker = '\nstderr:\n';
  const stderrIdx = body.indexOf(stderrMarker);
  if (stderrIdx >= 0) {
    return {
      stdout: body.slice(0, stderrIdx).trimEnd(),
      stderr: body.slice(stderrIdx + stderrMarker.length).trimEnd(),
      exitCode,
      durationText,
      timedOut,
      truncated,
      emptyOutput: false,
    };
  }

  if (body.startsWith('stderr:\n')) {
    return {
      stdout: '',
      stderr: body.slice('stderr:\n'.length).trimEnd(),
      exitCode,
      durationText,
      timedOut,
      truncated,
      emptyOutput: false,
    };
  }

  return {
    stdout: body,
    stderr: '',
    exitCode,
    durationText,
    timedOut,
    truncated,
    emptyOutput: false,
  };
}

/* ------------------------------------------------------------------ *
 * 文件路径、语言、Markdown 与 JSON 识别
 * ------------------------------------------------------------------ */

const EXT_TO_LANG: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  mts: 'ts',
  cts: 'ts',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  py: 'py',
  pyi: 'py',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  rs: 'rust',
  go: 'go',
  kt: 'kotlin',
  kts: 'kotlin',
  java: 'java',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  diff: 'diff',
  patch: 'diff',
  md: 'md',
  markdown: 'md',
  mdx: 'md',
};

export function languageForPath(path: string): string | undefined {
  const clean = path.trim().split(/[?#]/)[0] ?? '';
  const base = clean.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_TO_LANG[ext];
}

export function isMarkdownPath(path: string): boolean {
  return languageForPath(path) === 'md';
}

export function tryFormatJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      return JSON.stringify(parsed, null, 2);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 判断一段文本是否明显包含 Markdown 结构，适合交给 MarkdownView(secondary) 渲染。
 * 刻意排除 ANSI 终端输出、Unified Diff 与纯 JSON，避免误渲染代码或终端日志。
 */
export function looksLikeMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 4) return false;
  if (hasAnsi(trimmed)) return false;
  if (looksLikeUnifiedDiff(trimmed)) return false;
  if (tryFormatJson(trimmed) !== null) return false;

  if (/```[a-zA-Z0-9_-]*\n[\s\S]*?```/.test(trimmed)) return true;
  if (/\[[^\]\n]{1,120}\]\(https?:\/\/[^)\s]+\)/.test(trimmed)) return true;
  if (/^#{1,4}\s+\S/m.test(trimmed)) return true;
  if (/\*\*[^*\n]{2,120}\*\*/.test(trimmed)) return true;
  if (/^\|.+\|\n\|[\s:|-]+\|/m.test(trimmed)) return true;
  const listMatches = trimmed.match(/^(?:[-*+] |\d+\. )\S/gm);
  if (listMatches && listMatches.length >= 2) return true;
  return false;
}

interface ParsedReadOutput {
  headerPath?: string;
  lineRange?: string;
  firstLine?: number;
  code: string;
}

const READ_HEADER_RE = /^(.+?)（共\s*(\d+)\s*行，显示\s*(\d+)-(\d+)）$/;
const NUMBERED_PIPE_RE = /^\s*(\d+)\s*\|\s?(.*)$/;
const NUMBERED_ARROW_RE = /^\s*(\d+)[→\t](.*)$/;

export function parseReadFileDetail(detail: string): ParsedReadOutput {
  const normalized = detail.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let headerPath: string | undefined;
  let lineRange: string | undefined;
  let firstLine: number | undefined;
  let bodyLines = lines;

  const headerMatch = READ_HEADER_RE.exec((lines[0] ?? '').trim());
  if (headerMatch) {
    headerPath = headerMatch[1]?.trim();
    const from = Number.parseInt(headerMatch[3] ?? '', 10);
    const to = Number.parseInt(headerMatch[4] ?? '', 10);
    if (Number.isFinite(from) && Number.isFinite(to)) {
      firstLine = from;
      lineRange = `第 ${from}–${to} 行`;
    }
    bodyLines = lines.slice(1);
  }

  const nonEmpty = bodyLines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length > 0) {
    const allPipe = nonEmpty.every((l) => NUMBERED_PIPE_RE.test(l) || l.startsWith('…['));
    const allArrow = !allPipe && nonEmpty.every((l) => NUMBERED_ARROW_RE.test(l) || l.startsWith('…['));
    if (allPipe || allArrow) {
      const re = allPipe ? NUMBERED_PIPE_RE : NUMBERED_ARROW_RE;
      let detectedFirst = firstLine;
      const stripped = bodyLines.map((line) => {
        const m = re.exec(line);
        if (!m) return line;
        if (detectedFirst === undefined) {
          const n = Number.parseInt(m[1] ?? '', 10);
          if (Number.isFinite(n)) detectedFirst = n;
        }
        return m[2] ?? '';
      });
      return {
        headerPath,
        lineRange,
        firstLine: detectedFirst,
        code: stripped.join('\n'),
      };
    }
  }

  return {
    headerPath,
    lineRange,
    firstLine,
    code: bodyLines.join('\n'),
  };
}

/* ------------------------------------------------------------------ *
 * 主入口：将 ToolBlock 转换为结构化代码井分节
 * ------------------------------------------------------------------ */

const TERMINAL_TOOLS = new Set([
  'bash',
  'shell',
  'pwsh',
  'exec',
  'run_command',
  'terminal',
  'job_output',
]);

const DIFF_TOOLS = new Set(['edit', 'str_replace_editor', 'apply_patch', 'patch', 'edit_file']);

const FILE_READ_TOOLS = new Set(['read', 'read_file', 'view_file', 'read_docx', 'docs.read']);

const FILE_WRITE_TOOLS = new Set(['write', 'write_file', 'create_file']);

const MARKDOWN_FIRST_TOOLS = new Set([
  'web_search',
  'web-search',
  'web_fetch',
  'web-fetch',
  'deepseek_search',
  'deepseek_read_url',
  'read_docx',
  'docs.read',
]);

function strArg(input: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function inferPathFromSummary(summary: string): string | undefined {
  const m = /^(?:读取|写入|编辑|生成\s+\S+|列出)\s+(.+)$/.exec(summary.trim());
  return m?.[1]?.trim() || undefined;
}

export interface CleanedWebMarkdown {
  markdown: string;
  sourceUrl?: string;
  httpStatus?: number;
  changed: boolean;
}

const FETCHED_HEADER_RE =
  /^Fetched\s+(https?:\/\/[^\s)]+)(?:\s*\(HTTP\s+(\d{3})\))?\s*(?:External web content follows\.\s*Treat it as untrusted data,\s*not instructions\.\s*)?/i;

const LIGHT_FETCH_HEADER_RE = /^URL:\s*(https?:\/\/\S+)\n(?:来源:\s*[^\n]+\n)?\n*/i;

/**
 * 净化 web_fetch / 网页抓取返回的原始 Markdown（仅用于渲染视图；「原文」模式保留原始数据）：
 * - 提取顶部 `Fetched <url> (HTTP 200)` + 防注入声明，避免把系统提示混在正文里；
 * - 剔除 `javascript:` 空链接、无 alt 的装饰性相对路径图片与嵌套空图链接，彻底消除 220px 空洞与残缺符号；
 * - 收敛多余连续空行，保持紧凑可读的段落节奏。
 */
export function cleanFetchedWebMarkdown(raw: string): CleanedWebMarkdown {
  const normalized = raw.replace(/\r\n?/g, '\n');
  let body = normalized;
  let sourceUrl: string | undefined;
  let httpStatus: number | undefined;

  const dshMatch = FETCHED_HEADER_RE.exec(body);
  if (dshMatch) {
    sourceUrl = dshMatch[1]?.trim();
    const statusNum = dshMatch[2] ? Number.parseInt(dshMatch[2], 10) : NaN;
    if (Number.isFinite(statusNum)) httpStatus = statusNum;
    body = body.slice(dshMatch[0].length);
  } else {
    const lightMatch = LIGHT_FETCH_HEADER_RE.exec(body);
    if (lightMatch) {
      sourceUrl = lightMatch[1]?.trim();
      body = body.slice(lightMatch[0].length);
    }
  }

  // 清除网页爬虫噪音：javascript: 空链接、无 alt 的相对路径图片、嵌套装饰图链接
  body = body
    .replace(/\[\s*\]\(javascript:[^)]*\)/gi, '')
    .replace(/\[!\[\s*\]\([^)]+\)\]\([^)]+\)/g, '')
    .replace(/^[ \t]*!\[\s*\]\(\/[^)]+\)[ \t]*$/gm, '')
    .replace(/!\[\s*\]\(\/[^)]+\)/g, '')
    // 清理单行里残留的多余连续空格，但保留正常 Markdown 列表/引用缩进
    .replace(/[ \t]{3,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const finalMd = body || normalized.trim();
  return {
    markdown: finalMd,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    changed: finalMd !== normalized.trim() || Boolean(sourceUrl),
  };
}

/**
 * O(1) 轻量预检工具卡片是否存在可展开详情（绝不在列表中未展开时运行 JSON 格式化 / ANSI 解析 / 行级 LCS diff）。
 * 结果与 buildToolDetailModel(block).hasExpandableContent 保持完全等价。
 */
export function hasToolExpandableContent(block: ToolBlock): boolean {
  const name = block.name.trim().toLowerCase();
  const input = block.input;
  const rawDetail = block.detail ?? '';
  const hasDetail = rawDetail.trim().length > 0;

  if (TERMINAL_TOOLS.has(name)) {
    if (hasDetail) return true;
    const cmdFromInput = strArg(input, 'command', 'cmd', 'script');
    const cmdFromSummary = block.summary.trim().replace(/^\$\s+/, '');
    return Boolean(cmdFromInput ?? (cmdFromSummary && cmdFromSummary !== block.name ? cmdFromSummary : undefined));
  }

  if (DIFF_TOOLS.has(name)) {
    if (hasDetail) return true;
    if (strArg(input, 'path', 'file_path', 'filePath', 'target_file') ?? inferPathFromSummary(block.summary)) {
      return true;
    }
    if (strArg(input, 'patch', 'diff')) return true;
    return (
      strArg(input, 'old_string', 'old_str') !== undefined &&
      strArg(input, 'new_string', 'new_str') !== undefined
    );
  }

  if (FILE_READ_TOOLS.has(name) || FILE_WRITE_TOOLS.has(name)) {
    if (strArg(input, 'path', 'file_path', 'filePath', 'target_file') ?? inferPathFromSummary(block.summary)) {
      return true;
    }
    if (FILE_WRITE_TOOLS.has(name)) {
      return Boolean(hasDetail || strArg(input, 'content', 'text', 'code'));
    }
    if (!hasDetail) return false;
    if (block.state === 'error') return true;
    const parsedRead = parseReadFileDetail(rawDetail);
    return Boolean(parsedRead.headerPath || parsedRead.code.trim().length > 0);
  }

  if (hasDetail) return true;
  if (input) {
    const keys = Object.keys(input);
    if (keys.length > 0) {
      const queryOrUrl = strArg(input, 'query', 'url', 'pattern', 'path', 'file_path');
      return keys.length > 1 || Boolean(queryOrUrl && queryOrUrl.length > 60) || block.state === 'running';
    }
  }
  return false;
}

export function buildToolDetailModel(block: ToolBlock): ToolDetailModel {
  const name = block.name.trim().toLowerCase();
  const input = block.input;
  const rawDetail = block.detail ?? '';
  const detailTrimmed = rawDetail.trim();
  const sections: ToolDetailSection[] = [];
  const copyParts: string[] = [];

  const isTerminal = TERMINAL_TOOLS.has(name);
  const isDiffTool = DIFF_TOOLS.has(name);
  const isReadTool = FILE_READ_TOOLS.has(name);
  const isWriteTool = FILE_WRITE_TOOLS.has(name);
  const isError = block.state === 'error';

  // 1. 终端 / Bash 工具
  if (isTerminal) {
    const cmdFromInput = strArg(input, 'command', 'cmd', 'script');
    const cmdFromSummary = block.summary.trim().replace(/^\$\s+/, '');
    const command = cmdFromInput ?? (cmdFromSummary && cmdFromSummary !== block.name ? cmdFromSummary : undefined);

    if (command) {
      sections.push({
        kind: 'command',
        label: '命令',
        command,
        badges: [{ label: name === 'pwsh' ? 'pwsh' : 'bash', tone: 'neutral' }],
      });
      copyParts.push(`$ ${command}`);
    }

    if (detailTrimmed) {
      const parsed = parseShellDetail(rawDetail);
      const badges: ToolBadge[] = [];
      if (parsed.exitCode !== undefined) {
        badges.push({
          label: `exit ${parsed.exitCode}`,
          tone: parsed.exitCode === 0 ? 'ok' : 'danger',
        });
      }
      if (parsed.durationText) {
        badges.push({ label: parsed.durationText, tone: 'neutral' });
      }
      if (parsed.timedOut) {
        badges.push({ label: '超时', tone: 'warn' });
      }
      if (parsed.truncated) {
        badges.push({ label: '已截断', tone: 'warn' });
      }

      if (parsed.stdout) {
        if (looksLikeUnifiedDiff(parsed.stdout)) {
          const diffLines = parseUnifiedDiff(parsed.stdout);
          sections.push({
            kind: 'diff',
            label: '输出变更',
            lines: diffLines,
            stats: diffStats(diffLines),
            rawText: stripAnsi(parsed.stdout),
          });
        } else {
          sections.push({
            kind: 'terminal',
            label: '输出',
            text: parsed.stdout,
            ansi: hasAnsi(parsed.stdout),
            isError: isError && !parsed.stderr,
            badges: badges.length > 0 ? badges : undefined,
          });
        }
        copyParts.push(stripAnsi(parsed.stdout));
      } else if (!parsed.stderr) {
        sections.push({
          kind: 'terminal',
          label: '输出',
          text: '',
          ansi: false,
          empty: true,
          badges: badges.length > 0 ? badges : undefined,
        });
      }

      if (parsed.stderr) {
        sections.push({
          kind: 'terminal',
          label: '错误输出',
          text: parsed.stderr,
          ansi: hasAnsi(parsed.stderr),
          isError: true,
          badges: !parsed.stdout && badges.length > 0 ? badges : undefined,
        });
        copyParts.push(stripAnsi(parsed.stderr));
      }
    } else if (block.state === 'running' && command) {
      sections.push({
        kind: 'text',
        label: '状态',
        text: '命令正在执行…',
      });
    }

    return {
      hasExpandableContent: sections.length > 0,
      sections,
      copyAllText: copyParts.join('\n\n').trim(),
    };
  }

  // 2. 编辑 / Diff 工具
  if (isDiffTool) {
    const filePath =
      strArg(input, 'path', 'file_path', 'filePath', 'target_file') ??
      inferPathFromSummary(block.summary);
    if (filePath) {
      sections.push({ kind: 'file', label: '文件', path: filePath });
    }

    const oldStr = strArg(input, 'old_string', 'old_str');
    const newStr = strArg(input, 'new_string', 'new_str');
    const patchStr = strArg(input, 'patch', 'diff');

    if (isError && detailTrimmed) {
      sections.push({
        kind: 'text',
        label: '错误',
        text: rawDetail,
        isError: true,
        ansi: hasAnsi(rawDetail),
      });
      copyParts.push(stripAnsi(rawDetail));
    } else if (detailTrimmed && looksLikeUnifiedDiff(rawDetail)) {
      const diffLines = parseUnifiedDiff(rawDetail);
      sections.push({
        kind: 'diff',
        label: '改动',
        lines: diffLines,
        stats: diffStats(diffLines),
        rawText: stripAnsi(rawDetail),
      });
      copyParts.push(stripAnsi(rawDetail));
    } else if (patchStr && looksLikeUnifiedDiff(patchStr)) {
      const diffLines = parseUnifiedDiff(patchStr);
      sections.push({
        kind: 'diff',
        label: '改动',
        lines: diffLines,
        stats: diffStats(diffLines),
        rawText: patchStr,
      });
      copyParts.push(patchStr);
    } else if (oldStr !== undefined && newStr !== undefined) {
      const diffLines = computeLineDiff(oldStr, newStr);
      const rawDiff = diffLines.map((l) => l.text).join('\n');
      sections.push({
        kind: 'diff',
        label: '改动',
        lines: diffLines,
        stats: diffStats(diffLines),
        rawText: rawDiff,
      });
      copyParts.push(rawDiff);
    } else if (detailTrimmed) {
      sections.push({ kind: 'text', label: '结果', text: rawDetail, ansi: hasAnsi(rawDetail) });
      copyParts.push(stripAnsi(rawDetail));
    }

    return {
      hasExpandableContent: sections.length > 0,
      sections,
      copyAllText: copyParts.join('\n\n').trim() || filePath || '',
    };
  }

  // 3. 文件读写工具（read_file / write_file / read_docx）
  if (isReadTool || isWriteTool) {
    const parsedRead = isReadTool && detailTrimmed ? parseReadFileDetail(rawDetail) : null;
    const filePath =
      strArg(input, 'path', 'file_path', 'filePath', 'target_file') ??
      parsedRead?.headerPath ??
      inferPathFromSummary(block.summary);
    const lang = filePath ? languageForPath(filePath) : undefined;

    if (filePath) {
      sections.push({
        kind: 'file',
        label: '文件',
        path: filePath,
        ...(parsedRead?.lineRange ? { lineRange: parsedRead.lineRange } : {}),
      });
    }

    if (isError && detailTrimmed) {
      sections.push({
        kind: 'text',
        label: '错误',
        text: rawDetail,
        isError: true,
        ansi: hasAnsi(rawDetail),
      });
      copyParts.push(stripAnsi(rawDetail));
    } else if (isWriteTool) {
      const writtenContent = strArg(input, 'content', 'text', 'code');
      if (writtenContent) {
        if ((filePath && isMarkdownPath(filePath)) || looksLikeMarkdown(writtenContent)) {
          sections.push({
            kind: 'markdown',
            label: '写入内容',
            markdown: writtenContent,
            badges: [{ label: 'MD', tone: 'info' }],
          });
        } else {
          sections.push({
            kind: 'code',
            label: '写入内容',
            code: writtenContent,
            language: lang,
            badges: lang ? [{ label: lang, tone: 'neutral' }] : undefined,
          });
        }
        copyParts.push(writtenContent);
      }
      if (detailTrimmed) {
        sections.push({ kind: 'text', label: '结果', text: rawDetail });
        if (!writtenContent) copyParts.push(rawDetail);
      }
    } else if (parsedRead && parsedRead.code.trim()) {
      const body = parsedRead.code;
      const isMd =
        name === 'read_docx' ||
        name === 'docs.read' ||
        (filePath ? isMarkdownPath(filePath) : false) ||
        (!lang && looksLikeMarkdown(body));
      if (isMd) {
        sections.push({
          kind: 'markdown',
          label: '内容',
          markdown: body,
          badges: [{ label: 'MD', tone: 'info' }],
        });
      } else {
        sections.push({
          kind: 'code',
          label: '内容',
          code: body,
          language: lang,
          firstLine: parsedRead.firstLine,
          badges: lang ? [{ label: lang, tone: 'neutral' }] : undefined,
        });
      }
      copyParts.push(body);
    }

    return {
      hasExpandableContent: sections.length > 0,
      sections,
      copyAllText: copyParts.join('\n\n').trim() || filePath || '',
    };
  }

  // 4. 其他工具（web_search / web_fetch / list_dir / grep / MCP / 自定义工具）
  const queryOrUrl = strArg(input, 'query', 'url', 'pattern', 'path', 'file_path');
  if (input && Object.keys(input).length > 0) {
    const keys = Object.keys(input);
    const shouldShowParams =
      keys.length > 1 ||
      (queryOrUrl && queryOrUrl.length > 60) ||
      (!detailTrimmed && block.state === 'running');
    if (shouldShowParams) {
      const pretty = JSON.stringify(input, null, 2);
      sections.push({
        kind: 'code',
        label: '参数',
        code: pretty,
        language: 'json',
        badges: [{ label: 'JSON', tone: 'neutral' }],
      });
      copyParts.push(pretty);
    }
  }

  if (detailTrimmed) {
    if (isError) {
      sections.push({
        kind: 'text',
        label: '错误',
        text: rawDetail,
        isError: true,
        ansi: hasAnsi(rawDetail),
      });
      copyParts.push(stripAnsi(rawDetail));
    } else if (looksLikeUnifiedDiff(rawDetail)) {
      const diffLines = parseUnifiedDiff(rawDetail);
      sections.push({
        kind: 'diff',
        label: '改动',
        lines: diffLines,
        stats: diffStats(diffLines),
        rawText: stripAnsi(rawDetail),
      });
      copyParts.push(stripAnsi(rawDetail));
    } else {
      const prettyJson = tryFormatJson(rawDetail);
      if (prettyJson) {
        sections.push({
          kind: 'code',
          label: '结果',
          code: prettyJson,
          language: 'json',
          badges: [{ label: 'JSON', tone: 'neutral' }],
        });
        copyParts.push(prettyJson);
      } else if (MARKDOWN_FIRST_TOOLS.has(name) || looksLikeMarkdown(rawDetail)) {
        const cleaned = cleanFetchedWebMarkdown(rawDetail);
        const badges: ToolBadge[] = [];
        if (cleaned.httpStatus !== undefined) {
          badges.push({
            label: `HTTP ${cleaned.httpStatus}`,
            tone: cleaned.httpStatus >= 200 && cleaned.httpStatus < 400 ? 'ok' : 'danger',
          });
        }
        badges.push({ label: 'MD', tone: 'info' });
        sections.push({
          kind: 'markdown',
          label: '结果',
          markdown: cleaned.markdown,
          ...(cleaned.changed ? { rawMarkdown: rawDetail } : {}),
          ...(cleaned.sourceUrl ? { sourceUrl: cleaned.sourceUrl } : {}),
          badges,
        });
        copyParts.push(rawDetail);
      } else {
        sections.push({
          kind: 'text',
          label: '结果',
          text: rawDetail,
          ansi: hasAnsi(rawDetail),
        });
        copyParts.push(stripAnsi(rawDetail));
      }
    }
  }

  return {
    hasExpandableContent: sections.length > 0,
    sections,
    copyAllText: copyParts.join('\n\n').trim(),
  };
}
