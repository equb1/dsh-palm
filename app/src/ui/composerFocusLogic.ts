/**
 * 输入框显式聚焦信号（`focusSignal`）的纯逻辑状态转移。
 *
 * 规则：
 * 1. 组件挂载时以当前 `focusSignal` 作为基线，绝不因历史遗留的 `composerFocusNonce >= 1`
 *    在新进入会话页（或页面重挂载）时自动拉起软键盘；
 * 2. 只有当 `nextSignal` 相对基线发生变化、大于 0 且当前宿主页面处于激活态（`active === true`）
 *    时，才允许触发一次 `inputRef.current?.focus()`；
 * 3. 即使处于非激活态（例如底层隐藏在 ScreenStack 里的首页），也要把基线推进到 `nextSignal`，
 *    避免日后返回该页时补触发过期信号。
 */
export interface ComposerFocusTransition {
  nextLastSignal: number;
  shouldFocus: boolean;
}

export function resolveComposerFocusTransition(
  prevSignal: number,
  nextSignal: number | undefined,
  active: boolean,
): ComposerFocusTransition {
  const normalized = typeof nextSignal === 'number' && Number.isFinite(nextSignal) ? nextSignal : 0;
  if (normalized === prevSignal) {
    return { nextLastSignal: prevSignal, shouldFocus: false };
  }
  return {
    nextLastSignal: normalized,
    shouldFocus: active && normalized > 0,
  };
}
