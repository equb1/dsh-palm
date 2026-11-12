/**
 * 流式正文的显示节流：接收速率与显示速率解耦。
 *
 * 目标不是“慢慢打字”，而是让文本以稳定的帧节奏出现：
 * - 正常 token：每帧至少 1 个字符；
 * - 网络突发积压：按积压量追赶，视觉滞后约 650ms 内收敛；
 * - 超大积压：直接跳到尾部附近，避免动画尾巴拖太久；
 * - 文本变短/替换：立即 snap 到目标；
 * - 流结束：调用方直接显示完整 target。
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
  const jumpBacklog = options.jumpBacklog ?? 4000;
  const jumpTail = options.jumpTail ?? 240;
  if (backlog > jumpBacklog) {
    return Math.max(current, targetLength - jumpTail);
  }
  const lag = Math.max(120, options.targetLagMs ?? 650);
  const dt = Math.max(1, Math.min(50, elapsedMs));
  const step = Math.max(1, Math.ceil((backlog * dt) / lag));
  // 不超过积压的一半，避免一帧把整段吞掉；但至少推进 1 个字符。
  const capped = Math.max(1, Math.min(step, Math.ceil(backlog / 2)));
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
