import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  appendFadeChunks,
  computeTailFadeSpans,
  FLUID_INK_FADE_DURATION_MS,
  lookupRevealedLength,
  recordRevealedText,
  safeMarkdownRevealIndex,
  sameTailFadeSpans,
  snapPhraseRevealIndex,
  stepVelocityReveal,
  type ChunkFadeEntry,
  type TailFadeSpan,
  type VelocityRevealState,
} from './reveal';

/**
 * 仅当用户切回已经输出超过此长度的进行中长会话（且无历史台账）时直接实色对齐，
 * 普通首包突发（即使 300~1200 字）一律经速度阻尼节拍器平稳流出，彻底消灭「突然整段全弹出来」。
 */
const REJOIN_SNAPSHOT_LIMIT = 1800;
/** 16ms（60fps）墨尖透明度流畅渲染 */
const FRAME_INTERVAL_MS = 16;
/** 词组级文本释放最小间隔（28ms ≈ 35Hz），消除 1 字/帧机械打字机感并降低 Markdown 重排频次 */
const PHRASE_RELEASE_INTERVAL_MS = 28;
const PACED_FADE_DURATION_MS = FLUID_INK_FADE_DURATION_MS;
const EMPTY_SPANS: TailFadeSpan[] = [];

export interface FlowingStreamMeta {
  turnId?: string;
  streamKey?: string;
  /** 本段正文全部节拍显影并淡入定格时的回调 */
  onSettled?: () => void;
}

export interface FlowingTextState {
  /** 经速度阻尼节拍器平滑推进后的当前可见文本 */
  text: string;
  /** 是否仍处于活跃流式、节拍追赶或末尾墨尖淡入收尾中 */
  flowing: boolean;
  /** 生长前沿柔光淡入表（空数组表示全部 100% 实色定格） */
  tailSpans: TailFadeSpan[];
}

/**
 * 双层丝滑流式正文 Hook（ChatGPT/Claude 速度阻尼节拍 + Antigravity 墨尖柔光淡入）：
 * - 历史静态正文（`active` 从未为 true）：零 RAF、零淡入、直接返回全文；
 * - 网络突发大块 / 首包爆发 / `sessions.get` 追帧：经 60fps 速度阻尼节拍器均匀释放，
 *   并在句末标点轻呼吸与避开半截 Markdown 标记，绝不 1 帧砸出整段；
 * - 刚释放的文字在前沿叠加 260ms cubic-out 墨尖柔光淡入，既有连续流动感又有温润涌现质感；
 * - 流式结束（`active: false`）后不硬跳截断，以从容收尾档（<=380ms）自然流完并触发 `onSettled`。
 */
export function useFlowingText(
  target: string,
  active: boolean,
  meta?: FlowingStreamMeta,
): FlowingTextState {
  const turnId = meta?.turnId;
  const streamKey = meta?.streamKey;
  const onSettledRef = React.useRef(meta?.onSettled);
  onSettledRef.current = meta?.onSettled;

  const hasStreamedRef = React.useRef(active);
  if (active) hasStreamedRef.current = true;

  // 计算挂载初始状态：历史台账已显影过的旧正文直接 100% 实色，绝不重播
  const initState = React.useRef<{
    revealedLen: number;
    velocity: VelocityRevealState;
    solidEnd: number;
    chunks: ChunkFadeEntry[];
    tailSpans: TailFadeSpan[];
  } | null>(null);

  if (initState.current === null) {
    const remembered = lookupRevealedLength(turnId, streamKey, target);
    if (remembered !== null) {
      const safe = Math.min(target.length, remembered);
      initState.current = {
        revealedLen: safe,
        velocity: { cursor: safe, velocity: 0 },
        solidEnd: safe,
        chunks: [],
        tailSpans: EMPTY_SPANS,
      };
    } else if (
      active &&
      !isAppBackgrounded() &&
      target.length > 0 &&
      target.length <= REJOIN_SNAPSHOT_LIMIT
    ) {
      // 活跃流式首包：从 0 起步由节拍器平滑释放（首帧即放出前几字，零空窗且绝不整段硬弹）
      const now = Date.now();
      const firstStep = stepVelocityReveal(
        { cursor: 0, velocity: 0 },
        target.length,
        FRAME_INTERVAL_MS,
        { lagSec: 0.30, minRate: 52, maxRate: 460, sourceText: target },
      );
      const firstLen = Math.max(
        1,
        safeMarkdownRevealIndex(target, Math.floor(firstStep.cursor), 0),
      );
      const chunks = appendFadeChunks([], 0, firstLen, now);
      const computed = computeTailFadeSpans(chunks, 0, firstLen, now, PACED_FADE_DURATION_MS);
      initState.current = {
        revealedLen: firstLen,
        velocity: { cursor: Math.max(firstStep.cursor, firstLen), velocity: firstStep.velocity },
        solidEnd: computed.solidEnd,
        chunks: computed.chunks,
        tailSpans: computed.tailSpans,
      };
    } else {
      initState.current = {
        revealedLen: target.length,
        velocity: { cursor: target.length, velocity: 0 },
        solidEnd: target.length,
        chunks: [],
        tailSpans: EMPTY_SPANS,
      };
    }
  }

  const revealedLenRef = React.useRef(initState.current.revealedLen);
  const velocityRef = React.useRef<VelocityRevealState>(initState.current.velocity);
  const solidEndRef = React.useRef(initState.current.solidEnd);
  const chunksRef = React.useRef<ChunkFadeEntry[]>(initState.current.chunks);
  const tailSpansRef = React.useRef<TailFadeSpan[]>(initState.current.tailSpans);
  const [, setRenderTick] = React.useState(0);

  const targetRef = React.useRef(target);
  targetRef.current = target;
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const rafRef = React.useRef<number>(0);
  const lastFrameAtRef = React.useRef<number>(0);
  const lastPhraseReleaseAtRef = React.useRef<number>(0);
  const lastLedgerRecordAtRef = React.useRef<number>(0);
  const unmountedRef = React.useRef(false);
  const settledNotifiedRef = React.useRef(false);

  const stopLoop = React.useCallback((): void => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const bumpRender = React.useCallback((): void => {
    setRenderTick((n) => (n + 1) & 0x3fffffff);
  }, []);

  // 文本被截短/替换时立刻对齐，避免越界切片
  if (target.length < revealedLenRef.current) {
    revealedLenRef.current = target.length;
    velocityRef.current = { cursor: target.length, velocity: 0 };
    solidEndRef.current = target.length;
    chunksRef.current = [];
    tailSpansRef.current = EMPTY_SPANS;
  } else if (!hasStreamedRef.current && target.length !== revealedLenRef.current) {
    revealedLenRef.current = target.length;
    velocityRef.current = { cursor: target.length, velocity: 0 };
    solidEndRef.current = target.length;
    chunksRef.current = [];
    tailSpansRef.current = EMPTY_SPANS;
  } else if (hasStreamedRef.current && target.length > revealedLenRef.current) {
    settledNotifiedRef.current = false;
  }

  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      stopLoop();
      // 卸载时立刻落盘真实已显影长度，防止思考/工具穿插或 blockId 切换后重播旧正文
      if (turnId && revealedLenRef.current > 0) {
        const shown = targetRef.current.slice(0, revealedLenRef.current);
        if (shown.length > 0) {
          recordRevealedText(turnId, streamKey, shown);
        }
      }
    };
  }, [stopLoop, streamKey, turnId]);

  // 持续登记已真实显影的文本到回合台账（只登记 revealed 部分，防止未显影尾段跳帧）
  React.useEffect(() => {
    if (!turnId || revealedLenRef.current <= 0) return;
    const shown = target.slice(0, revealedLenRef.current);
    if (shown.length > 0) {
      recordRevealedText(turnId, streamKey, shown);
    }
  }, [streamKey, target, turnId]);

  // 后台切回前台时立即全部定格实色，防止挂起期间残留未显影尾段或半透明字
  React.useEffect(() => {
    return onForegroundResume(() => {
      stopLoop();
      const len = targetRef.current.length;
      const changed =
        revealedLenRef.current !== len || tailSpansRef.current.length > 0;
      revealedLenRef.current = len;
      velocityRef.current = { cursor: len, velocity: 0 };
      solidEndRef.current = len;
      chunksRef.current = [];
      tailSpansRef.current = EMPTY_SPANS;
      if (changed) bumpRender();
      if (turnId && len > 0) recordRevealedText(turnId, streamKey, targetRef.current);
      if (!activeRef.current && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
    });
  }, [bumpRender, stopLoop, streamKey, turnId]);

  const tickRef = React.useRef<() => void>(() => {});
  tickRef.current = (): void => {
    rafRef.current = 0;
    if (unmountedRef.current) return;

    const now = Date.now();
    const dtMs =
      lastFrameAtRef.current > 0
        ? Math.max(4, Math.min(50, now - lastFrameAtRef.current))
        : FRAME_INTERVAL_MS;
    if (lastFrameAtRef.current > 0 && now - lastFrameAtRef.current < FRAME_INTERVAL_MS - 2) {
      rafRef.current = requestAnimationFrame(() => tickRef.current());
      return;
    }
    lastFrameAtRef.current = now;

    const curTarget = targetRef.current;
    const isActive = activeRef.current;
    const prevLen = revealedLenRef.current;
    let nextLen = prevLen;

    const canReleasePhrase =
      !isActive ||
      lastPhraseReleaseAtRef.current === 0 ||
      now - lastPhraseReleaseAtRef.current >= PHRASE_RELEASE_INTERVAL_MS ||
      curTarget.length - prevLen >= 48;

    if (prevLen < curTarget.length && canReleasePhrase) {
      // 词组级平滑推进（去除标点顿挫，配合 420ms 墨尖柔光涌现，彻底告别机械打字机感）
      const phraseDt =
        lastPhraseReleaseAtRef.current > 0
          ? Math.max(dtMs, Math.min(60, now - lastPhraseReleaseAtRef.current))
          : dtMs;
      lastPhraseReleaseAtRef.current = now;
      const nextVel = stepVelocityReveal(velocityRef.current, curTarget.length, phraseDt, {
        lagSec: isActive ? 0.24 : 0.12,
        minRate: isActive ? 78 : 160,
        maxRate: isActive ? 540 : 960,
        smoothingSec: isActive ? 0.12 : 0.06,
      });
      velocityRef.current = nextVel;
      const rawCandidate = Math.floor(nextVel.cursor);
      nextLen =
        rawCandidate >= curTarget.length
          ? curTarget.length
          : snapPhraseRevealIndex(curTarget, rawCandidate, prevLen);
      if (nextLen > prevLen) {
        revealedLenRef.current = nextLen;
        if (nextLen > velocityRef.current.cursor) {
          velocityRef.current = { ...velocityRef.current, cursor: nextLen };
        }
        chunksRef.current = appendFadeChunks(chunksRef.current, prevLen, nextLen, now);
        if (
          turnId &&
          (nextLen >= curTarget.length || now - lastLedgerRecordAtRef.current >= 120)
        ) {
          lastLedgerRecordAtRef.current = now;
          recordRevealedText(turnId, streamKey, curTarget.slice(0, nextLen));
        }
      }
    }

    const computed = computeTailFadeSpans(
      chunksRef.current,
      solidEndRef.current,
      nextLen,
      now,
      PACED_FADE_DURATION_MS,
    );
    solidEndRef.current = computed.solidEnd;
    chunksRef.current = computed.chunks;

    const spansChanged = !sameTailFadeSpans(tailSpansRef.current, computed.tailSpans);
    if (spansChanged) {
      tailSpansRef.current = computed.tailSpans;
    }
    if (nextLen !== prevLen || spansChanged) {
      bumpRender();
    }

    const stillRunning = nextLen < curTarget.length || computed.chunks.length > 0;
    if (stillRunning) {
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    } else {
      if (turnId && curTarget.length > 0) {
        recordRevealedText(turnId, streamKey, curTarget);
      }
      if (!isActive && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
    }
  };

  React.useEffect(() => {
    if (!hasStreamedRef.current) {
      if (!active && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
      return;
    }

    if (isAppBackgrounded()) {
      stopLoop();
      const changed =
        revealedLenRef.current !== target.length || tailSpansRef.current.length > 0;
      revealedLenRef.current = target.length;
      velocityRef.current = { cursor: target.length, velocity: 0 };
      solidEndRef.current = target.length;
      chunksRef.current = [];
      tailSpansRef.current = EMPTY_SPANS;
      if (changed) bumpRender();
      if (!active && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
      return;
    }

    const needsWork =
      revealedLenRef.current < target.length || chunksRef.current.length > 0;
    if (!needsWork) {
      if (!active && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
      return;
    }

    if (rafRef.current === 0) {
      lastFrameAtRef.current = 0;
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    }
  }, [active, bumpRender, stopLoop, target]);

  if (!hasStreamedRef.current) {
    return { text: target, flowing: false, tailSpans: EMPTY_SPANS };
  }
  const visibleText =
    revealedLenRef.current >= target.length
      ? target
      : target.slice(0, revealedLenRef.current);
  const currentSpans = tailSpansRef.current;
  const flowing =
    active || revealedLenRef.current < target.length || currentSpans.length > 0;
  return {
    text: visibleText,
    flowing,
    tailSpans: flowing ? currentSpans : EMPTY_SPANS,
  };
}

/** 兼容旧调用方：直接返回可见文本 */
export function useSmoothedText(target: string, active: boolean): string {
  return useFlowingText(target, active).text;
}
