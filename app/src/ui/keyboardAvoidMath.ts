/**
 * 键盘避让纯计算与竞态守卫逻辑（供 SmoothKeyboardAvoid 与 Node 单测共享）。
 *
 * 根治长会话下输入框卡在半空的核心机制：
 *  - 用单调递增的 epoch 标记每一次显示/隐藏周期；
 *  - 异步 measureInWindow 返回时若 epoch 已过期或 rawKeyboardHeight <= 0，直接丢弃，
 *    彻底杜绝「键盘已收起但过期异步测量回调把输入框重新顶起」的竞态。
 */
export interface KeyboardPaddingInput {
  requestEpoch: number;
  currentEpoch: number;
  rawKeyboardHeight: number;
  offset: number;
  closedBottom: number;
  measuredBottom: number | null;
  measuredHeight: number | null;
  layoutHeight: number;
  windowHeight: number;
}

export interface KeyboardPaddingResult {
  stale: boolean;
  paddingBottom: number;
  availableHeight: number;
}

export function computeKeyboardAvoidPadding(input: KeyboardPaddingInput): KeyboardPaddingResult {
  if (input.requestEpoch !== input.currentEpoch || input.rawKeyboardHeight <= 0) {
    return { stale: true, paddingBottom: 0, availableHeight: 0 };
  }
  const containerH =
    input.measuredHeight && input.measuredHeight > 0 ? input.measuredHeight : input.layoutHeight;
  const alreadyShrunk =
    input.measuredBottom !== null && input.closedBottom > 0
      ? Math.max(0, input.closedBottom - input.measuredBottom)
      : 0;
  const paddingBottom = Math.max(0, Math.round(input.rawKeyboardHeight - input.offset - alreadyShrunk));
  const availableHeight =
    containerH > 0
      ? Math.max(160, Math.round(containerH - paddingBottom))
      : Math.max(160, Math.round(input.windowHeight - input.rawKeyboardHeight - 64));
  return { stale: false, paddingBottom, availableHeight };
}
