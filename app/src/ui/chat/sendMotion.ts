/**
 * 会话详情页的平滑滚动、首屏落底保护与折叠态思考预览（纯逻辑，零 RN 依赖，便于单测）。
 */

/** 发送/滚底平滑动画期间，禁止无动画贴底打断的时间窗口（ms） */
export const SMOOTH_SEND_SCROLL_LOCK_MS = 620;

/** 会话首次落底揭开骨架屏后的延迟补底窗口（ms），承接异步快照升级/长块布局撑高 */
export const INITIAL_PIN_LOCK_MS = 900;

/**
 * 当前是否正处于平滑滚底动画窗口内：
 * 若为 true，则 `handleContentSizeChange` / `handleListLayout` 等自动贴底调用
 * 应避免执行 `animated: false` 的硬跳，防止打断平滑滑动动画。
 */
export function shouldDeferHardScroll(now: number, smoothScrollUntil: number): boolean {
  return smoothScrollUntil > 0 && now < smoothScrollUntil;
}

/**
 * 首屏落底后仍在短暂稳定保护期内且用户未触屏时，保持贴底，
 * 避免杀后台重开或切换会话后异步拉取完整详情/长 Markdown 撑高把视口留在最后一条用户输入上。
 */
export function shouldStayPinnedToBottom(
  now: number,
  initialPinUntil: number,
  userTouched: boolean,
): boolean {
  return !userTouched && initialPinUntil > 0 && now < initialPinUntil;
}

/** 四次缓出（0 -> 1）：初段自然跟手、末段长阻尼轻柔停靠，无急刹感 */
export function easeOutQuart(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv * inv;
}

/** 按距底像素距离自适应计算从容平滑滚底时长（340ms ~ 560ms） */
export function computeSmoothScrollDuration(distancePx: number): number {
  const safe = Math.max(0, Number.isFinite(distancePx) ? distancePx : 0);
  return Math.round(Math.min(560, Math.max(340, 340 + safe * 0.14)));
}

/**
 * 判断某个回合是否应该播放“新消息轻柔入场”动画：
 * - 只有会话已完成首屏加载定位后，新追加的回合才播放入场动画；
 * - 历史回合（打开会话时已存在的 turnId）绝不播放，避免列表加载或复用闪烁。
 */
export function shouldAnimateTurnEntrance(
  turnId: string,
  initialTurnIds: ReadonlySet<string>,
  sessionReady: boolean,
): boolean {
  if (!sessionReady || !turnId) return false;
  return !initialTurnIds.has(turnId);
}

/**
 * 折叠态思考行预览提取：
 * 始终从当前语义行**开头**截取（避免从尾部倒切导致单行文字随每个新字向左狂跳），
 * 去掉 Markdown 粗体/标题符号，返回沉静易读的单行摘要。
 */
export function thinkingStableSnippet(text: string, live?: boolean): string {
  const slice = live ? text.slice(-420) : text.slice(0, 360);
  const lines = slice
    .trim()
    .split('\n')
    .map((l) =>
      l
        .replace(/^#+\s*/, '')
        .replace(/^[-*•]\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        .trim(),
    )
    .filter(Boolean);
  if (lines.length === 0) return '';
  if (!live) return lines[0]!.slice(0, 88);
  // 若最后一行太短（刚换行冒出 1~3 个字），优先保留上一条完整句段，防止单行频繁闪空跳变
  const last = lines[lines.length - 1]!;
  if (last.length < 4 && lines.length >= 2) {
    return lines[lines.length - 2]!.slice(0, 88);
  }
  return last.slice(0, 88);
}
