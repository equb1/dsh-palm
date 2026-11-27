import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import { nextRevealLength, safeMarkdownRevealIndex } from './reveal';

const ACTIVE_OPTIONS = {
  targetLagMs: 340,
  jumpBacklog: 3600,
  jumpTail: 220,
} as const;

const DRAIN_OPTIONS = {
  targetLagMs: 140,
  jumpBacklog: 2400,
  jumpTail: 200,
} as const;

/** 首帧突发块在此长度内始终从 0 平滑流入，避免思考结束后整段瞬间弹出 */
const FRESH_FLOW_START_LIMIT = 480;
/** 切回已进行中的超长流式回复时，保留末尾这一小段继续流动衔接 */
const REJOIN_FLOW_TAIL = 120;
const BASE_FADE_CHARS = 12;
const MAX_FADE_CHARS = 22;

export interface FlowingTextState {
  text: string;
  /** 是否仍处于活跃流式或平滑收尾阶段 */
  flowing: boolean;
  /** 前沿渐变淡入字符数（0 表示已完全定格为实色正文） */
  fadeCount: number;
}

/**
 * 60/120fps 流式正文「墨水流动」平滑显影 Hook：
 * - 历史会话/静态文本（`active` 从未为 true）零 RAF、直接返回实色全文；
 * - 活跃流式期间即使首包突发达数百字也从头平滑流入，绝不整块闪现；
 * - 生成结束（`active: true -> false`）后按加速曲线柔和收尾，随后将前沿渐隐窗口平滑收敛至 0；
 * - 后台运行期间跳过 RAF 直接对齐全文，切回前台瞬间立即补齐后台已生成内容。
 */
export function useFlowingText(
  target: string,
  active: boolean,
  allowInitialFlow = false,
): FlowingTextState {
  const initialFlow = active || allowInitialFlow;
  const hasStreamedRef = React.useRef(initialFlow);
  if (active) hasStreamedRef.current = true;

  const [revealedLen, setRevealedLen] = React.useState<number>(() => {
    if (!initialFlow || isAppBackgrounded()) return target.length;
    if (target.length <= FRESH_FLOW_START_LIMIT) return 0;
    return Math.max(0, target.length - REJOIN_FLOW_TAIL);
  });
  const [fadeCount, setFadeCount] = React.useState<number>(() =>
    initialFlow && !isAppBackgrounded() && target.length > 0 ? BASE_FADE_CHARS : 0,
  );

  const revealedRef = React.useRef(revealedLen);
  const fadeRef = React.useRef(fadeCount);
  const targetRef = React.useRef(target);
  targetRef.current = target;

  // target 缩短/被替换时立刻同步，避免切回合或纠错重写残留旧切片
  if (target.length < revealedRef.current) {
    revealedRef.current = target.length;
    if (revealedLen !== target.length) {
      setRevealedLen(target.length);
    }
  }

  // 从后台切回前台时，立即把后台期间已产出的全部文本一次性对齐上屏
  React.useEffect(() => {
    return onForegroundResume(() => {
      const fullLen = targetRef.current.length;
      if (revealedRef.current < fullLen) {
        revealedRef.current = fullLen;
        setRevealedLen(fullLen);
      }
      if (!active && fadeRef.current > 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
    });
  }, [active]);

  // 非流式历史文本直接对齐，绝不重播动画
  React.useEffect(() => {
    if (!hasStreamedRef.current && revealedRef.current !== target.length) {
      revealedRef.current = target.length;
      setRevealedLen(target.length);
      if (fadeRef.current !== 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
    }
  }, [target.length]);

  React.useEffect(() => {
    if (!hasStreamedRef.current) return;

    // 后台期间 Android 暂停 Choreographer，直接对齐全文并关闭渐变前沿
    if (isAppBackgrounded()) {
      if (revealedRef.current !== target.length) {
        revealedRef.current = target.length;
        setRevealedLen(target.length);
      }
      if (fadeRef.current !== 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
      return;
    }

    if (revealedRef.current >= target.length && !active && fadeRef.current === 0) {
      return;
    }

    let raf = 0;
    let lastTs = Date.now();
    let cancelled = false;

    const tick = (): void => {
      if (cancelled) return;
      const currentTarget = targetRef.current;
      const cur = revealedRef.current;
      const now = Date.now();
      const dt = Math.max(8, now - lastTs);
      lastTs = now;

      if (cur < currentTarget.length) {
        let nextLen: number;
        if (!active && currentTarget.length - cur <= 2) {
          nextLen = currentTarget.length;
        } else {
          const rawNext = nextRevealLength(
            cur,
            currentTarget.length,
            dt,
            active ? ACTIVE_OPTIONS : DRAIN_OPTIONS,
          );
          nextLen =
            active && rawNext < currentTarget.length
              ? safeMarkdownRevealIndex(currentTarget, rawNext, cur)
              : rawNext;
        }

        const backlogAfter = Math.max(0, currentTarget.length - nextLen);
        const desiredFade = Math.min(
          MAX_FADE_CHARS,
          Math.max(BASE_FADE_CHARS, Math.round(backlogAfter * 0.45) + BASE_FADE_CHARS),
        );

        if (nextLen !== cur) {
          revealedRef.current = nextLen;
          setRevealedLen(nextLen);
        }
        if (fadeRef.current !== desiredFade) {
          fadeRef.current = desiredFade;
          setFadeCount(desiredFade);
        }

        if (nextLen < currentTarget.length || !active) {
          raf = requestAnimationFrame(tick);
        }
        return;
      }

      // 文本已追平 target：若流已结束，让末尾前沿渐变平滑收敛至 0（实色定格）
      if (!active) {
        if (fadeRef.current > 0) {
          const step = Math.max(1, Math.ceil((fadeRef.current * dt) / 110));
          const nextFade = Math.max(0, fadeRef.current - step);
          fadeRef.current = nextFade;
          setFadeCount(nextFade);
          if (nextFade > 0) {
            raf = requestAnimationFrame(tick);
          }
        }
        return;
      }

      // 仍在流式但当前无积压（等待下一批 token）：轻度收敛前沿等待态，保持温润衔接
      if (fadeRef.current > 6) {
        const nextFade = Math.max(6, fadeRef.current - 1);
        fadeRef.current = nextFade;
        setFadeCount(nextFade);
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
    };
  }, [active, target]);

  if (!hasStreamedRef.current) {
    return { text: target, flowing: false, fadeCount: 0 };
  }
  const text = revealedLen >= target.length ? target : target.slice(0, revealedLen);
  const flowing = active || revealedLen < target.length || fadeCount > 0;
  return { text, flowing, fadeCount: flowing ? fadeCount : 0 };
}

/** 兼容旧调用方：仅返回平滑揭示后的可见字符串 */
export function useSmoothedText(target: string, active: boolean): string {
  return useFlowingText(target, active).text;
}
