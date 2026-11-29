import React from 'react';

import { isAppBackgrounded, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  easeOutCubic,
  nextWaveBoundary,
  safeRevealIndex,
  type TrailingWave,
} from './reveal';

/** 每一小波新浮现文字从透明到实色定格的缓动时长（毫秒） */
const WAVE_FADE_MS = 280;
/** 按部就班释放小波的稳定节拍（毫秒）：每 34ms 流出 3~4 字，如水流般匀称 */
const WAVE_INTERVAL_MS = 34;
/** 流结束后平滑收尾节拍 */
const DRAIN_WAVE_INTERVAL_MS = 28;
/** 活跃回合内即使首包突发数千字也始终从 0 按部就班流入，不再直接跳过弹出 */
const FRESH_FLOW_START_LIMIT = 4000;
const REJOIN_FLOW_TAIL = 96;

/**
 * 模块级单调高水位记录（按 blockKey 与回合稳定前缀双索引）：
 * 保证任何已经展示过的正文块在后续出现思考/工具块、turn 完成折叠、列表复用或重挂载时，
 * 绝对不会把旧文字重新播一遍流动动画。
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
  flowing: boolean;
  tailWaves: TrailingWave[];
}

/**
 * 按部就班「持续微波流淌」Hook：
 * - 单一持久 RAF 循环（不随每个 delta 反复 cancel/重启），每 ~34ms 匀称释放 3~4 字微波；
 * - 每波独立 280ms 三次缓出（0 -> 1），同时约 7~8 个微波叠加形成连续柔和的水流羽化前沿；
 * - 即使首包突发大段文字也从头按部就班流出来，绝不整段直接弹出；
 * - 单调高水位锁保证穿插思考/工具后已定格上文绝不重播；历史静态会话零开销直接返回全文。
 */
export function useFlowingText(
  target: string,
  active: boolean,
  allowInitialFlow = false,
  blockKey?: string,
  turnKey?: string,
): FlowingTextState {
  // 一旦拿到 >=24 字即冻结稳定的前缀 key，避免随每个字符增长反复抖动
  const prefixKeyRef = React.useRef<string | undefined>(undefined);
  if (!prefixKeyRef.current && turnKey && target.length >= 24) {
    prefixKeyRef.current = `${turnKey}:p:${target.slice(0, 48)}`;
  }
  const prefixKey = prefixKeyRef.current;

  const knownHighWater = readHighWater(blockKey, prefixKey);
  const alreadyRevealedAll = knownHighWater > 0 && knownHighWater >= target.length;

  const initialShouldFlow = (active || allowInitialFlow) && !alreadyRevealedAll;
  const hasStreamedRef = React.useRef(initialShouldFlow);
  if ((active || allowInitialFlow) && target.length > knownHighWater) {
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
  const rafRef = React.useRef<number | null>(null);
  const mountedRef = React.useRef<boolean>(true);
  const targetRef = React.useRef<string>(target);
  const activeRef = React.useRef<boolean>(active);
  const blockKeyRef = React.useRef<string | undefined>(blockKey);
  targetRef.current = target;
  activeRef.current = active;
  blockKeyRef.current = blockKey;

  const [snapshot, setSnapshot] = React.useState<{
    revealedLen: number;
    tailWaves: TrailingWave[];
  }>(() => ({
    revealedLen: initialSettled,
    tailWaves: [],
  }));

  const stopLoop = React.useCallback((): void => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const ensureLoopRunning = React.useCallback((): void => {
    if (rafRef.current !== null || !mountedRef.current) return;

    const tick = (): void => {
      rafRef.current = null;
      if (!mountedRef.current) return;
      const now = Date.now();
      const curTarget = targetRef.current;

      if (isAppBackgrounded()) {
        const fullLen = curTarget.length;
        settledRef.current = fullLen;
        wavesRef.current = [];
        rememberHighWater(blockKeyRef.current, fullLen);
        rememberHighWater(prefixKeyRef.current, fullLen);
        setSnapshot({ revealedLen: fullLen, tailWaves: [] });
        return;
      }

      // 1. 清理已经完成 280ms 渐显的旧微波，并入实色 settledRef
      while (wavesRef.current.length > 0) {
        const head = wavesRef.current[0]!;
        if (now - head.bornAt >= WAVE_FADE_MS) {
          settledRef.current = Math.max(settledRef.current, head.end);
          wavesRef.current.shift();
        } else {
          break;
        }
      }

      // 2. 按部就班释放下一小波（每 34ms 流出 3~4 字，绝不整段突兀弹出）
      const tip =
        wavesRef.current.length > 0
          ? wavesRef.current[wavesRef.current.length - 1]!.end
          : settledRef.current;

      if (tip < curTarget.length) {
        const interval = activeRef.current ? WAVE_INTERVAL_MS : DRAIN_WAVE_INTERVAL_MS;
        if (lastWaveAtRef.current === 0 || now - lastWaveAtRef.current >= interval) {
          const nextEnd = nextWaveBoundary(curTarget, tip, { draining: !activeRef.current });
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

      rememberHighWater(blockKeyRef.current, nextRevealed);
      rememberHighWater(prefixKeyRef.current, nextRevealed);

      const nextTailWaves: TrailingWave[] = wavesRef.current.map((w) => {
        const progress = (now - w.bornAt) / WAVE_FADE_MS;
        const alpha = Math.max(0.04, Math.min(1, easeOutCubic(progress)));
        return { len: w.end - w.start, alpha };
      });

      setSnapshot({ revealedLen: nextRevealed, tailWaves: nextTailWaves });

      if (nextRevealed < curTarget.length || wavesRef.current.length > 0) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopLoop();
    };
  }, [stopLoop]);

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
      stopLoop();
      const fullLen = targetRef.current.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKeyRef.current, fullLen);
      rememberHighWater(prefixKeyRef.current, fullLen);
      setSnapshot((prev) =>
        prev.revealedLen === fullLen && prev.tailWaves.length === 0
          ? prev
          : { revealedLen: fullLen, tailWaves: [] },
      );
    });
  }, [stopLoop]);

  // 新内容到来时仅唤醒持久 RAF 循环，绝不在每个 delta 取消重启循环
  React.useEffect(() => {
    if (!hasStreamedRef.current) {
      const fullLen = target.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKeyRef.current, fullLen);
      rememberHighWater(prefixKeyRef.current, fullLen);
      setSnapshot((prev) =>
        prev.revealedLen === fullLen && prev.tailWaves.length === 0
          ? prev
          : { revealedLen: fullLen, tailWaves: [] },
      );
      return;
    }

    if (isAppBackgrounded()) {
      stopLoop();
      const fullLen = target.length;
      settledRef.current = fullLen;
      wavesRef.current = [];
      rememberHighWater(blockKeyRef.current, fullLen);
      rememberHighWater(prefixKeyRef.current, fullLen);
      setSnapshot({ revealedLen: fullLen, tailWaves: [] });
      return;
    }

    const currentLen =
      wavesRef.current.length > 0
        ? wavesRef.current[wavesRef.current.length - 1]!.end
        : settledRef.current;

    if (currentLen < target.length || wavesRef.current.length > 0) {
      ensureLoopRunning();
    } else {
      rememberHighWater(blockKeyRef.current, target.length);
      rememberHighWater(prefixKeyRef.current, target.length);
    }
  }, [active, ensureLoopRunning, stopLoop, target.length]);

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
