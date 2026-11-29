/**
 * 流式正文的显示节流：接收速率与显示速率解耦。
 *
 * 目标不是“慢慢打字”，而是让文本以稳定的帧节奏出现：
 * - 正常 token：每帧平滑推进至少 1 个字符，拆分底层 64ms 批处理块；
 * - 网络突发积压：按积压量自适应追赶，视觉滞后约 320ms 内收敛；
 * - 超大积压：直接跳到尾部附近，避免动画尾巴拖太久；
 * - 文本变短/替换：立即 snap 到目标；
 * - 流结束：若尾字少量积压则快速收口，大积压立即全量对齐。
 */
export interface RevealOptions {
  /** 目标视觉滞后（毫秒），越小追得越快 */
  targetLagMs?: number;
  /** 积压超过此值直接跳到尾部附近 */
  jumpBacklog?: number;
  /** 跳跃后保留的尾部字符数，保持一点流动感 */
  jumpTail?: number;
}

export function nextRevealLength(
  revealed: number,
  targetLength: number,
  elapsedMs: number,
  options: RevealOptions = {},
): number {
  const current = Math.max(0, Math.min(revealed, targetLength));
  if (targetLength <= current) return targetLength; // replace/缩短：立即对齐
  const backlog = targetLength - current;
  const jumpBacklog = options.jumpBacklog ?? 3600;
  const jumpTail = options.jumpTail ?? 220;
  if (backlog > jumpBacklog) {
    return Math.max(current, targetLength - jumpTail);
  }
  const lag = Math.max(80, options.targetLagMs ?? 320);
  const dt = Math.max(1, Math.min(50, elapsedMs));
  const step = Math.max(1, Math.ceil((backlog * dt) / lag));
  // 小积压时不让单帧一次吞掉全部残余（>=2 字符至少分帧流出），保证连续流动性
  const maxStep = backlog >= 2 ? Math.max(1, Math.ceil(backlog * 0.45)) : 1;
  const capped = Math.max(1, Math.min(step, maxStep));
  return Math.min(targetLength, current + capped);
}

/** UTF-16 切片不能切开 emoji/代理对；返回安全的 slice 下标 */
export function safeRevealIndex(text: string, index: number): number {
  let end = Math.max(0, Math.min(index, text.length));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return end;
}

const TRAILING_MD_PUNCT = /[*_`~[]/;

/**
 * 在流式切片头部避开孤立的半截 Markdown 行内标记（如 `*` / `**` / `` ` ``），
 * 减少「先闪出纯文本星号、下一帧再变粗体/行内代码」的视觉抖动。
 * 若回退会令可见长度停滞，则直接向前越过标记保证持续推进。
 */
export function safeMarkdownRevealIndex(
  text: string,
  candidateIndex: number,
  prevIndex = 0,
): number {
  let end = safeRevealIndex(text, candidateIndex);
  if (end >= text.length || end <= prevIndex) return end;

  let trimmed = end;
  let guard = 0;
  while (trimmed > prevIndex && guard < 3 && TRAILING_MD_PUNCT.test(text[trimmed - 1] ?? '')) {
    trimmed -= 1;
    guard += 1;
  }
  if (trimmed > prevIndex) {
    return safeRevealIndex(text, trimmed);
  }
  return end;
}
