import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  appendFadeChunks,
  CHUNK_FADE_DURATION_MS,
  computeTailFadeSpans,
  lookupRevealedLength,
  recordRevealedText,
  sameTailFadeSpans,
  type ChunkFadeEntry,
  type TailFadeSpan,
} from './reveal';

/** 首次挂载且处于活跃流式时，在此长度内的首包做柔光淡入；超长说明是切回进行中的长会话，直接实色展示 */
const FRESH_BLOOM_LIMIT = 240;
/** 约 30fps（30ms/帧）刷新透明度：360ms 内约 12 级细腻淡入，视觉丝滑且相比 60fps 减半桥接开销 */
const FADE_TICK_INTERVAL_MS = 30;
const EMPTY_SPANS: TailFadeSpan[] = [];

export interface FlowingStreamMeta {
  turnId?: string;
  streamKey?: string;
  /** 本段正文全部淡入定格（不再活跃且无残留淡入片段）时的回调 */
  onSettled?: () => void;
}

export interface FlowingTextState {
  /** 始终为完整已到达文本（无打字机队列滞后，消除「急迫追赶」与「按钮提前抢跑」） */
  text: string;
  /** 是否仍处于活跃流式或末尾淡入收尾中 */
  flowing: boolean;
  /** 末尾最近 ~360ms 到达片段的独立柔光淡入表（空数组表示全部 100% 实色定格） */
  tailSpans: TailFadeSpan[];
}

/**
 * Antigravity 式原地柔光淡入流式 Hook：
 * - 历史静态正文（`active` 从未为 true）零 RAF、零淡入、直接返回全文；
 * - 新到达的词句按模型真实节奏原地就位，仅对刚到达片段做 360ms cubic-out 柔光淡入（0.06 → 1.0）；
 * - 穿插思考/工具或回合完成重排时，通过回合台账直接锁定已显影文本为实色，绝不重播旧文字动画；
 * - 流结束后无积压排队，末段在 <=360ms 内优雅定格并触发 `onSettled`，让操作按钮不提前抢跑。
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

  // 计算挂载初始状态：已在回合台账中的旧正文直接 100% 实色，绝不重播
  const initState = React.useRef<{
    solidEnd: number;
    trackedEnd: number;
    chunks: ChunkFadeEntry[];
    tailSpans: TailFadeSpan[];
  } | null>(null);

  if (initState.current === null) {
    const now = Date.now();
    const remembered = lookupRevealedLength(turnId, streamKey, target);
    if (remembered !== null) {
      const solid = Math.min(target.length, remembered);
      const chunks =
        active && !isAppBackgrounded() && target.length > solid
          ? appendFadeChunks([], solid, target.length, now)
          : [];
      const computed =
        chunks.length > 0
          ? computeTailFadeSpans(chunks, solid, target.length, now, CHUNK_FADE_DURATION_MS)
          : { solidEnd: target.length, chunks: [], tailSpans: EMPTY_SPANS };
      initState.current = {
        solidEnd: computed.solidEnd,
        trackedEnd: target.length,
        chunks: computed.chunks,
        tailSpans: computed.tailSpans,
      };
    } else if (active && !isAppBackgrounded() && target.length > 0 && target.length <= FRESH_BLOOM_LIMIT) {
      const chunks = appendFadeChunks([], 0, target.length, now);
      const computed = computeTailFadeSpans(chunks, 0, target.length, now, CHUNK_FADE_DURATION_MS);
      initState.current = {
        solidEnd: computed.solidEnd,
        trackedEnd: target.length,
        chunks: computed.chunks,
        tailSpans: computed.tailSpans,
      };
    } else {
      initState.current = {
        solidEnd: target.length,
        trackedEnd: target.length,
        chunks: [],
        tailSpans: EMPTY_SPANS,
      };
    }
  }

  const solidEndRef = React.useRef(initState.current.solidEnd);
  const trackedEndRef = React.useRef(initState.current.trackedEnd);
  const chunksRef = React.useRef<ChunkFadeEntry[]>(initState.current.chunks);
  const [tailSpans, setTailSpans] = React.useState<TailFadeSpan[]>(initState.current.tailSpans);
  const tailSpansRef = React.useRef<TailFadeSpan[]>(initState.current.tailSpans);

  const targetRef = React.useRef(target);
  targetRef.current = target;
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const rafRef = React.useRef<number>(0);
  const lastFrameAtRef = React.useRef<number>(0);
  const unmountedRef = React.useRef(false);
  const settledNotifiedRef = React.useRef(false);

  const stopLoop = React.useCallback((): void => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const commitTailSpans = React.useCallback((next: TailFadeSpan[]): void => {
    if (sameTailFadeSpans(tailSpansRef.current, next)) return;
    tailSpansRef.current = next;
    setTailSpans(next);
  }, []);

  // 同步检测 target 长度变化：在 render 阶段把新到达的 delta 入队为柔和淡入 chunk
  if (target.length < trackedEndRef.current) {
    // 文本被替换/缩短：立刻对齐为实色
    solidEndRef.current = target.length;
    trackedEndRef.current = target.length;
    chunksRef.current = [];
    if (tailSpansRef.current.length > 0) {
      tailSpansRef.current = EMPTY_SPANS;
      setTailSpans(EMPTY_SPANS);
    }
  } else if (target.length > trackedEndRef.current) {
    if (hasStreamedRef.current && !isAppBackgrounded()) {
      const now = Date.now();
      const nextChunks = appendFadeChunks(chunksRef.current, trackedEndRef.current, target.length, now);
      const computed = computeTailFadeSpans(
        nextChunks,
        solidEndRef.current,
        target.length,
        now,
        CHUNK_FADE_DURATION_MS,
      );
      solidEndRef.current = computed.solidEnd;
      chunksRef.current = computed.chunks;
      trackedEndRef.current = target.length;
      settledNotifiedRef.current = false;
      if (!sameTailFadeSpans(tailSpansRef.current, computed.tailSpans)) {
        tailSpansRef.current = computed.tailSpans;
        setTailSpans(computed.tailSpans);
      }
    } else {
      solidEndRef.current = target.length;
      trackedEndRef.current = target.length;
      chunksRef.current = [];
      if (tailSpansRef.current.length > 0) {
        tailSpansRef.current = EMPTY_SPANS;
        setTailSpans(EMPTY_SPANS);
      }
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

  // 持续登记已展示文本到回合台账，避免后续思考/工具穿插或终态重排引起旧正文重播
  React.useEffect(() => {
    if (!turnId || target.length === 0) return;
    recordRevealedText(turnId, streamKey, target);
  }, [streamKey, target, turnId]);

  // 从后台切回前台时立即全部定格实色，防止后台挂起的淡入残留半透明
  React.useEffect(() => {
    return onForegroundResume(() => {
      stopLoop();
      const len = targetRef.current.length;
      solidEndRef.current = len;
      trackedEndRef.current = len;
      chunksRef.current = [];
      commitTailSpans(EMPTY_SPANS);
      if (!activeRef.current && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
    });
  }, [commitTailSpans, stopLoop]);

  const tickRef = React.useRef<() => void>(() => {});
  tickRef.current = (): void => {
    rafRef.current = 0;
    if (unmountedRef.current) return;

    const now = Date.now();
    if (lastFrameAtRef.current > 0 && now - lastFrameAtRef.current < FADE_TICK_INTERVAL_MS) {
      if (chunksRef.current.length > 0) {
        rafRef.current = requestAnimationFrame(() => tickRef.current());
      }
      return;
    }
    lastFrameAtRef.current = now;

    const computed = computeTailFadeSpans(
      chunksRef.current,
      solidEndRef.current,
      targetRef.current.length,
      now,
      CHUNK_FADE_DURATION_MS,
    );
    solidEndRef.current = computed.solidEnd;
    chunksRef.current = computed.chunks;
    commitTailSpans(computed.tailSpans);

    if (computed.chunks.length > 0) {
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    } else if (!activeRef.current && !settledNotifiedRef.current) {
      settledNotifiedRef.current = true;
      onSettledRef.current?.();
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
      solidEndRef.current = target.length;
      trackedEndRef.current = target.length;
      chunksRef.current = [];
      commitTailSpans(EMPTY_SPANS);
      if (!active && !settledNotifiedRef.current) {
        settledNotifiedRef.current = true;
        onSettledRef.current?.();
      }
      return;
    }

    if (chunksRef.current.length === 0) {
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
  }, [active, commitTailSpans, stopLoop, target]);

  if (!hasStreamedRef.current) {
    return { text: target, flowing: false, tailSpans: EMPTY_SPANS };
  }
  const flowing = active || tailSpans.length > 0;
  return { text: target, flowing, tailSpans: flowing ? tailSpans : EMPTY_SPANS };
}

/** 兼容旧调用方：直接返回可见文本 */
export function useSmoothedText(target: string, active: boolean): string {
  return useFlowingText(target, active).text;
}
