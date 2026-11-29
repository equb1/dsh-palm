/**
 * 续聊发送后的平滑滚动与新消息柔和入场判定（纯逻辑，便于单测）。
 */

/** 发送触发平滑滚动后，禁止无动画贴底打断的时间窗口（ms） */
export const SMOOTH_SEND_SCROLL_LOCK_MS = 460;

/**
 * 当前是否正处于发送后的平滑滚动窗口内：
 * 若为 true，则 `handleContentSizeChange` / `handleListLayout` 等自动贴底调用
 * 应避免执行 `animated: false` 的硬跳，防止打断平滑滑动动画。
 */
export function shouldDeferHardScroll(now: number, smoothScrollUntil: number): boolean {
  return smoothScrollUntil > 0 && now < smoothScrollUntil;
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
