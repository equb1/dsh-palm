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
let lastBackgroundedAt = 0;
let lastResumedAt = 0;
const foregroundWaiters = new Set<() => void>();
const resumeListeners = new Set<() => void>();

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

export function waitForForeground(
  signal?: AbortSignal,
  maxWaitMs = 15 * 60_000,
): Promise<boolean> {
  if (foreground) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      foregroundWaiters.delete(onForeground);
      resolve(ok);
    };
    const onForeground = (): void => finish(true);
    const onAbort = (): void => finish(false);
    const timer = setTimeout(() => finish(false), maxWaitMs);
    foregroundWaiters.add(onForeground);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
