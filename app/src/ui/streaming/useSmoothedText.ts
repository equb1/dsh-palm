import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  easeOutCubic,
  nextWaveBoundary,
  safeRevealIndex,
  type TrailingWave,
} from './reveal';

/** 每一波新浮现文字从完全透明到实色定格的缓动时长（毫秒），舒缓温润 */
const WAVE_FADE_MS = 460;
/** 活跃流式期间释放新波段的最小间隔（毫秒），形成从容词组级波浪 */
const WAVE_INTERVAL_MS = 62;
/** 流结束后平滑收尾释放间隔，自然定格而不急冲 */
const DRAIN_WAVE_INTERVAL_MS = 42;
/** 首包突发长度阈值：在此以内从头柔润流入；超大重进长文仅对末尾衔接流动 */
const FRESH_FLOW_START_LIMIT = 480;
const REJOIN_FLOW_TAIL = 96;

/**
 * 模块级单调高水位记录（按 blockKey 与回合前缀双索引）：
 * 保证任何已经展示过的正文块在后续出现思考/工具块、turn 完成折叠、列表复用或重挂载时，
 * 绝对不会把旧文字重新播一遍流动动画！
 */
const HIGH_WATER_LIMIT = 300;
const highWaterByKey = new Map<string, number>();

function rememberHighWater(key: string | undefined, len: number): void {
  if (!key || len <= 0) return;
  const prev = highWaterByKey.get(key) ?? 0;
  if (len <= prev) return;
  highWaterByKey.delete(key);
  highWaterByKey.set(key, len);
  if (highWaterByKey.size > HIGH_WATER_LIMIT) {
    const oldest = highWaterByKey.keys().next().value;
    if (oldest !== undefined) highWaterByKey.delete(oldest);
  }
}

function readHighWater(blockKey?: string, prefixKey?: string): number {
  const a = blockKey ? (highWaterByKey.get(blockKey) ?? 0) : 0;
  const b = prefixKey ? (highWaterByKey.get(prefixKey) ?? 0) : 0;
  return Math.max(a, b);
}

interface ActiveWave {
  start: number;
  end: number;
  bornAt: number;
}

export interface FlowingTextState {
  text: string;
  /** 是否仍处于活跃流式或平滑渐显收尾阶段 */
  flowing: boolean;
  /** 按顺序排列的尾部渐显波段（alpha 从接近 1 平滑过渡到接近 0） */
  tailWaves: TrailingWave[];
}

/**
 * Antigravity / Gemini 风格「波浪渐显流淌」Hook：
 * - 按自然词组/意群边界每 ~42ms 释放一波新文字，每波独立从 opacity 0 -> 1 做 340ms 三次缓出显影；
 * - 连续多波叠加形成肉眼可见的柔润墨水流动波浪，零机械逐字打字感、零常驻灰尾巴；
 * - 借助单调高水位缓存，思考/工具穿插或回合结束切换时，已定格的上文绝不重播动画；
 * - 历史会话/静态正文零 RAF、零开销直接返回全文。
 */
export function useFlowingText(
  target: string,
  active: boolean,
  allowInitialFlow = false,
  blockKey?: string,
  turnKey?: string,
): FlowingTextState {
  const prefixKey =
    turnKey && target.length >= 16 ? `${turnKey}:p:${target.slice(0, 48)}` : undefined;
  const knownHighWater = readHighWater(blockKey, prefixKey);
  const alreadyRevealedAll = knownHighWater > 0 && knownHighWater >= target.length;

  const initialShouldFlow = (active || allowInitialFlow) && !alreadyRevealedAll;
  const hasStreamedRef = React.useRef(initialShouldFlow);
  if (active && target.length > knownHighWater) {
    hasStreamedRef.current = true;
  }

  const initialSettled = (() => {
    if (!initialShouldFlow || isAppBackgrounded()) return target.length;
    if (knownHighWater > 0) return Math.min(target.length, knownHighWater);
    if (target.length <= FRESH_FLOW_START_LIMIT) return 0;
    return safeRevealIndex(target, Math.max(0, target.length - REJOIN_FLOW_TAIL));
  })();

  const settledRef = React.useRef<number>(initialSettled);
  const wavesRef = React.useRef<ActiveWave[]>([]);
  const lastWaveAtRef = React.useRef<number>(0);
  const targetRef = React.useRef<string>(target);
  targetRef.current = target;

  const [snapshot, setSnapshot] = React.useState<{
    revealedLen: number;
    tailWaves: TrailingWave[];
  }>(() => ({
    revealedLen: initialSettled,
    tailWaves: [],
  }));

  // target 缩短/被替换时立刻同步，避免切回合或纠错重写残留旧切片
  if (target.length < settledRef.current) {
    settledRef.current = target.length;
    wavesRef.current = [];
    if (snapshot.revealedLen !== target.length || snapshot.tailWaves.length > 0) {
      setSnapshot({ revealedLen: target.length, tailWaves: [] });
    }
  }

  // 从后台切回前台时，直接把后台已产出的文本一次性实色定格上屏
  React.useEffect(() => {
    return onForegroundResume(() => {
      const fullLen = targetRef.current.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKey, fullLen);
      rememberHighWater(prefixKey, fullLen);
      setSnapshot((prev) =>
        prev.revealedLen === fullLen && prev.tailWaves.length === 0
          ? prev
          : { revealedLen: fullLen, tailWaves: [] },
      );
    });
  }, [blockKey, prefixKey]);

  // 静态历史正文直接对齐并记录高水位，绝不重播动画
  React.useEffect(() => {
    if (!hasStreamedRef.current) {
      const fullLen = target.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKey, fullLen);
      rememberHighWater(prefixKey, fullLen);
      setSnapshot((prev) =>
        prev.revealedLen === fullLen && prev.tailWaves.length === 0
          ? prev
          : { revealedLen: fullLen, tailWaves: [] },
      );
    }
  }, [blockKey, prefixKey, target.length]);

  React.useEffect(() => {
    if (!hasStreamedRef.current) return;

    const currentLen =
      wavesRef.current.length > 0
        ? wavesRef.current[wavesRef.current.length - 1]!.end
        : settledRef.current;

    if (isAppBackgrounded()) {
      const fullLen = target.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKey, fullLen);
      rememberHighWater(prefixKey, fullLen);
      setSnapshot({ revealedLen: fullLen, tailWaves: [] });
      return;
    }

    // 所有文本已释放且全部波段均已定格（无残余渐显） -> 零 RAF 空转
    if (currentLen >= target.length && wavesRef.current.length === 0) {
      rememberHighWater(blockKey, target.length);
      rememberHighWater(prefixKey, target.length);
      return;
    }

    let raf = 0;
    let cancelled = false;

    const tick = (): void => {
      if (cancelled) return;
      const now = Date.now();
      const curTarget = targetRef.current;

      // 1. 清理已经完成 340ms 渐显的旧波段，并入实色 settledRef
      while (wavesRef.current.length > 0) {
        const head = wavesRef.current[0]!;
        if (now - head.bornAt >= WAVE_FADE_MS) {
          settledRef.current = Math.max(settledRef.current, head.end);
          wavesRef.current.shift();
        } else {
          break;
        }
      }

      // 2. 按自然词组节奏释放下一波新文字
      const tip =
        wavesRef.current.length > 0
          ? wavesRef.current[wavesRef.current.length - 1]!.end
          : settledRef.current;

      if (tip < curTarget.length) {
        const interval = active ? WAVE_INTERVAL_MS : DRAIN_WAVE_INTERVAL_MS;
        if (wavesRef.current.length === 0 || now - lastWaveAtRef.current >= interval) {
          const nextEnd = nextWaveBoundary(curTarget, tip, { draining: !active });
          if (nextEnd > tip) {
            wavesRef.current.push({ start: tip, end: nextEnd, bornAt: now });
            lastWaveAtRef.current = now;
          }
        }
      }

      const nextRevealed =
        wavesRef.current.length > 0
          ? wavesRef.current[wavesRef.current.length - 1]!.end
          : Math.min(curTarget.length, settledRef.current);

      rememberHighWater(blockKey, nextRevealed);
      rememberHighWater(prefixKey, nextRevealed);

      const nextTailWaves: TrailingWave[] = wavesRef.current.map((w) => {
        const progress = (now - w.bornAt) / WAVE_FADE_MS;
        // 最小 0.04 避免首帧跳变，三次缓出平滑到 1.0
        const alpha = Math.max(0.04, Math.min(1, easeOutCubic(progress)));
        return { len: w.end - w.start, alpha };
      });

      setSnapshot({ revealedLen: nextRevealed, tailWaves: nextTailWaves });

      if (nextRevealed < curTarget.length || wavesRef.current.length > 0) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
    };
  }, [active, blockKey, prefixKey, target]);

  if (!hasStreamedRef.current) {
    return { text: target, flowing: false, tailWaves: [] };
  }
  const clampedLen = Math.min(target.length, snapshot.revealedLen);
  const text = clampedLen >= target.length ? target : target.slice(0, clampedLen);
  const flowing = active || clampedLen < target.length || snapshot.tailWaves.length > 0;
  return { text, flowing, tailWaves: snapshot.tailWaves };
}

/** 兼容旧调用方：仅返回平滑揭示后的可见字符串 */
export function useSmoothedText(target: string, active: boolean): string {
  return useFlowingText(target, active).text;
}
