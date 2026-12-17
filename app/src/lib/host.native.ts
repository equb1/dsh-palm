import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * 原生宿主服务的 JS 封装。
 *
 * 只在 Android 的原生构建里存在（`DshPalmHost`）；Expo Go / web 里没有，
 * 所以全部调用都要能安全降级——拿不到就当"这台设备不支持本机引擎"。
 */

export interface HostStatus {
  engine: 'stopped' | 'starting' | 'ready' | 'failed';
  bridge: 'stopped' | 'starting' | 'ready' | 'failed';
  port: number;
  error: string | null;
  since: number;
  /** 当前这一步（解压 / 启动引擎 / 就绪） */
  phase?: string;
  /** 0–100，-1 表示不确定 */
  progress?: number;
  /** 桥启动时吐出的 6 位配对码 */
  pairCode?: string | null;
}

export interface DiscoveredHost {
  id: string;
  name: string;
  host: string;
  port: number;
  kind: 'phone' | 'desktop' | 'server' | string;
  fingerprint?: string;
  version?: string;
}

interface HostNativeModule {
  start(engineCmd: string | null, bridgeCmd: string | null, port: number): Promise<boolean>;
  stop(): Promise<boolean>;
  status(): Promise<HostStatus>;
  logs(): Promise<string[]>;
  appendLog?(line: string): void;
  isBatteryWhitelisted(): Promise<boolean>;
  openBatterySettings(): Promise<boolean>;
  setSafeModeNext(enabled: boolean): Promise<boolean>;
  readUiCache?(): Promise<string | null>;
  writeUiCache?(json: string): Promise<boolean>;
  getInitialNotificationSession?(): Promise<string | null>;
  /** 当前有没有回合在跑（onTrimMemory 回收 proot 时用） */
  setRunActive?(active: boolean): Promise<boolean>;
  setBackgroundKeepaliveEnabled?(enabled: boolean): Promise<boolean>;
  ensureLightDaemon?(
    setupJson: string,
    installIfMissing: boolean,
  ): Promise<{ ok: boolean; wsUrl?: string; installing?: boolean; error?: string }>;
  configureLightDaemon?(setupJson: string): Promise<boolean>;
  updateRunProgress?(text: string | null, progress: number): Promise<boolean>;
  nativeSleep?(ms: number): Promise<boolean>;
  nativeHttpFetch?(
    url: string,
    method: string,
    headersJson: string,
    body: string | null,
    timeoutMs: number,
  ): Promise<NativeHttpResponse>;
  requestAudioPermission?(): Promise<boolean>;
  startAudioRecord?(): Promise<boolean>;
  stopAudioRecord?(): Promise<{ path: string; uri: string; bytes: number; durationMs: number } | null>;
  playAudioFile?(pathOrUri: string): Promise<boolean>;
  stopAudioPlayback?(): Promise<boolean>;
  /** 充电 / WiFi 状态（智能预热用） */
  deviceConditions?(): Promise<{ charging: boolean; wifi: boolean }>;
  /** 分享一个工作区文件（content:// URI，由 expo File.contentUri 生成） */
  shareFile?(contentUri: string, mime: string | null, title: string | null): Promise<boolean>;
  /** M3.2 局域网发现 */
  requestLanPermission?(): Promise<boolean>;
  discoverLanHosts?(timeoutMs: number): Promise<DiscoveredHost[]>;
  stopLanDiscovery?(): Promise<boolean>;
  requestPinWidget?(): Promise<boolean>;
  requestPinShortcut?(): Promise<boolean>;
  requestAddTile?(): Promise<boolean>;
  openAppSettings?(): Promise<boolean>;
  openShortcutPermissionSettings?(): Promise<boolean>;
  getSystemEntryStatus?(): Promise<{ widgetCount: number; overlayAllowed: boolean; floatingPetActive?: boolean } | null>;
  isOverlayPermissionGranted?(): Promise<boolean>;
  requestOverlayPermission?(): Promise<boolean>;
  setFloatingPetEnabled?(enabled: boolean, role: string | null, state: string | null): Promise<boolean>;
  setFloatingPetVisible?(visible: boolean): Promise<boolean>;
  getFloatingPetStatus?(): Promise<{ isShowing: boolean; allowed: boolean; role: string; state: string } | null>;
  captureAndShareView?(reactTag: number, title: string | null): Promise<boolean>;
  captureAndSaveView?(reactTag: number, title: string | null): Promise<string>;
  syncDshAccountGrant?(token: string | null, deviceId: string | null): Promise<boolean>;
  getBottomInsetDp?(): Promise<number>;
  startNativeSse?(
    id: string,
    url: string,
    headersJson: string,
    body: string,
    idleTimeoutMs: number,
  ): Promise<boolean>;
  abortNativeSse?(id: string): Promise<boolean>;
  getDshRuntimeInfo?(): Promise<DshRuntimeInfo | null>;
  installDshRuntimeOverride?(
    url: string,
    version: string,
    sha256: string,
    pluginCompatUrl: string | null,
  ): Promise<{ ok: boolean; version?: string; error?: string }>;
  rollbackDshRuntimeOverride?(): Promise<boolean>;
  readCachedPluginCatalog?(): Promise<string | null>;
  getRuntimeStorageStats?(): Promise<{
    totalBytes: number;
    reclaimableBytes: number;
    fullInstalled: boolean;
    lightBaseInstalled: boolean;
  } | null>;
  clearFullRuntimeCache?(): Promise<{ ok: boolean; freedBytes: number; message?: string }>;
  getStorageBreakdown?(): Promise<StorageBreakdown | null>;
  clearStorageBucket?(bucket: StorageBucketId): Promise<{ ok: boolean; freedBytes: number; message?: string }>;
  getBackgroundHealth?(): Promise<BackgroundHealthSnapshot | null>;
  openNotificationSettings?(): Promise<boolean>;
  openOemBackgroundSettings?(): Promise<boolean>;
  downloadAndInstallApk?(
    apkUrl: string,
    version: string,
    expectedSha256: string | null,
  ): Promise<ApkInstallResult>;
  installDownloadedApk?(apkPath: string): Promise<ApkInstallResult>;
  cancelApkDownload?(): Promise<boolean>;
}

import type { BackgroundHealthSnapshot } from './backgroundHealth';
import type { ApkDownloadProgress, ApkInstallResult, StorageBreakdown, StorageBucketId } from './host';
export type { ApkDownloadProgress, ApkInstallResult, StorageBreakdown, StorageBucketId };

export interface DshRuntimeInfo {
  bundledVersion: string;
  activeVersion: string;
  overrideVersion: string | null;
  overrideHealthy: boolean;
  hasPluginCatalog: boolean;
}

export interface DshUpdateProgress {
  phase: string;
  progress: number;
  version: string;
}

const native: HostNativeModule | null =
  Platform.OS === 'android' ? ((NativeModules.DshPalmHost as HostNativeModule | undefined) ?? null) : null;

/** 这台设备能不能自己起引擎 */
export const hostAvailable = native !== null;

/** 设备条件：只有「智能预热」档用 */
export interface DeviceConditions {
  charging: boolean;
  wifi: boolean;
}

export interface NativeHttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string;
  text: string;
  error?: string;
}

/** 告诉原生层当前有没有回合在跑；老 APK 没这个方法时静默跳过 */
export async function setHostRunActive(active: boolean): Promise<boolean> {
  if (!native?.setRunActive) return false;
  try {
    return await native.setRunActive(active);
  } catch {
    return false;
  }
}

export async function setHostBackgroundKeepaliveEnabled(enabled: boolean): Promise<boolean> {
  if (!native?.setBackgroundKeepaliveEnabled) return false;
  try {
    return await native.setBackgroundKeepaliveEnabled(enabled);
  } catch {
    return false;
  }
}

export interface LightDaemonStatus {
  ok: boolean;
  wsUrl?: string;
  installing?: boolean;
  error?: string;
}

export async function ensureNativeLightDaemon(
  setupJson: string,
  installIfMissing = true,
): Promise<LightDaemonStatus | null> {
  if (!native?.ensureLightDaemon) return null;
  try {
    return await native.ensureLightDaemon(setupJson, installIfMissing);
  } catch (err) {
    return {
      ok: false,
      installing: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function configureNativeLightDaemon(setupJson: string): Promise<boolean> {
  if (!native?.configureLightDaemon) return false;
  try {
    return await native.configureLightDaemon(setupJson);
  } catch {
    return false;
  }
}

export function hasNativeBackgroundHttp(): boolean {
  return typeof native?.nativeHttpFetch === 'function';
}

export async function nativeSleep(ms: number): Promise<boolean> {
  if (!native?.nativeSleep) return false;
  try {
    return await native.nativeSleep(Math.max(1, Math.trunc(ms)));
  } catch {
    return false;
  }
}

export async function nativeHttpFetch(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | null,
  timeoutMs: number,
): Promise<NativeHttpResponse | null> {
  if (!native?.nativeHttpFetch) return null;
  try {
    return await native.nativeHttpFetch(
      url,
      method,
      JSON.stringify(headers),
      body,
      Math.max(2_000, Math.trunc(timeoutMs)),
    );
  } catch {
    return null;
  }
}

export async function updateHostRunProgress(text: string, progress = -1): Promise<boolean> {
  if (!native?.updateRunProgress) return false;
  try {
    return await native.updateRunProgress(text, Math.trunc(progress));
  } catch {
    return false;
  }
}

export function onHostStopRunRequest(listener: () => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmStopRun', listener);
  return () => sub.remove();
}

export interface CapturedScreenshot {
  ts: number;
  uri?: string;
  name?: string;
  mime?: string;
  bytes?: number;
}

export function onScreenshotCaptured(listener: (shot: CapturedScreenshot) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmScreenshotCaptured', (payload: unknown) => {
    const raw = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    listener({
      ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
      ...(typeof raw.uri === 'string' && raw.uri ? { uri: raw.uri } : {}),
      ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
      ...(typeof raw.mime === 'string' && raw.mime ? { mime: raw.mime } : {}),
      ...(typeof raw.bytes === 'number' && raw.bytes > 0 ? { bytes: raw.bytes } : {}),
    });
  });
  return () => sub.remove();
}

/** 读充电 / WiFi 状态；问不到返回 null（智能预热就不会触发） */
export async function deviceConditions(): Promise<DeviceConditions | null> {
  if (!native?.deviceConditions) return null;
  try {
    const result = await native.deviceConditions();
    if (!result || typeof result.charging !== 'boolean' || typeof result.wifi !== 'boolean') return null;
    return { charging: result.charging, wifi: result.wifi };
  } catch {
    return null;
  }
}

export async function requestLanPermission(): Promise<boolean> {
  if (!native?.requestLanPermission) return false;
  try {
    return await native.requestLanPermission();
  } catch {
    return false;
  }
}

export async function discoverLanHosts(timeoutMs = 10000): Promise<DiscoveredHost[]> {
  if (!native?.discoverLanHosts) return [];
  try {
    const list = await native.discoverLanHosts(timeoutMs);
    if (!Array.isArray(list)) return [];
    return list.filter((item) => {
      if (!item || !item.host || !(item.port > 0)) return false;
      if (item.kind === 'phone') return false;
      const h = item.host.trim();
      if (!h || h === 'localhost' || h === '::1' || h.startsWith('127.')) return false;
      return true;
    });
  } catch {
    return [];
  }
}

export async function stopLanDiscovery(): Promise<boolean> {
  if (!native?.stopLanDiscovery) return false;
  try {
    return await native.stopLanDiscovery();
  } catch {
    return false;
  }
}

export async function requestPinWidget(): Promise<boolean> {
  if (!native?.requestPinWidget) return false;
  try {
    return await native.requestPinWidget();
  } catch {
    return false;
  }
}

export async function requestPinShortcut(): Promise<boolean> {
  if (!native?.requestPinShortcut) return false;
  try {
    return await native.requestPinShortcut();
  } catch {
    return false;
  }
}

export async function openAppSettings(): Promise<boolean> {
  if (!native?.openAppSettings) return false;
  try {
    return await native.openAppSettings();
  } catch {
    return false;
  }
}

export async function openShortcutPermissionSettings(): Promise<boolean> {
  if (native?.openShortcutPermissionSettings) {
    try {
      return await native.openShortcutPermissionSettings();
    } catch {
      // 回退到应用详情页
    }
  }
  return openAppSettings();
}

export async function requestAddTile(): Promise<boolean> {
  if (!native?.requestAddTile) return false;
  try {
    return await native.requestAddTile();
  } catch {
    return false;
  }
}

export async function systemEntryStatus(): Promise<{
  widgetCount: number;
  overlayAllowed: boolean;
  floatingPetActive?: boolean;
} | null> {
  if (!native?.getSystemEntryStatus) return null;
  try {
    return await native.getSystemEntryStatus();
  } catch {
    return null;
  }
}

export async function isOverlayPermissionGranted(): Promise<boolean> {
  if (!native?.isOverlayPermissionGranted) return false;
  try {
    return await native.isOverlayPermissionGranted();
  } catch {
    return false;
  }
}

export async function requestOverlayPermission(): Promise<boolean> {
  if (!native?.requestOverlayPermission) return false;
  try {
    return await native.requestOverlayPermission();
  } catch {
    return false;
  }
}

export async function setFloatingPetEnabled(
  enabled: boolean,
  role?: string,
  state?: string,
): Promise<boolean> {
  if (!native?.setFloatingPetEnabled) return false;
  try {
    return await native.setFloatingPetEnabled(enabled, role ?? null, state ?? null);
  } catch {
    return false;
  }
}

export async function setFloatingPetVisible(visible: boolean): Promise<boolean> {
  if (!native?.setFloatingPetVisible) return false;
  try {
    return await native.setFloatingPetVisible(visible);
  } catch {
    return false;
  }
}

export async function getFloatingPetStatus(): Promise<{
  isShowing: boolean;
  allowed: boolean;
  role: string;
  state: string;
} | null> {
  if (!native?.getFloatingPetStatus) return null;
  try {
    return await native.getFloatingPetStatus();
  } catch {
    return null;
  }
}

export async function captureAndShareView(reactTag: number, title?: string): Promise<boolean> {
  if (!native?.captureAndShareView) return false;
  try {
    return await native.captureAndShareView(reactTag, title ?? null);
  } catch {
    return false;
  }
}

export async function captureAndSaveView(reactTag: number, title?: string): Promise<boolean> {
  if (!native?.captureAndSaveView) return false;
  try {
    const res = await native.captureAndSaveView(reactTag, title ?? null);
    return Boolean(res);
  } catch {
    return false;
  }
}

export async function startHost(options?: {
  engineCmd?: string;
  bridgeCmd?: string;
  port?: number;
}): Promise<boolean> {
  if (!native) return false;
  return await native.start(options?.engineCmd ?? null, options?.bridgeCmd ?? null, options?.port ?? 8788);
}

export async function stopHost(): Promise<boolean> {
  if (!native) return false;
  return await native.stop();
}

export async function hostStatus(): Promise<HostStatus | null> {
  if (!native) return null;
  return await native.status();
}

export async function hostBatteryWhitelisted(): Promise<boolean | null> {
  if (!native) return null;
  try {
    return await native.isBatteryWhitelisted();
  } catch {
    return null;
  }
}

export async function openHostBatterySettings(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.openBatterySettings();
  } catch {
    return false;
  }
}

export async function hostBackgroundHealth(): Promise<BackgroundHealthSnapshot | null> {
  if (!native?.getBackgroundHealth) return null;
  try {
    return await native.getBackgroundHealth();
  } catch {
    return null;
  }
}

export async function openHostNotificationSettings(): Promise<boolean> {
  if (!native?.openNotificationSettings) return openAppSettings();
  try {
    return await native.openNotificationSettings();
  } catch {
    return openAppSettings();
  }
}

export async function openHostOemBackgroundSettings(): Promise<boolean> {
  if (!native?.openOemBackgroundSettings) return openHostBatterySettings();
  try {
    return await native.openOemBackgroundSettings();
  } catch {
    return openHostBatterySettings();
  }
}

export async function setHostSafeModeNext(enabled: boolean): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.setSafeModeNext(enabled);
  } catch {
    return false;
  }
}

export async function hostLogs(): Promise<string[]> {
  if (!native) return [];
  return await native.logs();
}

export function appendHostLog(line: string): void {
  if (!line.trim()) return;
  try {
    native?.appendLog?.(line);
  } catch {
    // ignore
  }
}

/** 原生分享工作区文件；老 APK 没有 shareFile 时返回 false，由调用方提示 */
export async function shareWorkspaceFileNative(
  contentUri: string,
  mime?: string | null,
  title?: string | null,
): Promise<boolean> {
  if (!native?.shareFile) return false;
  try {
    return await native.shareFile(contentUri, mime ?? null, title ?? null);
  } catch {
    return false;
  }
}

export async function readHostUiCache(): Promise<string | null> {
  if (!native?.readUiCache) return null;
  try {
    return await native.readUiCache();
  } catch {
    return null;
  }
}

export async function writeHostUiCache(json: string): Promise<boolean> {
  if (!native?.writeUiCache) return false;
  try {
    return await native.writeUiCache(json);
  } catch {
    return false;
  }
}

export async function getInitialNotificationSession(): Promise<string | null> {
  if (!native?.getInitialNotificationSession) return null;
  try {
    return await native.getInitialNotificationSession();
  } catch {
    return null;
  }
}

/** 同步写账号凭据到 .credentials.yaml 并设 0600 */
export async function syncDshAccountGrant(
  token: string | null,
  deviceId: string | null = null,
): Promise<boolean> {
  if (!native?.syncDshAccountGrant) return false;
  try {
    return await native.syncDshAccountGrant(token, deviceId);
  } catch {
    return false;
  }
}

export async function getBottomInsetDp(): Promise<number> {
  if (!native?.getBottomInsetDp) return 24;
  try {
    const value = await native.getBottomInsetDp();
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 24;
  } catch {
    return 24;
  }
}

export interface NativeSseEventPayload {
  id: string;
  type: 'data' | 'end' | 'error';
  data?: string;
  status?: number;
  statusText?: string;
  errorText?: string;
  code?: 'timeout' | 'offline' | string;
  message?: string;
}

export function hasNativeSse(): boolean {
  return Boolean(native?.startNativeSse && native?.abortNativeSse);
}

export async function startNativeSse(
  id: string,
  url: string,
  headersJson: string,
  body: string,
  idleTimeoutMs: number,
): Promise<boolean> {
  if (!native?.startNativeSse) return false;
  try {
    return await native.startNativeSse(id, url, headersJson, body, idleTimeoutMs);
  } catch {
    return false;
  }
}

export async function abortNativeSse(id: string): Promise<boolean> {
  if (!native?.abortNativeSse) return false;
  try {
    return await native.abortNativeSse(id);
  } catch {
    return false;
  }
}

export function onNativeSseEvent(listener: (event: NativeSseEventPayload) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmSseEvent', (raw: NativeSseEventPayload) => {
    if (raw && typeof raw.id === 'string' && typeof raw.type === 'string') {
      listener(raw);
    }
  });
  return () => sub.remove();
}

export function onFloatingPetClosed(listener: () => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmFloatingPetClosed', () => listener());
  return () => sub.remove();
}

export async function getDshRuntimeInfo(): Promise<DshRuntimeInfo | null> {
  if (!native?.getDshRuntimeInfo) return null;
  try {
    return await native.getDshRuntimeInfo();
  } catch {
    return null;
  }
}

export async function installDshRuntimeOverride(
  url: string,
  version: string,
  sha256: string,
  pluginCompatUrl?: string | null,
): Promise<{ ok: boolean; version?: string; error?: string }> {
  if (!native?.installDshRuntimeOverride) {
    return { ok: false, error: '当前安装包版本不支持 DSH 运行时热更新' };
  }
  try {
    return await native.installDshRuntimeOverride(url, version, sha256, pluginCompatUrl ?? null);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function rollbackDshRuntimeOverride(): Promise<boolean> {
  if (!native?.rollbackDshRuntimeOverride) return false;
  try {
    return await native.rollbackDshRuntimeOverride();
  } catch {
    return false;
  }
}

export async function readCachedPluginCatalog(): Promise<string | null> {
  if (!native?.readCachedPluginCatalog) return null;
  try {
    return await native.readCachedPluginCatalog();
  } catch {
    return null;
  }
}

export interface RuntimeStorageStats {
  totalBytes: number;
  reclaimableBytes: number;
  fullInstalled: boolean;
  lightBaseInstalled: boolean;
}

export async function getRuntimeStorageStats(): Promise<RuntimeStorageStats | null> {
  if (!native?.getRuntimeStorageStats) return null;
  try {
    return await native.getRuntimeStorageStats();
  } catch {
    return null;
  }
}

export async function clearFullRuntimeCache(): Promise<{
  ok: boolean;
  freedBytes: number;
  message?: string;
}> {
  if (!native?.clearFullRuntimeCache) {
    return { ok: false, freedBytes: 0, message: '当前安装包版本不支持一键清理本地运行环境缓存' };
  }
  try {
    return await native.clearFullRuntimeCache();
  } catch (err) {
    return { ok: false, freedBytes: 0, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function getStorageBreakdown(): Promise<StorageBreakdown | null> {
  if (!native?.getStorageBreakdown) return null;
  try {
    return await native.getStorageBreakdown();
  } catch {
    return null;
  }
}

export async function clearStorageBucket(bucket: StorageBucketId): Promise<{
  ok: boolean;
  freedBytes: number;
  message?: string;
}> {
  if (!native?.clearStorageBucket) {
    return { ok: false, freedBytes: 0, message: '当前安装包版本不支持分项清理存储空间' };
  }
  try {
    return await native.clearStorageBucket(bucket);
  } catch (err) {
    return { ok: false, freedBytes: 0, message: err instanceof Error ? err.message : String(err) };
  }
}

export function onDshUpdateProgress(listener: (event: DshUpdateProgress) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmDshUpdateProgress', (raw: DshUpdateProgress) => {
    if (raw && typeof raw.phase === 'string') {
      listener(raw);
    }
  });
  return () => sub.remove();
}

export const apkUpdaterAvailable = Boolean(
  native?.downloadAndInstallApk && native?.installDownloadedApk,
);

export async function downloadAndInstallApk(
  apkUrl: string,
  version: string,
  expectedSha256?: string | null,
): Promise<ApkInstallResult> {
  if (!native?.downloadAndInstallApk) {
    return { ok: false, error: '当前安装包版本暂不支持应用内直装，将改用系统浏览器下载' };
  }
  try {
    return await native.downloadAndInstallApk(apkUrl, version, expectedSha256 ?? null);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function installDownloadedApk(apkPath: string): Promise<ApkInstallResult> {
  if (!native?.installDownloadedApk) {
    return { ok: false, error: '当前安装包版本暂不支持应用内直装' };
  }
  try {
    return await native.installDownloadedApk(apkPath);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function cancelApkDownload(): Promise<boolean> {
  if (!native?.cancelApkDownload) return false;
  try {
    return await native.cancelApkDownload();
  } catch {
    return false;
  }
}

export function onApkDownloadProgress(listener: (event: ApkDownloadProgress) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmApkDownloadProgress', (raw: ApkDownloadProgress) => {
    if (raw && typeof raw.phase === 'string') {
      listener(raw);
    }
  });
  return () => sub.remove();
}
