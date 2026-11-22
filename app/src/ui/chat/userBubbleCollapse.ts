/**
 * 长用户消息气泡默认折叠判定逻辑（默认展示 4 行，点击展开查看全文）。
 * 使用字符视觉宽度估算 + 换行数双判据，避免 Android Text 在 numberOfLines 截断后
 * onTextLayout 只返回截断行数导致误判的问题。
 */

export const USER_BUBBLE_COLLAPSE_LINES = 4;

/** 约等于 4 行中文（每行约 18–20 个全角字，双倍宽计 156 视觉单位） */
const VISUAL_WIDTH_THRESHOLD = 156;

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
  const trimmed = text.trim();
  if (!trimmed) return false;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length > USER_BUBBLE_COLLAPSE_LINES) return true;
  // 按每行最多约 38 视觉单位（19 个中文字）折算逻辑行数
  let wrappedLines = 0;
  for (const line of lines) {
    const u = estimateVisualUnits(line);
    wrappedLines += Math.max(1, Math.ceil(u / 38));
    if (wrappedLines > USER_BUBBLE_COLLAPSE_LINES) return true;
  }
  return estimateVisualUnits(trimmed) > VISUAL_WIDTH_THRESHOLD;
}
