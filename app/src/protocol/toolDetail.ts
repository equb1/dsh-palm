/**
 * 工具调用详情与参数保真裁剪（零外部依赖，轻引擎 / 真引擎投影 / 本地桥共用）。
 *
 * 相比旧版 `clip(text, 200)` 会用 `\s+` 压平换行符并把多行输出截成一句话，
 * 这里保留完整换行、缩进与 ANSI 转义序列，仅对超长文本做头 2/3 + 尾 1/3 中间截断，
 * 同时提取展示所需的精简工具入参（如完整 bash 命令、路径、diff old/new），防止大文件撑爆会话落盘。
 */

export const TOOL_DETAIL_MAX_CHARS = 24_000;
const WIDE_DETAIL_MAX_CHARS = 32_000;
const MULTILINE_ARG_MAX_CHARS = 4000;
const SHORT_ARG_MAX_CHARS = 800;
const FALLBACK_ARG_MAX_KEYS = 8;

const WIDE_DETAIL_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'deepseek_search',
  'deepseek_read_url',
  'read_file',
  'read',
  'read_docx',
  'docs.read',
]);

/** 按工具类型返回详情保留上限：搜索与文档阅读给足 32k 避免提前截断 */
export function toolDetailLimitFor(name?: string): number {
  if (!name) return TOOL_DETAIL_MAX_CHARS;
  return WIDE_DETAIL_TOOLS.has(name.trim().toLowerCase())
    ? WIDE_DETAIL_MAX_CHARS
    : TOOL_DETAIL_MAX_CHARS;
}

const MULTILINE_ARG_KEYS = new Set([
  'command',
  'cmd',
  'script',
  'old_string',
  'old_str',
  'new_string',
  'new_str',
  'patch',
  'diff',
  'content',
  'code',
]);

const PRIORITY_SHORT_ARG_KEYS = new Set([
  'path',
  'file_path',
  'filePath',
  'target_file',
  'filename',
  'cwd',
  'description',
  'query',
  'url',
  'pattern',
  'glob',
  'prompt',
  'offset',
  'limit',
  'start_line',
  'end_line',
  'timeout_ms',
  'timeout',
  'recursive',
  'replace_all',
]);

/**
 * 保留换行与缩进裁剪工具输出：
 * - 统一 `\r\n` -> `\n`，只去除首尾多余空行（保留首行缩进）；
 * - 超过 `maxChars` 时采用头 2/3 + 尾 1/3 中间截断，保留开头与结尾（通常包含退出码与关键错误）。
 */
export function clipToolDetail(text: string, maxChars = TOOL_DETAIL_MAX_CHARS): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n?/g, '\n');
  const trimmed = normalized.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  const head = Math.floor(maxChars * 0.66);
  const tail = Math.max(120, maxChars - head);
  const removed = trimmed.length - head - tail;
  if (removed <= 0) return trimmed.slice(0, maxChars);
  return `${trimmed.slice(0, head)}\n…[已省略 ${removed} 字符]…\n${trimmed.slice(trimmed.length - tail)}`;
}

function parseArgsObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

function clipArgValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    if (!value) return undefined;
    const limit = MULTILINE_ARG_KEYS.has(key) ? MULTILINE_ARG_MAX_CHARS : SHORT_ARG_MAX_CHARS;
    return MULTILINE_ARG_KEYS.has(key)
      ? clipToolDetail(value, limit)
      : value.length > limit
        ? `${value.slice(0, limit - 1)}…`
        : value;
  }
  if (Array.isArray(value)) {
    const compactItems = value
      .slice(0, 12)
      .map((item) => {
        if (typeof item === 'string') return item.length > 200 ? `${item.slice(0, 199)}…` : item;
        if (typeof item === 'number' || typeof item === 'boolean') return item;
        return undefined;
      })
      .filter((item) => item !== undefined);
    return compactItems.length > 0 ? compactItems : undefined;
  }
  return undefined;
}

/**
 * 提取工具调用中适合在详情页展示的精简入参：
 * - 优先保留 command / path / old_string / new_string / query / url 等语义键；
 * - 其余字段最多保留前 8 个基础值键，严格控制序列化体积；
 * - ask_user_question / exit_plan_mode 走独立卡片，不重复存储。
 */
export function compactToolInput(
  name: string,
  rawArgs: unknown,
): Record<string, unknown> | undefined {
  if (name === 'ask_user_question' || name === 'exit_plan_mode') return undefined;
  const obj = parseArgsObject(rawArgs);
  if (!obj) return undefined;

  const out: Record<string, unknown> = {};
  let fallbackCount = 0;

  for (const [key, rawVal] of Object.entries(obj)) {
    const isPriority = MULTILINE_ARG_KEYS.has(key) || PRIORITY_SHORT_ARG_KEYS.has(key);
    if (!isPriority && fallbackCount >= FALLBACK_ARG_MAX_KEYS) continue;
    const clipped = clipArgValue(key, rawVal);
    if (clipped === undefined) continue;
    out[key] = clipped;
    if (!isPriority) fallbackCount += 1;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}
