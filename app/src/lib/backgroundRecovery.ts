/**
 * 前后台切换恢复协调：
 *
 * 手机切到后台时，Android 可能冻结网络 Socket 导致单次 HTTP 请求抛出断网/中止。
 * 纯前端任务（如轻引擎生图 `fetch`）在检测到当前处于后台时，不应立刻报错结束回合，
 * 而是挂起等待用户回到前台 (`setAppForeground(true)`) 后自动重试一次。
 * 不依赖 react-native，可直接跑在 Node 单测里。
 */
let foreground = true;
const foregroundWaiters = new Set<() => void>();

export function setAppForeground(active: boolean): void {
  foreground = active;
  if (!active) return;
  for (const resolve of [...foregroundWaiters]) {
    foregroundWaiters.delete(resolve);
    resolve();
  }
}

export function isAppBackgrounded(): boolean {
  return !foreground;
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

