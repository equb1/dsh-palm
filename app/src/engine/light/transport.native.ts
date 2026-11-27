/**
 * SSE 传输（Android / iOS）：
 *
 * 1. Android 原生构建优先走 `NativeSseClient`（`HttpURLConnection` 跑在原生后台线程池），
 *    切后台或锁屏后不被 `Activity` / RN `XMLHttpRequest` / JS 定时器冻结切断。
 * 2. iOS / Expo Go / 老版本 APK 自动回退 `XMLHttpRequest` 增量 `responseText`。
 */
import {
  LIGHT_ERROR_HINTS,
  LightRequestError,
  isOffline,
  lightTimeoutMessage,
} from '../../lib/errors';
import { backgroundSafeSleep, onForegroundResume } from '../../lib/backgroundRecovery';
import {
  abortNativeSse,
  hasNativeSse,
  onNativeSseEvent,
  startNativeSse,
} from '../../lib/host';
import { SSE_IDLE_TIMEOUT_MS, type SseHttpResult, type SseRequest } from './transport.shared';

/** 从后台切回前台后，留足 45 秒宽限期（兼容深度思考与联网检索），避免误杀仍在正常生成的连接 */
const FOREGROUND_STALE_GRACE_MS = 45_000;
const FOREGROUND_QUIET_THRESHOLD_MS = 15_000;

let nativeSseSeq = 0;

function offlineError(detail?: string): LightRequestError {
  return isOffline()
    ? new LightRequestError('offline', LIGHT_ERROR_HINTS.offline)
    : new LightRequestError(
        'offline',
        detail
          ? `连不上模型服务（${detail}）：检查手机网络和 Base URL，确认服务在跑。`
          : '连不上模型服务（网络错误）：检查手机网络和 Base URL，确认服务在跑。',
      );
}

async function postSseNative(request: SseRequest, idleMs: number): Promise<SseHttpResult | null> {
  if (!hasNativeSse()) return null;
  nativeSseSeq += 1;
  const reqId = `sse-${Date.now()}-${nativeSseSeq}`;

  return new Promise<SseHttpResult | null>((resolve, reject) => {
    let settled = false;
    let unsubSse: (() => void) | null = null;
    let unsubResume: (() => void) | null = null;
    let resumeToken = 0;
    let lastDataAt = Date.now();

    const clearResumeTimer = (): void => {
      resumeToken += 1;
    };

    const cleanup = (): void => {
      clearResumeTimer();
      unsubSse?.();
      unsubSse = null;
      unsubResume?.();
      unsubResume = null;
      request.signal?.removeEventListener('abort', onAbort);
    };

    const finishResolve = (result: SseHttpResult | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = (): void => {
      void abortNativeSse(reqId);
      finishResolve({ status: 0, statusText: 'aborted' });
    };

    if (request.signal) {
      if (request.signal.aborted) {
        finishReject(new LightRequestError('canceled', LIGHT_ERROR_HINTS.canceled));
        return;
      }
      request.signal.addEventListener('abort', onAbort, { once: true });
    }

    unsubSse = onNativeSseEvent((evt) => {
      if (evt.id !== reqId || settled) return;
      if (evt.type === 'data') {
        if (evt.data) {
          lastDataAt = Date.now();
          clearResumeTimer();
          request.onData(evt.data);
        }
        return;
      }
      if (evt.type === 'end') {
        const status = typeof evt.status === 'number' ? evt.status : 0;
        const statusText = evt.statusText ?? '';
        if (status >= 200 && status < 300) {
          finishResolve({ status, statusText });
        } else if (status === 0 && statusText === 'aborted') {
          finishResolve({ status: 0, statusText: 'aborted' });
        } else {
          finishResolve({
            status,
            statusText,
            errorText: evt.errorText ?? '',
          });
        }
        return;
      }
      if (evt.type === 'error') {
        if (evt.code === 'timeout') {
          finishReject(new LightRequestError('timeout', lightTimeoutMessage(idleMs)));
        } else {
          finishReject(offlineError(evt.message));
        }
      }
    });

    unsubResume = onForegroundResume(() => {
      if (settled) return;
      if (Date.now() - lastDataAt >= FOREGROUND_QUIET_THRESHOLD_MS) {
        clearResumeTimer();
        const myToken = resumeToken;
        const graceMs = Math.min(idleMs, FOREGROUND_STALE_GRACE_MS);
        void backgroundSafeSleep(graceMs, request.signal).then((ok) => {
          if (!ok || settled || myToken !== resumeToken) return;
          void abortNativeSse(reqId);
          finishReject(new LightRequestError('timeout', lightTimeoutMessage(graceMs)));
        });
      }
    });

    void startNativeSse(
      reqId,
      request.url,
      JSON.stringify(request.headers),
      request.body,
      idleMs,
    ).then((started) => {
      if (!started && !settled) {
        // 原生通道不可用（如老 APK）时回退 null 让上层平滑改走 XHR
        finishResolve(null);
      }
    });
  });
}

export async function postSse(request: SseRequest): Promise<SseHttpResult> {
  const idleMs = request.idleTimeoutMs ?? SSE_IDLE_TIMEOUT_MS;
  if (request.signal?.aborted) throw new LightRequestError('canceled', LIGHT_ERROR_HINTS.canceled);

  if (hasNativeSse()) {
    const nativeResult = await postSseNative(request, idleMs);
    if (nativeResult !== null) return nativeResult;
  }

  return new Promise<SseHttpResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let delivered = 0;
    let settled = false;
    let timedOut = false;
    let lastDataAt = Date.now();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const clearIdle = (): void => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };
    const onAbort = (): void => {
      xhr.abort();
    };
    let unsubResume: (() => void) | null = null;
    const cleanup = (): void => {
      clearIdle();
      unsubResume?.();
      unsubResume = null;
      request.signal?.removeEventListener('abort', onAbort);
    };
    const finishResolve = (result: SseHttpResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const finishReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const arm = (timeoutMs = idleMs): void => {
      clearIdle();
      idleTimer = setTimeout(() => {
        timedOut = true;
        // onabort 看到 timedOut 不会把它当用户取消
        xhr.abort();
        finishReject(new LightRequestError('timeout', lightTimeoutMessage(timeoutMs)));
      }, timeoutMs);
    };

    const emitNew = (): void => {
      const text = xhr.responseText ?? '';
      if (text.length > delivered) {
        lastDataAt = Date.now();
        request.onData(text.slice(delivered));
        delivered = text.length;
      }
    };

    unsubResume = onForegroundResume(() => {
      if (settled || timedOut) return;
      if (Date.now() - lastDataAt >= FOREGROUND_QUIET_THRESHOLD_MS) {
        // 切回前台时连接已静默：收紧超时到 6s 探测是否已成为半开僵尸连接
        arm(Math.min(idleMs, FOREGROUND_STALE_GRACE_MS));
      }
    });

    xhr.open('POST', request.url, true);
    for (const [key, value] of Object.entries(request.headers)) {
      xhr.setRequestHeader(key, value);
    }
    xhr.setRequestHeader('Accept', 'text/event-stream');
    // 先兜住“一个字节都没来”的情况；首个分片后改用可重置的 JS 定时器
    xhr.timeout = idleMs;

    xhr.onprogress = () => {
      try {
        xhr.timeout = 0;
      } catch {
        // 某些 RN/ROM 不允许中途改 timeout，忽略即可
      }
      emitNew();
      arm();
    };
    xhr.onload = () => {
      emitNew();
      if (xhr.status >= 200 && xhr.status < 300) {
        finishResolve({ status: xhr.status, statusText: xhr.statusText });
      } else {
        finishResolve({
          status: xhr.status || 0,
          statusText: xhr.statusText,
          errorText: xhr.responseText ?? '',
        });
      }
    };
    xhr.onerror = () => {
      // 空闲超时里的 xhr.abort() 在部分 ROM 上会走 onerror；别把超时误报成断网
      if (timedOut) return;
      finishReject(offlineError());
    };
    xhr.ontimeout = () => {
      timedOut = true;
      finishReject(new LightRequestError('timeout', lightTimeoutMessage(idleMs)));
    };
    xhr.onabort = () => {
      if (timedOut) return;
      // 用户取消：provider 会看 signal，所以这里只要把控制权交回去
      finishResolve({ status: 0, statusText: 'aborted' });
    };

    if (request.signal) {
      if (request.signal.aborted) {
        finishReject(new LightRequestError('canceled', LIGHT_ERROR_HINTS.canceled));
        return;
      }
      request.signal.addEventListener('abort', onAbort, { once: true });
    }

    arm();
    try {
      xhr.send(request.body);
    } catch (error) {
      finishReject(
        error instanceof Error
          ? new LightRequestError('offline', `发送模型请求失败：${error.message}`)
          : new LightRequestError('offline', String(error)),
      );
    }
  });
}
