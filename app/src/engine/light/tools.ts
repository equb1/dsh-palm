/**
 * 轻引擎的工具集。
 *
 * 覆盖 M1 的「文档 / 票据 / 纪要」：
 *  - bash：just-bash，落真实工作区（审批）
 *  - read_file / list_dir：读文本
 *  - write_file：写文本（审批）
 *  - create_docx / create_xlsx：结构化内容 → 真实 Office 文件（审批）
 *  - read_docx / read_xlsx：把用户已有的文档读回文本
 *  - generate_image：可选生图渠道（审批；没配就明确报错）
 *  - ask_user_question：把选择交回给界面
 *
 * 刻意不做「工具白名单之外的兼容层」：DSH 的老插件不在这里跑（docs/23 §4.4）。
 */
import type { AgentTool, AgentTool as Tool, PermissionPreset, ToolContext } from './types';
import { buildDocx, extractDocxText, type DocxBlock } from '../docs/docx';
import { buildXlsx, extractXlsxText, type SheetSpec } from '../docs/xlsx';
import { generateImage, extensionForImageMime, pngSize } from './image';
import { joinPath, normalizePath } from '../fs/path';
import { truncateMiddle } from '../shell/bash';
import { sanitizeSandboxPath } from '../../lib/filenames';
import { isAppBackgrounded } from '../../lib/backgroundRecovery';
import { hasNativeBackgroundHttp, nativeHttpFetch } from '../../lib/host';
import { deepSeekAuthHeaders, deepSeekRootUrl, supportsDeepSeekWebTools } from './deepseekCaps';
import { runWebViewSearch, type WebSearchItem } from './webSearchBridge';
import { saveWorkspaceMemoryEntry } from './contextCompaction';
import type { MemoryCategory } from '../../lib/memoryCore';

export const WORKSPACE_ROOT = '/workspace';

/** 模型给的路径 → 沙箱里的绝对路径（永远落在工作区里） */
export function toSandboxPath(input: unknown): string {
  const raw = typeof input === 'string' && input.trim().length > 0 ? input.trim() : '.';
  const virtual = raw.startsWith(`${WORKSPACE_ROOT}`)
    ? raw
    : raw.startsWith('/')
      ? `${WORKSPACE_ROOT}${raw}`
      : joinPath(WORKSPACE_ROOT, raw);
  const normalized = normalizePath(virtual);
  if (normalized === WORKSPACE_ROOT) return '/';
  if (!normalized.startsWith(`${WORKSPACE_ROOT}/`)) {
    throw new Error(`路径越出工作区：${raw}（只能访问 ${WORKSPACE_ROOT} 以内）`);
  }
  return normalized.slice(WORKSPACE_ROOT.length);
}

/** 沙箱路径 → 展示路径（给模型看的 /workspace/...） */
export function toDisplayPath(sandboxPath: string): string {
  return sandboxPath === '/' ? WORKSPACE_ROOT : `${WORKSPACE_ROOT}${sandboxPath}`;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function asInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

const READ_LIMIT_LINES = 400;
const READ_MAX_LINES = 2_000;
const READ_MAX_CHARS = 40_000;
const LIST_MAX_ENTRIES = 500;

const SAFE_READONLY_BASH_CMDS = new Set([
  'ls',
  'll',
  'dir',
  'cat',
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'find',
  'wc',
  'stat',
  'file',
  'pwd',
  'echo',
  'printf',
  'jq',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'cmp',
  'comm',
  'du',
  'df',
  'date',
  'uname',
  'whoami',
  'id',
  'which',
  'type',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'rev',
  'nl',
  'fold',
  'fmt',
  'column',
  'seq',
  'true',
  'false',
  'test',
  '[',
  'expr',
  'bc',
  'md5sum',
  'sha256sum',
  'sha1sum',
  'cksum',
  'strings',
  'od',
  'hexdump',
  'xxd',
  'tree',
  'sed',
  'awk',
]);

/**
 * 判断一条 bash 命令是否属于纯只读/无副作用的查看命令（如 ls / cat / grep / find / wc / jq 管道）。
 * 只要出现重定向、命令替换、子 shell、就地修改参数（sed -i / find -delete|-exec）或任何非白名单命令，
 * 一律返回 false，交给 workspace-write 审批卡确认。
 */
export function isReadOnlyBashCommand(rawCommand: string): boolean {
  const command = rawCommand.trim();
  if (!command || command.includes('\n') || command.includes('\r')) return false;

  // 在引号外扫描，拦截重定向、命令替换、子 shell 并按 | / && / || / ; 切分每段
  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    const next = command[i + 1] ?? '';

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      if (quote === '"' && (ch === '`' || (ch === '$' && next === '('))) {
        return false;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    // 引号外出现重定向、命令替换或子 shell 一律视为需要审批
    if (ch === '>' || ch === '`' || (ch === '$' && next === '(') || (ch === '<' && next === '(')) {
      return false;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      return false;
    }
    if (ch === '|' || ch === ';') {
      segments.push(current);
      current = '';
      if (ch === '|' && next === '|') i += 1;
      continue;
    }
    if (ch === '&') {
      if (next === '&') {
        segments.push(current);
        current = '';
        i += 1;
        continue;
      }
      // 后台 & 或 &> 重定向均视为需审批
      return false;
    }
    current += ch;
  }
  if (quote || escaped) return false;
  segments.push(current);

  const nonEmpty = segments.map((s) => s.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return false;

  for (const seg of nonEmpty) {
    // 提取命令名（跳过前缀环境变量如 LC_ALL=C）
    const tokens = seg.split(/\s+/).filter(Boolean);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
      idx += 1;
    }
    const rawCmd = tokens[idx];
    if (!rawCmd) return false;
    const cmd = rawCmd.replace(/^\/(?:usr\/)?bin\//, '');
    if (!SAFE_READONLY_BASH_CMDS.has(cmd)) return false;

    const rest = tokens.slice(idx + 1).join(' ');
    if (cmd === 'sed' && /(?:^|\s)(?:-[a-zA-Z]*i|--in-place)\b/.test(rest)) return false;
    if (cmd === 'find' && /(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)\b/.test(rest)) {
      return false;
    }
    if (cmd === 'awk' && (/\bsystem\s*\(/.test(rest) || />/.test(rest))) return false;
  }

  return true;
}

const bashTool: Tool = {
  name: 'bash',
  description:
    '在工作区 /workspace 里执行一条 bash 命令。支持管道、重定向、变量、循环，以及 just-bash 内置的 grep/sed/awk/find/ls/cat/jq 等命令。' +
    '没有 node / python / git / ffmpeg，也没有网络。当前目录是 /workspace，文件路径可以直接写相对路径。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 bash 命令（单条，可含管道和 &&）' },
      timeout_ms: { type: 'number', description: '超时毫秒数，默认 30000，上限 120000' },
    },
    required: ['command'],
    additionalProperties: false,
  },
  needsApproval: true,
  shouldRequireApproval(args) {
    return !isReadOnlyBashCommand(asString(args.command));
  },
  describeApproval(args) {
    const command = asString(args.command);
    const risky = /(rm\s+-[a-z]*r[a-z]*f|mkfs|dd\s+if=|shutdown|reboot|:\(\)\s*\{|chmod\s+777\s+\/)/i.test(
      command,
    );
    return {
      title: '执行命令',
      command,
      risk: risky ? 'high' : 'medium',
      summary: risky
        ? '这条命令看起来会删改系统级内容。工作区之外也读不到东西，但仍建议先看清楚。'
        : '会在手机的工作区 /workspace 里执行这条命令。',
    };
  },
  async execute(args, ctx) {
    const command = asString(args.command).trim();
    if (!command) return '[错误] command 为空';
    if (command.length > 20_000) return '[错误] 命令太长（上限 20000 字符）';
    const timeoutMs = Math.min(Math.max(asInt(args.timeout_ms, 30_000), 1_000), 120_000);
    const result = await ctx.bash.run(command, { signal: ctx.signal, timeoutMs });
    return result.text;
  },
};

const readFileTool: Tool = {
  name: 'read_file',
  description:
    '读取工作区里的一个文本文件，返回带行号的内容。大文件用 offset/limit 分段读。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对于 /workspace（也可以写 /workspace/a.txt）' },
      offset: { type: 'number', description: '起始行号，从 1 开始，默认 1' },
      limit: { type: 'number', description: '最多读多少行，默认 400，上限 2000' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const target = toSandboxPath(args.path);
    const display = toDisplayPath(target);
    let stat;
    try {
      stat = await ctx.fs.stat(target);
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
    if (stat.isDirectory) return `[错误] ${display} 是目录，请用 list_dir`;
    let text: string;
    try {
      text = await ctx.fs.readFile(target);
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
    const lines = text.split('\n');
    const offset = Math.max(asInt(args.offset, 1), 1);
    const limit = Math.min(Math.max(asInt(args.limit, READ_LIMIT_LINES), 1), READ_MAX_LINES);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = slice
      .map((line, index) => `${String(offset + index).padStart(6)} | ${line}`)
      .join('\n');
    const body = truncateMiddle(numbered, READ_MAX_CHARS).text;
    const shownTo = Math.min(offset + slice.length - 1, lines.length);
    return `${display}（共 ${lines.length} 行，显示 ${offset}-${shownTo}）\n${body}`;
  },
};

const writeFileTool: Tool = {
  name: 'write_file',
  description: '把文本写入工作区里的一个文件（覆盖已有内容；父目录不存在会自动创建）。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目标文件路径，相对于 /workspace' },
      content: { type: 'string', description: '完整文件内容' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  needsApproval: false,
  describeApproval(args) {
    const path = asString(args.path);
    const content = asString(args.content);
    let display = path;
    try {
      display = toDisplayPath(toSandboxPath(path));
    } catch {
      display = path;
    }
    return {
      title: '写入文件',
      command: `${display}  （${content.length} 字符）`,
      risk: 'medium',
      summary: '会覆盖工作区里的这个文件；原有内容不保留。',
    };
  },
  async execute(args, ctx) {
    const target = toSandboxPath(args.path);
    const content = asString(args.content);
    if (content.length > 2 * 1024 * 1024) return '[错误] 内容超过 2MB，手机端拒绝写入';
    const parent = target === '/' ? '/' : target.slice(0, target.lastIndexOf('/')) || '/';
    try {
      if (parent !== '/') await ctx.fs.mkdir(parent, { recursive: true });
      await ctx.fs.writeFile(target, content);
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
    return `已写入 ${toDisplayPath(target)}（${content.length} 字符）`;
  },
};

const listDirTool: Tool = {
  name: 'list_dir',
  description: '列出一个目录下的文件和子目录。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目录路径，默认 /workspace' },
    },
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const target = toSandboxPath(args.path);
    const display = toDisplayPath(target);
    let entries;
    try {
      entries = await ctx.fs.readdirWithFileTypes(target);
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
    if (entries.length === 0) return `${display} 是空目录`;
    const rows = entries
      .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
      .slice(0, LIST_MAX_ENTRIES)
      .map((entry) => `${entry.isDirectory ? 'd' : 'f'} ${entry.name}${entry.isDirectory ? '/' : ''}`);
    const more = entries.length > LIST_MAX_ENTRIES ? `\n…还有 ${entries.length - LIST_MAX_ENTRIES} 项` : '';
    return `${display}（${entries.length} 项）\n${rows.join('\n')}${more}`;
  },
};

const askUserTool: Tool = {
  name: 'ask_user_question',
  description:
    '向用户提问并等待回答。用户可能选一个选项，也可能直接输入文字，还可能跳过。' +
    '适合需要用户做选择（格式、口味、范围）或确认真实世界的信息；不要拿它问代码里能查到的东西。',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: '问题列表；当前轻引擎一次只处理第一个问题',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '问题 id（可选）' },
            header: { type: 'string', description: '卡片标题，一句话' },
            question: { type: 'string', description: '问题本身' },
            multi_select: { type: 'boolean', description: '是否多选' },
            options: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: { type: 'string' },
                },
                required: ['label'],
              },
            },
          },
          required: ['question'],
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const list = Array.isArray(args.questions) ? (args.questions as Array<Record<string, unknown>>) : [];
    const first = list[0];
    if (!first) return '[错误] questions 为空';
    const options = Array.isArray(first.options)
      ? (first.options as Array<Record<string, unknown>>)
          .map((option) => ({
            label: asString(option.label),
            ...(typeof option.description === 'string' ? { description: option.description } : {}),
          }))
          .filter((option) => option.label.length > 0)
      : [];
    const answer = await ctx.askUser({
      ...(typeof first.id === 'string' ? { id: first.id } : {}),
      ...(typeof first.header === 'string' ? { header: first.header } : {}),
      question: asString(first.question),
      ...(options.length > 0 ? { options } : {}),
      ...(first.multi_select === true ? { multiSelect: true } : {}),
    });
    return JSON.stringify({ answers: [answer] });
  },
};

/* ------------------------------------------------------------------ *
 * 文档 / 表格 / 图片
 * ------------------------------------------------------------------ */

/** 模型给的文件名先 sanitize，再交给 `toSandboxPath` 做越界检查（安全边界不变） */
function generatedPath(path: unknown, extension: string, fallbackDir: string): string {
  return toSandboxPath(sanitizeSandboxPath(asString(path), extension, fallbackDir));
}

function parseBlocks(input: unknown): DocxBlock[] {
  const list = Array.isArray(input) ? (input as unknown[]) : [];
  const blocks: DocxBlock[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const type = asString(item.type);
    const text = asString(item.text);
    switch (type) {
      case 'heading':
        if (text) blocks.push({ type: 'heading', text, ...(typeof item.level === 'number' ? { level: item.level } : {}) });
        break;
      case 'paragraph':
        if (text) blocks.push({ type: 'paragraph', text });
        break;
      case 'bullet':
        if (text) blocks.push({ type: 'bullet', text });
        break;
      case 'numbered':
        if (text) blocks.push({ type: 'numbered', text });
        break;
      case 'code':
        if (text) blocks.push({ type: 'code', text });
        break;
      case 'pageBreak':
        blocks.push({ type: 'pageBreak' });
        break;
      case 'table': {
        const rows = Array.isArray(item.rows) ? (item.rows as unknown[]) : [];
        const normalized = rows
          .map((row) => (Array.isArray(row) ? (row as unknown[]).map((value) => asString(value)) : []))
          .filter((row) => row.length > 0);
        if (normalized.length > 0) {
          blocks.push({ type: 'table', rows: normalized, ...(item.header === false ? { header: false } : {}) });
        }
        break;
      }
      default:
        throw new Error(`不支持的 block 类型：${type || '(空)'}`);
    }
  }
  if (blocks.length === 0) throw new Error('blocks 为空');
  return blocks;
}

function parseSheets(input: unknown): SheetSpec[] {
  const list = Array.isArray(input) ? (input as unknown[]) : [];
  const sheets: SheetSpec[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const rows = Array.isArray(item.rows) ? (item.rows as unknown[]) : [];
    const normalized = rows.map((row) =>
      (Array.isArray(row) ? row : [row]).map((value) => {
        if (value == null) return null;
        if (typeof value === 'number' || typeof value === 'boolean') return value;
        return asString(value);
      }),
    );
    if (normalized.length === 0) continue;
    sheets.push({ name: asString(item.name) || `Sheet${sheets.length + 1}`, rows: normalized });
  }
  if (sheets.length === 0) throw new Error('sheets 为空');
  return sheets;
}

const createDocxTool: Tool = {
  name: 'create_docx',
  description:
    '把结构化内容写成 Word 文档（.docx）存到工作区。blocks 是有序数组：heading（可带 level 1-4）、' +
    'paragraph、bullet、numbered、table（rows 二维数组）、code、pageBreak。中文没问题。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目标路径，例如 docs/会议纪要.docx（没有扩展名会自动补）' },
      title: { type: 'string', description: '文档标题，可选' },
      blocks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: ['heading', 'paragraph', 'bullet', 'numbered', 'table', 'code', 'pageBreak'],
            },
            text: { type: 'string' },
            level: { type: 'number', description: 'heading 的层级，1-4' },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
            header: { type: 'boolean', description: 'table 第一行是否当表头，默认是' },
          },
          required: ['type'],
        },
      },
    },
    required: ['path', 'blocks'],
    additionalProperties: false,
  },
  needsApproval: false,
  describeApproval(args) {
    const path = asString(args.path);
    let display = path;
    try {
      display = toDisplayPath(generatedPath(path, '.docx', 'docs'));
    } catch {
      display = path;
    }
    const blocks = Array.isArray(args.blocks) ? args.blocks.length : 0;
    return {
      title: '生成 Word 文档',
      command: `${display}（${blocks} 个块）`,
      risk: 'medium',
      summary: '会在工作区里生成一个 .docx 文件；同名文件会被覆盖。',
    };
  },
  async execute(args, ctx) {
    const target = generatedPath(args.path, '.docx', 'docs');
    const display = toDisplayPath(target);
    try {
      const blocks = parseBlocks(args.blocks);
      const bytes = await buildDocx({
        ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
        blocks,
      });
      const parent = target.slice(0, target.lastIndexOf('/')) || '/';
      if (parent !== '/') await ctx.fs.mkdir(parent, { recursive: true });
      await ctx.fs.writeFile(target, bytes);
      return `已生成 Word 文档 ${display}（${blocks.length} 个块，${(bytes.length / 1024).toFixed(1)} KB）`;
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};

const readDocxTool: Tool = {
  name: 'read_docx',
  description: '读取工作区里的 .docx，抽取纯文本（段落换行、表格用制表符分隔）。不能还原图片和复杂样式。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'docx 路径' },
      max_chars: { type: 'number', description: '最多返回多少字符，默认 30000' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const target = toSandboxPath(args.path);
    const display = toDisplayPath(target);
    try {
      const bytes = await ctx.fs.readFileBuffer(target);
      const text = extractDocxText(bytes);
      const max = Math.max(500, Math.min(asInt(args.max_chars, 30_000), 60_000));
      const clipped = truncateMiddle(text, max);
      return `${display}（${text.split('\n').length} 行）\n${clipped.text}`;
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};

const createXlsxTool: Tool = {
  name: 'create_xlsx',
  description:
    '把二维数据写成 Excel（.xlsx）存到工作区。sheets 是数组，每项 {name, rows}，rows 是二维数组' +
    '（第一行通常是表头）。数字会按数字写入，其它按文本。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目标路径，例如 docs/报销单.xlsx' },
      sheets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '工作表名，最多 31 字' },
            rows: {
              type: 'array',
              description: '二维数组；单元格可以是字符串/数字/布尔/null',
              items: { type: 'array', items: {} },
            },
          },
          required: ['rows'],
        },
      },
    },
    required: ['path', 'sheets'],
    additionalProperties: false,
  },
  needsApproval: false,
  describeApproval(args) {
    const path = asString(args.path);
    let display = path;
    try {
      display = toDisplayPath(generatedPath(path, '.xlsx', 'docs'));
    } catch {
      display = path;
    }
    const sheets = Array.isArray(args.sheets) ? args.sheets.length : 0;
    return {
      title: '生成 Excel 表格',
      command: `${display}（${sheets} 个工作表）`,
      risk: 'medium',
      summary: '会在工作区里生成一个 .xlsx 文件；同名文件会被覆盖。',
    };
  },
  async execute(args, ctx) {
    const target = generatedPath(args.path, '.xlsx', 'docs');
    const display = toDisplayPath(target);
    try {
      const sheets = parseSheets(args.sheets);
      const bytes = await buildXlsx(sheets);
      const parent = target.slice(0, target.lastIndexOf('/')) || '/';
      if (parent !== '/') await ctx.fs.mkdir(parent, { recursive: true });
      await ctx.fs.writeFile(target, bytes);
      const rows = sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0);
      return `已生成 Excel ${display}（${sheets.length} 个工作表，${rows} 行，${(bytes.length / 1024).toFixed(1)} KB）`;
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};

const readXlsxTool: Tool = {
  name: 'read_xlsx',
  description: '读取工作区里的 .xlsx，按工作表输出文本表格（行内用 | 分隔）。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'xlsx 路径' },
      sheet: { type: 'string', description: '只看某个工作表，默认全部' },
      max_rows: { type: 'number', description: '每个表最多多少行，默认 80' },
      max_cols: { type: 'number', description: '最多多少列，默认 20' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const target = toSandboxPath(args.path);
    const display = toDisplayPath(target);
    try {
      const bytes = await ctx.fs.readFileBuffer(target);
      const text = await extractXlsxText(bytes, {
        ...(typeof args.sheet === 'string' && args.sheet ? { sheet: args.sheet } : {}),
        maxRows: asInt(args.max_rows, 80),
        maxCols: asInt(args.max_cols, 20),
      });
      return `${display}\n${text}`;
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};

const generateImageTool: Tool = {
  name: 'generate_image',
  description:
    '调用生图渠道生成一张图片并保存到工作区。只有用户配置了生图渠道（Base URL / 模型 / Key）时才可用；' +
    '没配就如实告诉用户去「设置 → 实验室 → 快速模式」配。',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '图片描述；建议写清主体、风格、构图' },
      path: { type: 'string', description: '保存路径，默认 images/<时间戳>.png' },
      size: { type: 'string', description: '尺寸，例如 1024x1024 / 1024x1792，默认用渠道配置' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
  needsApproval: false,
  describeApproval(args) {
    const prompt = asString(args.prompt);
    const size = asString(args.size);
    const path = asString(args.path).trim();
    let display = '';
    try {
      display = path ? toDisplayPath(generatedPath(path, '.png', 'images')) : 'images/<时间戳>.png';
    } catch {
      display = path;
    }
    return {
      title: '生成图片',
      command:
        `${prompt.slice(0, 160)}${prompt.length > 160 ? '…' : ''}` +
        `${size ? `（${size}）` : ''}${display ? ` → ${display}` : ''}`,
      risk: 'medium',
      summary: '会调用生图渠道（可能计费），并把图片存进工作区。',
    };
  },
  async execute(args, ctx) {
    if (!ctx.image) {
      return '[错误] 没有配置生图渠道。告诉用户去「设置 → 实验室 → 快速模式 → 生图（可选）」填 Base URL / 模型 / Key。';
    }
    const prompt = asString(args.prompt).trim();
    if (!prompt) return '[错误] prompt 为空';
    const rawPath = asString(args.path).trim();
    const target = rawPath || `images/img-${Date.now().toString(36)}`;
    try {
      const image = await generateImage(ctx.image, prompt, {
        ...(typeof args.size === 'string' && args.size.trim() ? { size: args.size.trim() } : {}),
        signal: ctx.signal,
      });
      // 扩展名按渠道真实 MIME 推导；模型给 .png 但实际是 jpeg 时会替换掉
      const finalTarget = generatedPath(target, `.${extensionForImageMime(image.mime)}`, 'images');
      const parent = finalTarget.slice(0, finalTarget.lastIndexOf('/')) || '/';
      if (parent !== '/') await ctx.fs.mkdir(parent, { recursive: true });
      await ctx.fs.writeFile(finalTarget, image.bytes);
      const size = pngSize(image.bytes);
      const dimensions = size ? `${size.width}×${size.height}` : image.mime;
      const revised = image.revisedPrompt
        ? `；渠道改写后的 prompt：${image.revisedPrompt.replace(/\s+/g, ' ').trim().slice(0, 120)}`
        : '';
      return `已生成图片 ${toDisplayPath(finalTarget)}（${dimensions}，${(image.bytes.length / 1024).toFixed(1)} KB${revised}）`;
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};

const WEB_FETCH_TIMEOUT_MS = 15_000;
const WEB_FETCH_MAX_CHARS = 24_000;
const WEB_SEARCH_TIMEOUT_MS = 8_000;
const DDG_SEARCH_TIMEOUT_MS = 4_000;
const WEB_BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const SEARCH_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function isSearchAntiBotHtml(html: string): boolean {
  return /访问异常|安全验证|人机验证|拖动滑块|wappass\.baidu\.com|antispider|\/captcha\/|%2Fcaptcha%2F/i.test(html);
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const b64 = normalized + pad;
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8').decode(bytes);
      }
      return bin;
    }
    return null;
  } catch {
    return null;
  }
}

function resolveSearchHref(rawHref: string, baseOrigin = 'https://www.bing.com'): string {
  const href = decodeHtmlEntities(rawHref).trim();
  if (!href) return '';
  try {
    const parsed = new URL(href, baseOrigin);
    if (/bing\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/ck/a')) {
      const encoded = parsed.searchParams.get('u');
      if (encoded && encoded.startsWith('a1')) {
        const decoded = decodeBase64UrlToUtf8(encoded.slice(2));
        if (decoded && /^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    if (/duckduckgo\.com$/i.test(parsed.hostname)) {
      const uddg = parsed.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    }
    if (/(?:^|\.)so\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/jump')) {
      const jumpUrl = parsed.searchParams.get('u');
      if (jumpUrl && /^https?:\/\//i.test(jumpUrl)) return jumpUrl;
    }
    return parsed.toString();
  } catch {
    return href;
  }
}

export function parseBingSearchHtml(html: string, limit: number): WebSearchItem[] {
  const results: WebSearchItem[] = [];
  const blockRe = /<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null && results.length < limit) {
    const block = match[1] ?? '';
    const linkMatch = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = resolveSearchHref(linkMatch[1] ?? '');
    const title = stripInlineTags(linkMatch[2] ?? '');
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const snippetMatch =
      block.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ??
      block.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i) ??
      block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? stripInlineTags(snippetMatch[1] ?? '') : '';
    results.push({ title, url, snippet });
  }
  return results;
}

export function parseSoSearchHtml(html: string, limit: number): WebSearchItem[] {
  const results: WebSearchItem[] = [];
  const seenUrls = new Set<string>();
  const desktopRe = /<li[^>]*class="[^"]*\bres-list\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  const mobileRe = /<(?:li|div)[^>]*class="[^"]*\b(?:res-list|g-card)\b[^"]*"[^>]*>([\s\S]*?)(?=<(?:li|div)[^>]*class="[^"]*\b(?:res-list|g-card)\b|<footer|$)/gi;
  const parseBlocks = (blockRe: RegExp): void => {
    let match: RegExpExecArray | null;
    while ((match = blockRe.exec(html)) !== null && results.length < limit) {
      const block = match[1] ?? '';
      const linkMatch =
        block.match(/<h3[^>]*class="[^"]*\bres-title\b[^"]*"[^>]*>[\s\S]*?<a([^>]*)>([\s\S]*?)<\/a>/i) ??
        block.match(/<h3[^>]*>[\s\S]*?<a([^>]*)>([\s\S]*?)<\/a>/i) ??
        block.match(/<a([^>]*\bclass="[^"]*\b(?:res-title|alink)\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const attrs = linkMatch[1] ?? '';
      const rawMdUrl = attrs.match(/\bdata-mdurl="([^"]+)"/i)?.[1] ?? '';
      const rawHref = attrs.match(/\bhref="([^"]+)"/i)?.[1] ?? '';
      const candidateUrl = resolveSearchHref(rawMdUrl || rawHref, 'https://m.so.com').trim();
      if (
        !/^https?:\/\//i.test(candidateUrl) ||
        /\/\/(?:www\.|m\.)?so\.com\/(?:link|jump|s)\?/i.test(candidateUrl)
      ) {
        continue;
      }
      if (seenUrls.has(candidateUrl)) continue;
      const title = stripInlineTags(linkMatch[2] ?? '');
      if (!title) continue;
      seenUrls.add(candidateUrl);
      const descMatch =
        block.match(/<(?:p|div)[^>]*class="[^"]*\b(?:res-desc|desc)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div)>/i) ??
        block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const snippetSource = descMatch
        ? descMatch[1] ?? ''
        : block
            .replace(/<h3[\s\S]*?<\/h3>/i, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ');
      const snippet = stripInlineTags(snippetSource).slice(0, 600);
      results.push({ title, url: candidateUrl, snippet });
    }
  };
  parseBlocks(desktopRe);
  if (results.length === 0) parseBlocks(mobileRe);
  return results;
}

export function parseBaiduMobileSearchHtml(html: string, limit: number): WebSearchItem[] {
  const results: WebSearchItem[] = [];
  const seenUrls = new Set<string>();
  const cardRe =
    /<div[^>]*class="[^"]*\b(?:c-result|result)\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\b(?:c-result|result)\b|<div[^>]*id="page-controller"|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = cardRe.exec(html)) !== null && results.length < limit) {
    const block = match[0] ?? '';
    let url = '';
    const dataLogRaw = block.match(/\bdata-log=(["'])([\s\S]*?)\1/i)?.[2];
    if (dataLogRaw) {
      try {
        const parsed = JSON.parse(decodeHtmlEntities(dataLogRaw)) as { mu?: unknown };
        if (typeof parsed.mu === 'string' && /^https?:\/\//i.test(parsed.mu)) {
          url = parsed.mu.trim();
        }
      } catch {
        const muMatch = decodeHtmlEntities(dataLogRaw).match(/"mu"\s*:\s*"(https?:\/\/[^"]+)"/i);
        if (muMatch?.[1]) url = muMatch[1].trim();
      }
    }
    if (!url) {
      const hrefMatch = block.match(/<a[^>]*\bhref="([^"]+)"/i)?.[1];
      const decoded = hrefMatch ? decodeHtmlEntities(hrefMatch).trim() : '';
      if (/^https?:\/\//i.test(decoded) && !/baidu\.com\/link\?/i.test(decoded)) {
        url = decoded;
      }
    }
    if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;

    const titleMatch =
      block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) ??
      block.match(/<span[^>]*class="[^"]*\bc-title-text\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i) ??
      block.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    const title = titleMatch ? stripInlineTags(titleMatch[1] ?? '') : '';
    if (!title) continue;
    seenUrls.add(url);

    const snippetMatch =
      block.match(/<(?:p|div|span)[^>]*class="[^"]*\b(?:c-abstract|c-line-clamp\d*|c-gap-top-small)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div|span)>/i) ??
      block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippetSource = snippetMatch
      ? snippetMatch[1] ?? ''
      : block
          .replace(/<h3[\s\S]*?<\/h3>/i, ' ')
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ');
    const snippet = stripInlineTags(snippetSource).slice(0, 600);
    results.push({ title, url, snippet });
  }
  return results;
}

export function parseQuarkSearchHtml(html: string, limit: number): WebSearchItem[] {
  const results: WebSearchItem[] = [];
  const seenUrls = new Set<string>();
  const cardRe =
    /<div[^>]*class="[^"]*\b(?:sc|result|c-container)\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\b(?:sc|result|c-container)\b|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = cardRe.exec(html)) !== null && results.length < limit) {
    const block = match[1] ?? '';
    const linkMatch = block.match(/<a([^>]*)>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const attrs = linkMatch[1] ?? '';
    const rawDataUrl = attrs.match(/\bdata-url="([^"]+)"/i)?.[1] ?? '';
    const rawHref = attrs.match(/\bhref="([^"]+)"/i)?.[1] ?? '';
    const url = decodeHtmlEntities(rawDataUrl || rawHref).trim();
    if (!/^https?:\/\//i.test(url) || /\/\/(?:[\w-]+\.)?(?:sm\.cn|quark\.cn)\//i.test(url)) {
      continue;
    }
    if (seenUrls.has(url)) continue;
    const titleMatch = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripInlineTags(titleMatch?.[1] ?? linkMatch[2] ?? '');
    if (!title) continue;
    seenUrls.add(url);
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? stripInlineTags(snippetMatch[1] ?? '').slice(0, 600) : '';
    results.push({ title, url, snippet });
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string, limit: number): WebSearchItem[] {
  const results: WebSearchItem[] = [];
  const blockRe = /<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\bresult\b|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null && results.length < limit) {
    const block = match[1] ?? '';
    const linkMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = resolveSearchHref(linkMatch[1] ?? '');
    const title = stripInlineTags(linkMatch[2] ?? '');
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const snippetMatch = block.match(/<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snippetMatch ? stripInlineTags(snippetMatch[1] ?? '') : '';
    results.push({ title, url, snippet });
  }
  return results;
}

async function backgroundSafeHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; statusText: string; contentType: string; text: string; error?: string }> {
  if (signal.aborted) {
    return { ok: false, status: 0, statusText: 'aborted', contentType: '', text: '', error: '请求已取消' };
  }
  if (hasNativeBackgroundHttp()) {
    const nativeRes = await nativeHttpFetch(
      url,
      options.method ?? 'GET',
      options.headers ?? {},
      options.body ?? null,
      timeoutMs,
    );
    if (nativeRes) {
      return nativeRes;
    }
  }
  if (typeof fetch !== 'function') {
    return { ok: false, status: 0, statusText: '', contentType: '', text: '', error: '当前运行环境不支持 fetch' };
  }
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: controller.signal as unknown as RequestInit['signal'],
    });
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText ?? '',
      contentType: res.headers.get('content-type') ?? '',
      text,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      statusText: '',
      contentType: '',
      text: '',
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

async function fetchSearchPage(
  url: string,
  signal: AbortSignal,
  timeoutMs = WEB_SEARCH_TIMEOUT_MS,
  userAgent = SEARCH_DESKTOP_UA,
): Promise<{ ok: boolean; status: number; html: string; error?: string }> {
  const res = await backgroundSafeHttp(
    url,
    {
      method: 'GET',
      headers: {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    },
    signal,
    timeoutMs,
  );
  return { ok: res.ok, status: res.status, html: res.text, ...(res.error ? { error: res.error } : {}) };
}

function stripHtmlForModel(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function runDeepSeekSearchTier0(
  query: string,
  limit: number,
  ctx: ToolContext,
): Promise<{ items?: WebSearchItem[]; error?: string }> {
  if (!ctx.model || !supportsDeepSeekWebTools(ctx.model)) {
    return {};
  }
  const res = await backgroundSafeHttp(
    `${deepSeekRootUrl(ctx.model.baseURL)}/v1/tools/search`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...deepSeekAuthHeaders(ctx.model),
      },
      body: JSON.stringify({ query: query.slice(0, 128), count: limit }),
    },
    ctx.signal,
    WEB_SEARCH_TIMEOUT_MS,
  );
  if (res.error) return { error: `DeepSeek 搜索: ${res.error}` };
  if (!res.ok) return { error: `DeepSeek 搜索: HTTP ${res.status}` };
  try {
    const json = JSON.parse(res.text) as {
      results?: Array<{ title?: string; url?: string; summary?: string; snippet?: string; content?: string; site_name?: string }>;
    };
    const rows = Array.isArray(json.results) ? json.results : [];
    const items: WebSearchItem[] = [];
    for (const row of rows) {
      const url = typeof row.url === 'string' ? row.url.trim() : '';
      if (!url) continue;
      const title =
        (typeof row.title === 'string' && row.title.trim()) ||
        (typeof row.site_name === 'string' && row.site_name.trim()) ||
        url;
      const snippet =
        (typeof row.summary === 'string' && row.summary.trim()) ||
        (typeof row.snippet === 'string' && row.snippet.trim()) ||
        (typeof row.content === 'string' && row.content.trim().slice(0, 600)) ||
        '';
      items.push({ title, url, snippet });
      if (items.length >= limit) break;
    }
    return items.length > 0 ? { items } : { error: 'DeepSeek 搜索未返回条目' };
  } catch (error) {
    return { error: `DeepSeek 搜索: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function runDeepSeekFetchTier0(
  url: string,
  ctx: ToolContext,
): Promise<{ content?: string; error?: string }> {
  if (!ctx.model || !supportsDeepSeekWebTools(ctx.model)) {
    return {};
  }
  const res = await backgroundSafeHttp(
    `${deepSeekRootUrl(ctx.model.baseURL)}/v1/tools/fetch`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...deepSeekAuthHeaders(ctx.model),
      },
      body: JSON.stringify({ url: url.slice(0, 8192) }),
    },
    ctx.signal,
    WEB_FETCH_TIMEOUT_MS,
  );
  if (res.error) return { error: `DeepSeek Fetch: ${res.error}` };
  if (!res.ok) return { error: `DeepSeek Fetch: HTTP ${res.status}` };
  try {
    const json = JSON.parse(res.text) as { content?: unknown; title?: unknown };
    const content = typeof json.content === 'string' ? json.content.trim() : '';
    if (!content) return { error: 'DeepSeek Fetch 返回正文为空' };
    const title = typeof json.title === 'string' && json.title.trim() ? `# ${json.title.trim()}\n\n` : '';
    return { content: `${title}${content}` };
  } catch (error) {
    return { error: `DeepSeek Fetch: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const webSearchTool: Tool = {
  name: 'web_search',
  description:
    '联网关键词搜索公开网页信息（返回标题、链接和摘要列表）。' +
    '需要查实时资讯/资料先用 web_search 获取链接与摘要，再用 web_fetch 读取具体网页正文。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
      max_results: { type: 'number', description: '最多返回条数，默认 6，上限 10' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const query = asString(args.query).trim();
    if (!query) return '[错误] query 不能为空';
    if (ctx.signal.aborted) return '[错误] 请求已取消';
    const limit = Math.min(Math.max(asInt(args.max_results, 6), 1), 10);
    const encoded = encodeURIComponent(query);
    const errors: string[] = [];

    const tier0 = await runDeepSeekSearchTier0(query, limit, ctx);
    if (tier0.items && tier0.items.length > 0) {
      return formatSearchResults(query, 'DeepSeek 搜索', tier0.items);
    }
    if (tier0.error) errors.push(tier0.error);
    const tier1Providers: Array<{
      label: string;
      url: string;
      timeoutMs: number;
      ua: string;
      parse: (html: string, max: number) => WebSearchItem[];
    }> = [
      {
        label: '必应搜索',
        url: `https://cn.bing.com/search?q=${encoded}&ensearch=0`,
        timeoutMs: WEB_SEARCH_TIMEOUT_MS,
        ua: SEARCH_DESKTOP_UA,
        parse: parseBingSearchHtml,
      },
      {
        label: '百度搜索',
        url: `https://m.baidu.com/s?word=${encoded}`,
        timeoutMs: WEB_SEARCH_TIMEOUT_MS,
        ua: WEB_BROWSER_UA,
        parse: parseBaiduMobileSearchHtml,
      },
      {
        label: '360搜索',
        url: `https://www.so.com/s?q=${encoded}`,
        timeoutMs: WEB_SEARCH_TIMEOUT_MS,
        ua: SEARCH_DESKTOP_UA,
        parse: parseSoSearchHtml,
      },
      {
        label: '360移动搜索',
        url: `https://m.so.com/s?q=${encoded}`,
        timeoutMs: WEB_SEARCH_TIMEOUT_MS,
        ua: WEB_BROWSER_UA,
        parse: parseSoSearchHtml,
      },
      {
        label: '夸克搜索',
        url: `https://quark.sm.cn/s?q=${encoded}`,
        timeoutMs: WEB_SEARCH_TIMEOUT_MS,
        ua: WEB_BROWSER_UA,
        parse: parseQuarkSearchHtml,
      },
      {
        label: 'DuckDuckGo',
        url: `https://html.duckduckgo.com/html/?q=${encoded}`,
        timeoutMs: DDG_SEARCH_TIMEOUT_MS,
        ua: SEARCH_DESKTOP_UA,
        parse: parseDuckDuckGoHtml,
      },
    ];

    for (const provider of tier1Providers) {
      if (ctx.signal.aborted) return '[错误] 请求已取消';
      const res = await fetchSearchPage(provider.url, ctx.signal, provider.timeoutMs, provider.ua);
      if (res.ok && res.html) {
        if (isSearchAntiBotHtml(res.html)) {
          errors.push(`${provider.label}: 触发反爬验证`);
          continue;
        }
        const items = provider.parse(res.html, limit);
        if (items.length > 0) {
          return formatSearchResults(query, provider.label, items);
        }
        errors.push(`${provider.label}未解析到结果条目`);
      } else {
        errors.push(`${provider.label}: ${res.error ?? `HTTP ${res.status}`}`);
      }
    }

    if (ctx.signal.aborted) return '[错误] 请求已取消';
    // 处于后台时 Android 已暂停隐藏 WebView 渲染且 JS 定时器受限，跳过 WebView 兜底防止死锁挂起
    if (!isAppBackgrounded()) {
      const bridgeResult = await runWebViewSearch(query, limit, ctx.signal);
      if (bridgeResult) {
        if (bridgeResult.items.length > 0) {
          return formatSearchResults(query, bridgeResult.source, bridgeResult.items);
        }
        if (bridgeResult.error) errors.push(bridgeResult.error);
      }
    }

    return `[未获取到有效搜索结果] ${errors.join('；')}。可尝试换一组更简短的中文或英文关键词用 web_search 重试，请勿凭猜测直接 web_fetch 未经验证的域名。`;
  },
};

function formatSearchResults(query: string, source: string, items: WebSearchItem[]): string {
  const lines = [`搜索词：${query}（来源：${source}，共 ${items.length} 条）`, ''];
  items.forEach((item, index) => {
    const safeTitle = item.title.replace(/[\[\]]/g, '').trim() || item.url;
    lines.push(`${index + 1}. [${safeTitle}](${item.url})`);
    lines.push(`   ${item.url}`);
    if (item.snippet) lines.push(`   摘要：${item.snippet}`);
    lines.push('');
  });
  return lines.join('\n').trimEnd();
}

const webFetchTool: Tool = {
  name: 'web_fetch',
  description:
    '只读获取公开网页或 HTTP/HTTPS 接口内容（GET 请求，自动去除 HTML 标签并截断长正文）。' +
    '适合查文档、读公开网页或接口 JSON；需要复杂爬虫/登录态交互请交给完整引擎。',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '要读取的 http:// 或 https:// 地址' },
      max_chars: { type: 'number', description: '返回最大字符数，默认 16000，上限 24000' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const rawUrl = asString(args.url).trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      return '[错误] url 必须以 http:// 或 https:// 开头';
    }
    if (typeof fetch !== 'function') {
      return '[错误] 当前运行环境不支持 fetch';
    }
    const maxChars = Math.min(Math.max(asInt(args.max_chars, 16_000), 500), WEB_FETCH_MAX_CHARS);
    if (ctx.signal.aborted) {
      return '[错误] 请求已取消';
    }
    const tier0 = await runDeepSeekFetchTier0(rawUrl, ctx);
    if (tier0.content) {
      const clipped = truncateMiddle(tier0.content, maxChars);
      return `URL: ${rawUrl}\n来源: DeepSeek 网页抓取\n\n${clipped.text}`;
    }
    const res = await backgroundSafeHttp(
      rawUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': WEB_BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      },
      ctx.signal,
      WEB_FETCH_TIMEOUT_MS,
    );
    if (res.error) {
      return `[错误] 拉取失败：${res.error}。如果该域名无法直连，请改用 web_search 获取可访问的文章/百科/新闻链接后再读取，不要猜测网址。`;
    }
    const contentType = res.contentType;
    const rawText = res.text;
    if (!res.ok) {
      const errBody = truncateMiddle(rawText.replace(/\s+/g, ' ').trim(), 1_000).text;
      return `[错误] HTTP ${res.status} ${res.statusText || ''}\n${errBody}`.trim();
    }
    const normalized = /html/i.test(contentType) ? stripHtmlForModel(rawText) : rawText.trim();
    const clipped = truncateMiddle(normalized || '（响应正文为空）', maxChars);
    return `URL: ${rawUrl}\nHTTP ${res.status}${contentType ? ` (${contentType.split(';')[0]})` : ''}\n\n${clipped.text}`;
  },
};

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>(['preference', 'project', 'style', 'fact']);

export const saveMemoryTool: AgentTool = {
  name: 'save_memory',
  description:
    '把值得跨会话长期记住的用户信息持久化到 /workspace/MEMORY.md（如稳定偏好、项目背景、回复风格或用户明确说「记住…」的内容）。不要记录一次性临时任务细节。',
  parameters: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: ['preference', 'project', 'style', 'fact'],
        description: 'preference=偏好习惯，project=常用项目与背景，style=写作/回复口径，fact=个人事实',
      },
      text: {
        type: 'string',
        description: '简洁明确的一句中文记忆内容（不超过 200 字）',
      },
    },
    required: ['category', 'text'],
  },
  needsApproval: false,
  async execute(args, ctx) {
    const rawCat = typeof args.category === 'string' ? args.category.trim() : 'fact';
    const category: MemoryCategory = VALID_MEMORY_CATEGORIES.has(rawCat as MemoryCategory)
      ? (rawCat as MemoryCategory)
      : 'fact';
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) return '[错误] 缺少要记住的 text 内容。';
    const res = await saveWorkspaceMemoryEntry(ctx.fs, category, text);
    if (res.duplicate) {
      return `该条长期记忆已存在于 /workspace/MEMORY.md（共 ${res.total} 条），无需重复保存。`;
    }
    if (!res.saved) {
      return '[错误] 记忆内容为空或格式无效，未写入。';
    }
    return `已保存到个人长期记忆 /workspace/MEMORY.md（分类：${category}，当前共 ${res.total} 条）。`;
  },
};

export const LIGHT_TOOLS: AgentTool[] = [
  bashTool,
  readFileTool,
  writeFileTool,
  listDirTool,
  createDocxTool,
  createXlsxTool,
  readDocxTool,
  readXlsxTool,
  generateImageTool,
  webSearchTool,
  webFetchTool,
  saveMemoryTool,
  askUserTool,
];

const WRITE_TOOLS = new Set(['bash', 'write_file', 'create_docx', 'create_xlsx', 'generate_image']);

/** read-only 时不暴露写操作；workspace-write / danger-full-access 全给 */
export function toolsForPermission(permission: PermissionPreset): AgentTool[] {
  if (permission === 'read-only') {
    return LIGHT_TOOLS.filter((tool) => !WRITE_TOOLS.has(tool.name));
  }
  return LIGHT_TOOLS;
}

export function toolByName(name: string): AgentTool | undefined {
  return LIGHT_TOOLS.find((tool) => tool.name === name);
}

/** 只读时也要让模型知道"为什么没有 bash" */
export function permissionNote(permission: PermissionPreset): string {
  switch (permission) {
    case 'read-only':
      return '当前是只读权限：只能 read_file / list_dir / read_docx / read_xlsx / web_search / web_fetch / ask_user_question，不能执行命令或写文件。';
    case 'workspace-write':
      return '当前是工作区权限：工作区内写文件、生成文档/图片与只读查询命令自动放行；修改/删除类 bash 命令与外部写入需用户批准。';
    case 'danger-full-access':
      return '当前是完整权限：bash、写文件和生成文档不再逐次批准，但仍只能访问 /workspace。';
  }
}

export const TOOL_CONTEXT_HELP: string = [
  '工具使用约定：',
  '- 工作区是 /workspace，shell 的当前目录也是 /workspace；路径优先写相对路径。',
  '- 查文件用 list_dir / read_file，改文件用 write_file，跑命令用 bash（just-bash 沙盒本身无联网，请勿在 bash 里 curl/wget；普通互联网检索用 web_search 获取真实链接，切勿凭猜测直接 web_fetch 未验证的网址；若当前已启用匹配的外部 MCP 如 DeepWiki/Context7/腾讯文档，或已激活/命中用户已安装技能，须优先按对应 MCP 与技能规范执行）。',
  '- 生成 Word 用 create_docx（blocks 结构化，不用手写 XML）；生成 Excel 用 create_xlsx（sheets.rows 二维数组）。',
  '- 读用户已有的 docx/xlsx 用 read_docx / read_xlsx。生成完可以读回来核对。',
  '- 需要配图时用 generate_image；没配置渠道时它会报错，别假装生成了。',
  '- 需要帮用户搜索或安装 Skill（技能）与 MCP 外部连接器时，优先调用 search_skill_market / install_skill / search_mcp_market / install_mcp_server（安装会自动弹出审批卡由用户确认；若某 MCP 需要 Token 而用户未提供，先简明询问再调用）。',
  '- 不要臆造工具；需要用户做选择时用 ask_user_question。',
].join('\n');

export type { ToolContext };
