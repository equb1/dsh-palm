/**
 * OTA 热更新封装（expo-updates）。
 *
 * - 开发构建 / Expo Go / web 上没有 expo-updates，所有调用都要能安全降级；
 * - release 安装包里 updates.url 指向 EAS Update（app.json + AndroidManifest）；
 * - 只改 JS / TS / 图片可以热更新；改 Kotlin、权限、原生依赖必须提升
 *   runtimeVersion 并重新打 APK。
 */
import React from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

import { extractReleaseNotesFromManifest } from './appRelease';

export interface UpdateRuntimeInfo {
  supported: boolean;
  enabled: boolean;
  isEmbeddedLaunch: boolean;
  updateId: string | null;
  createdAt: Date | null;
  runtimeVersion: string | null;
  channel: string | null;
  checkAutomatically: string | null;
  appVersion: string | null;
}

export interface UpdateCheckSummary {
  available: boolean;
  updateId?: string;
  createdAt?: string;
  title?: string;
  notes?: string[];
}

export interface UpdateFetchSummary {
  downloaded: boolean;
  updateId?: string;
  createdAt?: string;
  title?: string;
  notes?: string[];
  rolledBack: boolean;
}

function unsupported(): UpdateRuntimeInfo {
  return {
    supported: false,
    enabled: false,
    isEmbeddedLaunch: true,
    updateId: null,
    createdAt: null,
    runtimeVersion: null,
    channel: null,
    checkAutomatically: null,
    appVersion: null,
  };
}

export function updateRuntimeInfo(): UpdateRuntimeInfo {
  if (Platform.OS === 'web') return unsupported();
  try {
    const manifest = Updates.manifest as
      | { extra?: { expoClient?: { version?: string } } }
      | null
      | undefined;
    return {
      supported: true,
      enabled: Boolean(Updates.isEnabled),
      isEmbeddedLaunch: Boolean(Updates.isEmbeddedLaunch),
      updateId: Updates.updateId ?? null,
      createdAt: Updates.createdAt ?? null,
      runtimeVersion: Updates.runtimeVersion ?? null,
      channel: Updates.channel ?? null,
      checkAutomatically: Updates.checkAutomatically ?? null,
      appVersion: manifest?.extra?.expoClient?.version ?? Constants.expoConfig?.version ?? null,
    };
  } catch {
    return unsupported();
  }
}

function manifestMeta(manifest: unknown): {
  updateId?: string;
  createdAt?: string;
  title?: string;
  notes?: string[];
} {
  const value = manifest as { id?: unknown; createdAt?: unknown } | null | undefined;
  const extracted = extractReleaseNotesFromManifest(manifest);
  return {
    ...(typeof value?.id === 'string' ? { updateId: value.id } : {}),
    ...(typeof value?.createdAt === 'string'
      ? { createdAt: value.createdAt }
      : extracted.publishedAt
        ? { createdAt: extracted.publishedAt }
        : {}),
    ...(extracted.title ? { title: extracted.title } : {}),
    ...(extracted.notes.length > 0 ? { notes: extracted.notes } : {}),
  };
}

/** 将 expo-updates 原生状态机回报的 availableUpdate / downloadedUpdate 规整为 UpdateCheckSummary */
export function summarizeNativeExpoUpdate(
  info:
    | {
        updateId?: string;
        createdAt?: Date | string;
        manifest?: Record<string, unknown>;
      }
    | null
    | undefined,
): UpdateCheckSummary | null {
  if (!info) return null;
  const meta = manifestMeta(info.manifest);
  const updateId = (typeof info.updateId === 'string' && info.updateId.trim()) || meta.updateId;
  const createdAt =
    info.createdAt instanceof Date && !Number.isNaN(info.createdAt.getTime())
      ? info.createdAt.toISOString()
      : typeof info.createdAt === 'string' && info.createdAt.trim()
        ? info.createdAt.trim()
        : meta.createdAt;
  return {
    available: true,
    ...(updateId ? { updateId } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(meta.title ? { title: meta.title } : {}),
    ...(meta.notes ? { notes: meta.notes } : {}),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 有没有新版本（只查询，不下载；带 10 秒超时防原生网络挂起锁死按钮） */
export async function checkForUpdate(timeoutMs = 10_000): Promise<UpdateCheckSummary> {
  const info = updateRuntimeInfo();
  if (!info.supported) throw new Error('web 上没有 OTA 热更新');
  if (!info.enabled) {
    throw new Error('当前安装包没有启用热更新（开发构建 / Expo Go 不支持，请安装 release 包）');
  }
  const result = await withTimeout(
    Updates.checkForUpdateAsync(),
    timeoutMs,
    '更新检查超时（network timeout）',
  );
  if (!result.isAvailable) return { available: false };
  return {
    available: true,
    ...manifestMeta(result.manifest),
  };
}

/** 下载新版本；不会立刻重启 */
export async function downloadUpdate(): Promise<UpdateFetchSummary> {
  const info = updateRuntimeInfo();
  if (!info.supported) throw new Error('web 上没有 OTA 热更新');
  if (!info.enabled) throw new Error('当前安装包没有启用热更新');
  const result = await Updates.fetchUpdateAsync();
  if (result.isRollBackToEmbedded) {
    return { downloaded: false, rolledBack: true };
  }
  if (result.isNew === false) return { downloaded: false, rolledBack: false };
  return {
    downloaded: true,
    rolledBack: false,
    ...manifestMeta(result.manifest),
  };
}

/** 重启并应用已下载的更新 */
export async function reloadWithUpdate(): Promise<void> {
  await Updates.reloadAsync();
}

export const nativeUpdatesHookAvailable = typeof Updates.useUpdates === 'function';

/**
 * 订阅 expo-updates 原生状态机：
 * - 启动自动拉取（checkAutomatically: ON_LOAD）下载完新热更新后立刻感知 `isUpdatePending` / `isUpdateAvailable`；
 * - 下载期间实时回传原生 `downloadProgress`（0..1）；
 * - 仅在原生已启用热更新时挂载，确保 Web / 测试 / 开发构建安全降级。
 */
export function NativeUpdatesObserver({
  onProgress,
  onNativeUpdate,
}: {
  onProgress: (progress: number | null) => void;
  onNativeUpdate: (event: {
    pending: boolean;
    summary: UpdateCheckSummary;
  }) => void;
}): null {
  const {
    currentlyRunning,
    isDownloading,
    downloadProgress,
    isUpdatePending,
    isUpdateAvailable,
    downloadedUpdate,
    availableUpdate,
  } = Updates.useUpdates();

  React.useEffect(() => {
    if (!isDownloading) return;
    if (typeof downloadProgress === 'number' && Number.isFinite(downloadProgress)) {
      onProgress(Math.max(0, Math.min(1, downloadProgress)));
    }
  }, [isDownloading, downloadProgress, onProgress]);

  React.useEffect(() => {
    if (isUpdatePending && downloadedUpdate) {
      const runningId = currentlyRunning?.updateId ?? updateRuntimeInfo().updateId;
      if (downloadedUpdate.updateId && runningId && downloadedUpdate.updateId === runningId) {
        return;
      }
      const summary = summarizeNativeExpoUpdate(downloadedUpdate);
      if (summary) onNativeUpdate({ pending: true, summary });
      return;
    }
    if (isUpdateAvailable && availableUpdate) {
      const runningId = currentlyRunning?.updateId ?? updateRuntimeInfo().updateId;
      if (availableUpdate.updateId && runningId && availableUpdate.updateId === runningId) {
        return;
      }
      const summary = summarizeNativeExpoUpdate(availableUpdate);
      if (summary) onNativeUpdate({ pending: false, summary });
    }
  }, [
    availableUpdate,
    currentlyRunning?.updateId,
    downloadedUpdate,
    isUpdateAvailable,
    isUpdatePending,
    onNativeUpdate,
  ]);

  return null;
}

/** 兼容旧名称 */
export function OtaDownloadProgressObserver({
  onProgress,
}: {
  onProgress: (progress: number | null) => void;
}): null {
  const { isDownloading, downloadProgress } = Updates.useUpdates();
  React.useEffect(() => {
    if (!isDownloading) return;
    if (typeof downloadProgress === 'number' && Number.isFinite(downloadProgress)) {
      onProgress(Math.max(0, Math.min(1, downloadProgress)));
    }
  }, [isDownloading, downloadProgress, onProgress]);
  return null;
}

export function updateFailureMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (!raw) return '检查更新失败';
  const lower = raw.toLowerCase();
  // OkHttp/连接被对端关掉时抛的是 “Connection closed” 这类英文；先给一句人话
  if (/connection closed|socket closed|closed by peer|broken pipe|econnreset|econnaborted|连接关闭/.test(lower)) {
    return '暂时连不上更新服务器：请检查手机网络后重试。';
  }
  if (/network|fetch|timeout|econn|enotfound|unable to resolve|no address|host unreachable/.test(lower)) {
    return '暂时连不上更新服务器：请检查手机网络后重试。';
  }
  if (/disabled|development|expo go/i.test(lower)) {
    return '当前安装包未启用在线热更新，请安装正式版 APK。';
  }
  if (/runtime/i.test(lower)) {
    return '当前安装包与最新热更新不兼容，请下载最新完整安装包。';
  }
  if (/no update available|not available/i.test(lower)) {
    return '已经是最新版本。';
  }
  return '检查更新失败，请稍后重试。';
}
