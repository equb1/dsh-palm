/**
 * 长用户消息气泡规范化与默认折叠判定逻辑（默认展示 4 行，点击展开查看全文）。
 * 使用字符视觉宽度估算 + 换行数双判据，避免 Android Text 在 numberOfLines 截断后
 * onTextLayout 只返回截断行数导致误判的问题。
 */

export const USER_BUBBLE_COLLAPSE_LINES = 4;

/** 约等于 4 行中文（每行约 20–21 个全角字，双倍宽计 172 视觉单位） */
const VISUAL_WIDTH_THRESHOLD = 172;
const VISUAL_UNITS_PER_LINE = 42;

/**
 * 规范化用户气泡展示正文：
 * 1. 统一 `\r\n` / 孤立 `\r` 为 `\n`（粘贴文本避免 Android StaticLayout 多出空行）；
 * 2. 清理首尾及行尾的零宽字符（`\u200B-\u200D\u2060\uFEFF`）与尾随空格；
 * 3. 收束 3 个及以上连续换行为最多 1 个空行，去除外围空行。
 */
export function normalizeUserDisplayText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/^[\s\u200B-\u200D\u2060\uFEFF]+|[\s\u200B-\u200D\u2060\uFEFF]+$/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00A0\u200B-\u200D\u2060\uFEFF]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

/**
 * 折叠态前 4 行预览裁剪：若第 4 行刚好落在段落分隔空行上，去掉该尾空行，
 * 避免气泡底部与「查看完整内容」按钮之间多出一整行 22dp 空白。
 */
export function buildCollapsedUserPreviewText(text: string): string {
  const lines = text.split('\n');
  if (lines.length <= USER_BUBBLE_COLLAPSE_LINES) return text;
  const head = lines.slice(0, USER_BUBBLE_COLLAPSE_LINES);
  while (head.length > 1 && head[head.length - 1]!.trim() === '') {
    head.pop();
  }
  return head.join('\n');
}

export function estimateVisualUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 13) continue;
    // CJK / 全角标点按 2 视觉单位，ASCII 按 1 视觉单位
    units += code > 0x2e7f ? 2 : 1;
  }
  return units;
}

export function shouldCollapseUserText(text: string): boolean {
  const normalized = normalizeUserDisplayText(text);
  if (!normalized) return false;
  const lines = normalized.split('\n');
  if (lines.length > USER_BUBBLE_COLLAPSE_LINES) return true;
  let wrappedLines = 0;
  for (const line of lines) {
    const u = estimateVisualUnits(line);
    wrappedLines += Math.max(1, Math.ceil(u / VISUAL_UNITS_PER_LINE));
    if (wrappedLines > USER_BUBBLE_COLLAPSE_LINES) return true;
  }
  return estimateVisualUnits(normalized) > VISUAL_WIDTH_THRESHOLD;
}
