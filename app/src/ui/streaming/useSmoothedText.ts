import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import { nextRevealLength, safeMarkdownRevealIndex } from './reveal';

const ACTIVE_OPTIONS = {
  targetLagMs: 320,
  jumpBacklog: 3600,
  jumpTail: 220,
} as const;

const DRAIN_OPTIONS = {
  targetLagMs: 95,
  jumpBacklog: 160,
  jumpTail: 0,
} as const;

/**
 * 60fps 流式正文平滑揭示 Hook：
 * - 历史会话/静态文本（`active` 从未为 true）零 RAF、直接返回全文；
 * - 活跃流式期间以 `requestAnimationFrame` 将 64ms 网络批次平滑拆分为连续帧节奏；
 * - 后台运行期间跳过 RAF 直接对齐全文，并在切回前台瞬间立即补齐后台已生成内容，杜绝帧回调冻结导致半截卡死。
 */
export function useSmoothedText(target: string, active: boolean): string {
  const hasStreamedRef = React.useRef(active);
  if (active) hasStreamedRef.current = true;

  // 若打开时已有较长内容且正在流式（如切回进行中的长对话），直接从当前长度追最新增量，避免重播历史正文
  const [revealedLen, setRevealedLen] = React.useState<number>(() =>
    active && !isAppBackgrounded() && target.length <= 48 ? 0 : target.length,
  );
  const revealedRef = React.useRef(revealedLen);
  const targetRef = React.useRef(target);
  targetRef.current = target;

  // target 缩短/被替换时立刻同步，避免切回合或纠错重写残留旧切片
  if (target.length < revealedRef.current) {
    revealedRef.current = target.length;
    if (revealedLen !== target.length) {
      setRevealedLen(target.length);
    }
  }

  // 从后台切回前台时，立即把后台期间已产出的全部文本一次性对齐上屏（避免后台被冻结的 RAF 丢帧后卡在旧长度）
  React.useEffect(() => {
    return onForegroundResume(() => {
      const fullLen = targetRef.current.length;
      if (revealedRef.current < fullLen) {
        revealedRef.current = fullLen;
        setRevealedLen(fullLen);
      }
    });
  }, []);

  // 非流式历史文本直接对齐，绝不重播打字动画
  React.useEffect(() => {
    if (!hasStreamedRef.current && revealedRef.current !== target.length) {
      revealedRef.current = target.length;
      setRevealedLen(target.length);
    }
  }, [target.length]);

  React.useEffect(() => {
    if (!hasStreamedRef.current) return;
    if (revealedRef.current >= target.length) return;

    // 处于后台或流已结束且剩余尾巴较多时直接对齐全文（后台期间 Android 暂停 Choreographer，挂 RAF 不会执行）
    if (isAppBackgrounded() || (!active && target.length - revealedRef.current > 160)) {
      revealedRef.current = target.length;
      setRevealedLen(target.length);
      return;
    }

    let raf = 0;
    let lastTs = Date.now();
    let cancelled = false;

    const tick = (): void => {
      if (cancelled) return;
      const currentTarget = targetRef.current;
      const cur = revealedRef.current;
      if (cur >= currentTarget.length) return;

      const now = Date.now();
      const dt = Math.max(8, now - lastTs);
      lastTs = now;

      if (!active && currentTarget.length - cur <= 2) {
        revealedRef.current = currentTarget.length;
        setRevealedLen(currentTarget.length);
        return;
      }

      const rawNext = nextRevealLength(
        cur,
        currentTarget.length,
        dt,
        active ? ACTIVE_OPTIONS : DRAIN_OPTIONS,
      );
      const safeNext =
        active && rawNext < currentTarget.length
          ? safeMarkdownRevealIndex(currentTarget, rawNext, cur)
          : rawNext;

      if (safeNext !== cur) {
        revealedRef.current = safeNext;
        setRevealedLen(safeNext);
      }

      if (safeNext < currentTarget.length) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
    };
  }, [active, target]);

  if (!hasStreamedRef.current) return target;
  if (revealedLen >= target.length) return target;
  return target.slice(0, revealedLen);
}
