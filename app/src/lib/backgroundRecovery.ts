/**
 * 前后台切换恢复协调：
 *
 * 手机切到后台时，Android / ColorOS 可能冻结 CPU 或网络 Socket，导致单次 HTTP/SSE/WS 请求
 * 静默半开僵死，或在切回前台时才抛出断网/超时。
 * 这里统一记录前后台切换时间点，并提供 `onForegroundResume` 订阅与 `wasBackgroundedSince` 判定，
 * 供轻引擎传输层（快速探活）、provider/agent（无缝续写）及完整引擎重连复用。
 * 不依赖 react-native，可直接跑在 Node 单测里。
 */
let foreground = true;
let daemonMode = false;
let lastBackgroundedAt = 0;
let lastResumedAt = 0;
const foregroundWaiters = new Set<() => void>();
const resumeListeners = new Set<() => void>();

/** 独立 Node 轻守护进程模式：进程自身不受 Activity 生命周期冻结，瞬时网络切换直接在后台重试，永不阻塞等待回前台 */
export function setBackgroundDaemonMode(enabled: boolean): void {
  daemonMode = enabled;
}

export function isBackgroundDaemonMode(): boolean {
  return daemonMode;
}

export function setAppForeground(active: boolean, now = Date.now()): void {
  const prev = foreground;
  foreground = active;
  if (!active) {
    if (prev) lastBackgroundedAt = now;
    return;
  }
  if (!prev) {
    lastResumedAt = now;
  }
  for (const resolve of [...foregroundWaiters]) {
    foregroundWaiters.delete(resolve);
    resolve();
  }
  if (!prev) {
    for (const listener of [...resumeListeners]) {
      try {
        listener();
      } catch {
        // 单个监听异常不影响其他恢复流程
      }
    }
  }
}

export function isAppBackgrounded(): boolean {
  return !foreground;
}

/** 自指定时间戳以来是否曾进入过后台（含当前仍在后台，或刚切回前台） */
export function wasBackgroundedSince(sinceMs: number): boolean {
  if (!foreground) return true;
  return lastBackgroundedAt >= sinceMs || lastResumedAt >= sinceMs;
}

export function getLastForegroundResumeAt(): number {
  return lastResumedAt;
}

/** 订阅“后台 → 前台”切回事件，返回退订函数 */
export function onForegroundResume(listener: () => void): () => void {
  resumeListeners.add(listener);
  return () => {
    resumeListeners.delete(listener);
  };
}

export function resetBackgroundRecoveryForTests(): void {
  foreground = true;
  lastBackgroundedAt = 0;
  lastResumedAt = 0;
  foregroundWaiters.clear();
  resumeListeners.clear();
}

import { nativeSleep } from './host';

export function waitForForeground(
  signal?: AbortSignal,
): Promise<boolean> {
  if (foreground) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      foregroundWaiters.delete(onForeground);
      resolve(ok);
    };
    const onForeground = (): void => finish(true);
    const onAbort = (): void => finish(false);
    // 不设 15 分钟强杀超时：用户切后台再久回来也应继续完成，除非用户主动点击停止（signal.aborted）
    foregroundWaiters.add(onForeground);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 后台安全的异步等待：Android 真机退后台后 RN JavaTimerManager 会冻结 JS setTimeout，
 * 优先走原生 ScheduledExecutor 唤醒 Hermes Promise，测试/Web 环境回退 setTimeout。
 */
export async function backgroundSafeSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const ok = await nativeSleep(ms);
  if (ok) return !signal?.aborted;
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
