import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  lookupRevealedLength,
  recordRevealedText,
  safeMarkdownRevealIndex,
  stepVelocityReveal,
  type VelocityRevealOptions,
} from './reveal';

const ACTIVE_VELOCITY: VelocityRevealOptions = {
  lagSec: 0.56,
  minRate: 34,
  maxRate: 320,
  smoothingSec: 0.16,
  jumpBacklog: 4000,
  jumpTail: 220,
};

const DRAIN_VELOCITY: VelocityRevealOptions = {
  lagSec: 0.34,
  minRate: 48,
  maxRate: 360,
  smoothingSec: 0.14,
  jumpBacklog: 1400,
  jumpTail: 0,
};

/** 首次挂载且处于活跃流式时，在此长度内的首包从 0 柔和流入；超长说明是切回进行中的会话，直接追增量 */
const FRESH_FLOW_START_LIMIT = 180;
/** 精炼墨尖渐隐字符数（3 段渐变：mid / soft / tip），避免整行发虚 */
const BASE_FADE_CHARS = 8;
const MAX_FADE_CHARS = 10;
/** 流式停顿超过此时间（例如模型卡顿/即将转入思考）时，前沿渐隐柔润收敛至实色 */
const IDLE_SETTLE_MS = 180;

export interface FlowingStreamMeta {
  turnId?: string;
  streamKey?: string;
}

export interface FlowingTextState {
  text: string;
  /** 是否仍处于活跃流式或平滑收尾阶段 */
  flowing: boolean;
  /** 当前末尾墨尖渐隐字符数（0 表示完全实色定格） */
  fadeCount: number;
}

/**
 * 60fps 速度阻尼流式显影 Hook：
 * - 历史静态正文（`active` 从未为 true）零 RAF、直接返回全文；
 * - 活跃流式期间用持续不中断的 VSync RAF + 亚字符浮点游标 + 速度惯性把网络批次化为从容连贯的墨水流动；
 * - 穿插思考/工具或回合结束重排时，通过回合台账接续已显影长度，绝不对上方旧文字重播动画；
 * - 后台运行期间跳过 RAF 直接对齐全文，切回前台瞬间立即补齐后台已生成内容。
 */
export function useFlowingText(
  target: string,
  active: boolean,
  meta?: FlowingStreamMeta,
): FlowingTextState {
  const turnId = meta?.turnId;
  const streamKey = meta?.streamKey;

  const hasStreamedRef = React.useRef(active);
  if (active) hasStreamedRef.current = true;

  const [revealedLen, setRevealedLen] = React.useState<number>(() => {
    const remembered = lookupRevealedLength(turnId, streamKey, target);
    if (remembered !== null) return remembered;
    if (active && !isAppBackgrounded() && target.length <= FRESH_FLOW_START_LIMIT) {
      return 0;
    }
    return target.length;
  });

  const [fadeCount, setFadeCount] = React.useState<number>(() =>
    active && !isAppBackgrounded() && revealedLen < target.length ? BASE_FADE_CHARS : 0,
  );

  const revealedRef = React.useRef(revealedLen);
  const cursorRef = React.useRef(revealedLen);
  const velocityRef = React.useRef(0);
  const fadeRef = React.useRef(fadeCount);
  const lastAdvanceAtRef = React.useRef(Date.now());
  const targetRef = React.useRef(target);
  targetRef.current = target;
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const rafRef = React.useRef<number>(0);
  const lastTsRef = React.useRef<number>(0);
  const unmountedRef = React.useRef(false);

  const stopLoop = React.useCallback((): void => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  // target 缩短/被替换时立刻同步，避免切回合或纠错重写残留旧切片
  if (target.length < revealedRef.current) {
    revealedRef.current = target.length;
    cursorRef.current = target.length;
    velocityRef.current = 0;
    if (revealedLen !== target.length) {
      setRevealedLen(target.length);
    }
    if (fadeRef.current !== 0) {
      fadeRef.current = 0;
      setFadeCount(0);
    }
  }

  // 组件卸载时彻底停止 RAF
  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      stopLoop();
    };
  }, [stopLoop]);

  // 记录已显影内容到回合台账，防止后续思考/工具插入或终态切换导致旧正文重播
  React.useEffect(() => {
    if (!turnId || revealedLen <= 0) return;
    const shown = revealedLen >= target.length ? target : target.slice(0, revealedLen);
    recordRevealedText(turnId, streamKey, shown);
  }, [revealedLen, streamKey, target, turnId]);

  // 从后台切回前台时，立即把后台期间已产出的全部文本一次性对齐上屏并收起渐隐前沿
  React.useEffect(() => {
    return onForegroundResume(() => {
      stopLoop();
      const fullLen = targetRef.current.length;
      if (revealedRef.current < fullLen) {
        revealedRef.current = fullLen;
        cursorRef.current = fullLen;
        velocityRef.current = 0;
        setRevealedLen(fullLen);
      }
      if (fadeRef.current !== 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
    });
  }, [stopLoop]);

  // 非流式历史文本直接对齐，绝不重播动画
  React.useEffect(() => {
    if (!hasStreamedRef.current) {
      if (revealedRef.current !== target.length) {
        revealedRef.current = target.length;
        cursorRef.current = target.length;
        velocityRef.current = 0;
        setRevealedLen(target.length);
      }
      if (fadeRef.current !== 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
    }
  }, [target.length]);

  const tickRef = React.useRef<() => void>(() => {});
  tickRef.current = (): void => {
    rafRef.current = 0;
    if (unmountedRef.current) return;

    const currentTarget = targetRef.current;
    const isActive = activeRef.current;
    const cur = revealedRef.current;
    const now = Date.now();
    const dt = lastTsRef.current > 0 ? Math.max(8, now - lastTsRef.current) : 16;
    lastTsRef.current = now;

    if (cur < currentTarget.length) {
      const stepped = stepVelocityReveal(
        { cursor: cursorRef.current, velocity: velocityRef.current },
        currentTarget.length,
        dt,
        isActive ? ACTIVE_VELOCITY : DRAIN_VELOCITY,
      );
      cursorRef.current = stepped.cursor;
      velocityRef.current = stepped.velocity;

      const floorIdx = Math.floor(stepped.cursor);
      const safeNext =
        isActive && floorIdx < currentTarget.length
          ? safeMarkdownRevealIndex(currentTarget, floorIdx, cur)
          : floorIdx;

      const backlogAfter = Math.max(0, currentTarget.length - safeNext);
      const desiredFade =
        backlogAfter > 0 || isActive
          ? Math.min(MAX_FADE_CHARS, BASE_FADE_CHARS + (backlogAfter > 24 ? 2 : 0))
          : Math.min(BASE_FADE_CHARS, fadeRef.current || BASE_FADE_CHARS);

      if (safeNext > cur) {
        revealedRef.current = safeNext;
        lastAdvanceAtRef.current = now;
        setRevealedLen(safeNext);
      }
      if (fadeRef.current !== desiredFade) {
        fadeRef.current = desiredFade;
        setFadeCount(desiredFade);
      }

      if (safeNext < currentTarget.length || fadeRef.current > 0) {
        rafRef.current = requestAnimationFrame(() => tickRef.current());
      }
      return;
    }

    // 文本已追平 target：流已结束，或活跃流式停顿超过 IDLE_SETTLE_MS，平滑收敛墨尖至实色
    const shouldSettleFade = !isActive || now - lastAdvanceAtRef.current >= IDLE_SETTLE_MS;
    if (shouldSettleFade) {
      if (fadeRef.current > 0) {
        const step = Math.max(1, Math.ceil((fadeRef.current * dt) / 130));
        const nextFade = Math.max(0, fadeRef.current - step);
        fadeRef.current = nextFade;
        setFadeCount(nextFade);
        if (nextFade > 0) {
          rafRef.current = requestAnimationFrame(() => tickRef.current());
        }
      }
      velocityRef.current = 0;
      return;
    }

    // 刚追平但仍在活跃流式：短等 IDLE_SETTLE_MS，等待下一批 token 无缝衔接
    rafRef.current = requestAnimationFrame(() => tickRef.current());
  };

  React.useEffect(() => {
    if (!hasStreamedRef.current) return;

    // 后台或流结束后剩余超大积压直接对齐全文（后台期间 Android 暂停 Choreographer）
    if (isAppBackgrounded() || (!active && target.length - revealedRef.current > 1400)) {
      stopLoop();
      if (revealedRef.current !== target.length) {
        revealedRef.current = target.length;
        cursorRef.current = target.length;
        velocityRef.current = 0;
        setRevealedLen(target.length);
      }
      if (fadeRef.current !== 0) {
        fadeRef.current = 0;
        setFadeCount(0);
      }
      return;
    }

    if (revealedRef.current >= target.length && fadeRef.current === 0) {
      return;
    }

    // 关键：若 RAF 循环已在运行，不拆毁重启，下一帧 VSync 直接读取最新 targetRef / activeRef
    if (rafRef.current === 0) {
      lastTsRef.current = Date.now();
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    }
  }, [active, stopLoop, target]);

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
