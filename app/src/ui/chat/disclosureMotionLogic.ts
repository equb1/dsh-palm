/**
 * 可打断折叠动效纯逻辑（Node 可测，供 TurnView.tsx 的 useSmoothDisclosure 消费）：
 * - 单一连续进度 progress ∈ [0, 1]：任意时刻反向连点都从当前真实进度顺滑折返，绝不硬跳回 0 或满高；
 * - 单调代次 epoch 守卫：旧动画 stop/完成回调或迟到定时器绝不覆盖新状态，彻底消除「展开一半突然收起」；
 * - 收起后 6 秒热保活（Warm Keep-Alive）：连点 10~20 次零子树销毁/重建，持续关闭满 6 秒后静默卸载省内存。
 */

export const DISCLOSURE_KEEP_ALIVE_MS = 6_000;
export const DISCLOSURE_MIN_REVERSAL_DURATION_MS = 75;

export interface DisclosureTransitionInput {
  open: boolean;
  currentProgress: number;
  measuredHeight: number;
  maxAnimatedHeight: number;
  expandDurationMs: number;
  collapseDurationMs: number;
}

export interface DisclosureTransitionPlan {
  targetProgress: 0 | 1;
  clampedHeight: number;
  startHeight: number;
  targetHeight: number;
  durationMs: number;
  opacityDurationMs: number;
  alreadyAtTarget: boolean;
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function computeDisclosureTransition(
  input: DisclosureTransitionInput,
): DisclosureTransitionPlan {
  const progress = clampProgress(input.currentProgress);
  const targetProgress: 0 | 1 = input.open ? 1 : 0;
  const maxH = Math.max(24, Math.round(input.maxAnimatedHeight));
  const clampedHeight = Math.max(1, Math.min(Math.round(input.measuredHeight || 1), maxH));
  const startHeight = Math.round(clampedHeight * progress);
  const targetHeight = targetProgress === 1 ? clampedHeight : 0;
  const delta = Math.abs(targetProgress - progress);

  if (delta <= 0.005) {
    return {
      targetProgress,
      clampedHeight,
      startHeight: targetHeight,
      targetHeight,
      durationMs: 0,
      opacityDurationMs: 0,
      alreadyAtTarget: true,
    };
  }

  const baseDuration = input.open ? input.expandDurationMs : input.collapseDurationMs;
  const durationMs = Math.max(
    DISCLOSURE_MIN_REVERSAL_DURATION_MS,
    Math.min(baseDuration, Math.round(baseDuration * delta)),
  );
  const opacityDurationMs = Math.max(
    60,
    input.open ? durationMs - 20 : Math.round(durationMs * 0.78),
  );

  return {
    targetProgress,
    clampedHeight,
    startHeight,
    targetHeight,
    durationMs,
    opacityDurationMs,
    alreadyAtTarget: false,
  };
}

export function shouldCommitDisclosureCallback(params: {
  callbackEpoch: number;
  currentEpoch: number;
  finished: boolean;
}): boolean {
  return params.finished && params.callbackEpoch === params.currentEpoch;
}
