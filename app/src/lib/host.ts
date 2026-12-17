/**
 * 原生宿主服务的 JS 封装（非原生端的空实现）。
 *
 * 真正的实现在 `host.native.ts`（Android 原生构建里用）。
 * 这样拆是因为 Node 里跑测试时不能加载 react-native；
 * Metro 会按平台后缀优先选 `.native.ts`，Node 只认 `.ts`。
 */

export type HostState = 'stopped' | 'starting' | 'ready' | 'failed';

export interface HostStatus {
  engine: HostState;
  bridge: HostState;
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

/** 这台设备能不能自己起引擎 */
export const hostAvailable = false;

/** 设备条件：只有「智能预热」档用 */
export interface DeviceConditions {
  charging: boolean;
  wifi: boolean;
}

/** M3.2：局域网里发现的一个宿主（还未配对） */
export interface DiscoveredHost {
  id: string;
  name: string;
  host: string;
  port: number;
  kind: 'phone' | 'desktop' | 'server' | string;
  fingerprint?: string;
  version?: string;
}

/** Android 16 本地网络权限；旧系统直接 true */
export async function requestLanPermission(): Promise<boolean> {
  return true;
}

/** 扫描局域网宿主；非原生端返回空列表 */
export async function discoverLanHosts(_timeoutMs?: number): Promise<DiscoveredHost[]> {
  return [];
}

export async function stopLanDiscovery(): Promise<boolean> {
  return true;
}

export async function requestPinWidget(): Promise<boolean> {
  return false;
}

export async function requestPinShortcut(): Promise<boolean> {
  return false;
}

export async function openAppSettings(): Promise<boolean> {
  return false;
}

export async function openShortcutPermissionSettings(): Promise<boolean> {
  return false;
}

export async function requestAddTile(): Promise<boolean> {
  return false;
}

export async function systemEntryStatus(): Promise<{
  widgetCount: number;
  overlayAllowed: boolean;
  floatingPetActive?: boolean;
} | null> {
  return null;
}

export async function isOverlayPermissionGranted(): Promise<boolean> {
  return false;
}

export async function requestOverlayPermission(): Promise<boolean> {
  return false;
}

export async function setFloatingPetEnabled(
  _enabled: boolean,
  _role?: string,
  _state?: string,
): Promise<boolean> {
  return false;
}

export async function setFloatingPetVisible(_visible: boolean): Promise<boolean> {
  return false;
}

export async function getFloatingPetStatus(): Promise<{
  isShowing: boolean;
  allowed: boolean;
  role: string;
  state: string;
} | null> {
  return null;
}

export async function captureAndShareView(_reactTag: number, _title?: string): Promise<boolean> {
  return false;
}

export async function captureAndSaveView(_reactTag: number, _title?: string): Promise<boolean> {
  return false;
}

/**
 * 告诉原生层「当前有没有回合在跑」。
 * onTrimMemory 回收 proot 时，有活跃回合就先不动（老 APK 上没有这个接口，调用会安全降级）。
 */
export interface NativeHttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string;
  text: string;
  error?: string;
}

export async function setHostRunActive(_active: boolean): Promise<boolean> {
  return false;
}

export async function setHostBackgroundKeepaliveEnabled(_enabled: boolean): Promise<boolean> {
  return false;
}

export interface LightDaemonStatus {
  ok: boolean;
  wsUrl?: string;
  installing?: boolean;
  error?: string;
}

export async function ensureNativeLightDaemon(
  _setupJson: string,
  _installIfMissing = true,
): Promise<LightDaemonStatus | null> {
  return null;
}

export async function configureNativeLightDaemon(_setupJson: string): Promise<boolean> {
  return false;
}

export function hasNativeBackgroundHttp(): boolean {
  return false;
}

export async function nativeSleep(_ms: number): Promise<boolean> {
  return false;
}

export async function nativeHttpFetch(
  _url: string,
  _method: string,
  _headers: Record<string, string>,
  _body: string | null,
  _timeoutMs: number,
): Promise<NativeHttpResponse | null> {
  return null;
}

export async function updateHostRunProgress(_text: string, _progress = -1): Promise<boolean> {
  return false;
}

export function onHostStopRunRequest(_listener: () => void): () => void {
  return () => undefined;
}

export interface CapturedScreenshot {
  ts: number;
  uri?: string;
  name?: string;
  mime?: string;
  bytes?: number;
}

export function onScreenshotCaptured(_listener: (shot: CapturedScreenshot) => void): () => void {
  return () => undefined;
}

/** 读充电 / WiFi 状态；这台设备问不到就返回 null */
export async function deviceConditions(): Promise<DeviceConditions | null> {
  return null;
}

export async function startHost(_options?: {
  engineCmd?: string;
  bridgeCmd?: string;
  port?: number;
}): Promise<boolean> {
  return false;
}

export async function stopHost(): Promise<boolean> {
  return false;
}

export async function hostStatus(): Promise<HostStatus | null> {
  return null;
}

export async function hostLogs(): Promise<string[]> {
  return [];
}

export function appendHostLog(_line: string): void {
  // no-op on non-native
}

/** 原生分享工作区文件；非原生端没有这个能力 */
export async function shareWorkspaceFileNative(
  _contentUri: string,
  _mime?: string | null,
  _title?: string | null,
): Promise<boolean> {
  return false;
}

/** 系统是否已把本应用排除在省电限制外（null = 这台设备问不到） */
export async function hostBatteryWhitelisted(): Promise<boolean | null> {
  return null;
}

/** 打开系统电池设置让用户手动放行 */
export async function openHostBatterySettings(): Promise<boolean> {
  return false;
}

import type { BackgroundHealthSnapshot } from './backgroundHealth';

/** 后台保活健康体检快照（非 Android 原生环境返回 null） */
export async function hostBackgroundHealth(): Promise<BackgroundHealthSnapshot | null> {
  return null;
}

/** 打开系统通知设置页 */
export async function openHostNotificationSettings(): Promise<boolean> {
  return false;
}

/** 直达本机厂商（ColorOS/HyperOS/OriginOS/HarmonyOS/MagicOS/OneUI）后台防冻结设置页 */
export async function openHostOemBackgroundSettings(): Promise<boolean> {
  return false;
}

/** 标记"下次启动用安全模式"（重置 profiles） */
export async function setHostSafeModeNext(_enabled: boolean): Promise<boolean> {
  return false;
}

const memUiCache: { value: string | null } = { value: null };

export async function readHostUiCache(): Promise<string | null> {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) return ls.getItem('dsh-palm.ui-cache');
  } catch {
    /* ignore */
  }
  return memUiCache.value;
}

export async function writeHostUiCache(json: string): Promise<boolean> {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
      ls.setItem('dsh-palm.ui-cache', json);
      return true;
    }
  } catch {
    /* ignore */
  }
  memUiCache.value = json;
  return true;
}

export async function getInitialNotificationSession(): Promise<string | null> {
  return null;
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
  return false;
}

export async function startNativeSse(
  _id: string,
  _url: string,
  _headersJson: string,
  _body: string,
  _idleTimeoutMs: number,
): Promise<boolean> {
  return false;
}

export async function abortNativeSse(_id: string): Promise<boolean> {
  return false;
}

export function onNativeSseEvent(_listener: (event: NativeSseEventPayload) => void): () => void {
  return () => undefined;
}

export function onFloatingPetClosed(_listener: () => void): () => void {
  return () => undefined;
}

export async function shareFile(
  _contentUri: string,
  _mime: string | null = null,
  _title: string | null = null,
): Promise<boolean> {
  return false;
}

export async function syncDshAccountGrant(
  _token: string | null,
  _deviceId: string | null = null,
): Promise<boolean> {
  return false;
}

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

export async function getDshRuntimeInfo(): Promise<DshRuntimeInfo | null> {
  return null;
}

export async function installDshRuntimeOverride(
  _url: string,
  _version: string,
  _sha256: string,
  _pluginCompatUrl?: string | null,
): Promise<{ ok: boolean; version?: string; error?: string }> {
  return { ok: false, error: '当前环境不支持本机 DSH 运行时热更新' };
}

export async function rollbackDshRuntimeOverride(): Promise<boolean> {
  return false;
}

export async function readCachedPluginCatalog(): Promise<string | null> {
  return null;
}

export interface RuntimeStorageStats {
  totalBytes: number;
  reclaimableBytes: number;
  fullInstalled: boolean;
  lightBaseInstalled: boolean;
}

export async function getRuntimeStorageStats(): Promise<RuntimeStorageStats | null> {
  return null;
}

export async function clearFullRuntimeCache(): Promise<{
  ok: boolean;
  freedBytes: number;
  message?: string;
}> {
  return { ok: false, freedBytes: 0, message: '当前环境不支持清理本地运行环境缓存' };
}

export type StorageBucketId =
  | 'temp_cache'
  | 'runtime_cache'
  | 'asr_model'
  | 'uploads_exports'
  | 'backups'
  | 'local_sessions'
  | 'all_safe';

export interface StorageBreakdown {
  tempCacheBytes: number;
  runtimeCacheBytes: number;
  asrModelBytes: number;
  uploadsExportsBytes: number;
  backupsBytes: number;
  localSessionsBytes: number;
  lightBaseBytes: number;
  apkAndLibsBytes: number;
  cleanableTotalBytes: number;
  safeCleanableBytes: number;
  fullRuntimeInstalled: boolean;
  lightBaseInstalled: boolean;
}

export async function getStorageBreakdown(): Promise<StorageBreakdown | null> {
  return null;
}

export async function clearStorageBucket(_bucket: StorageBucketId): Promise<{
  ok: boolean;
  freedBytes: number;
  message?: string;
}> {
  return { ok: false, freedBytes: 0, message: '当前环境不支持清理本地存储空间' };
}

export function onDshUpdateProgress(_listener: (event: DshUpdateProgress) => void): () => void {
  return () => undefined;
}

export interface ApkDownloadProgress {
  phase: string;
  progress: number;
  bytesDownloaded: number;
  totalBytes: number;
  version: string;
}

export interface ApkInstallResult {
  ok: boolean;
  launchedInstaller?: boolean;
  needsPermission?: boolean;
  apkPath?: string;
  cancelled?: boolean;
  error?: string;
}

export const apkUpdaterAvailable = false;

export async function downloadAndInstallApk(
  _apkUrl: string,
  _version: string,
  _expectedSha256?: string | null,
): Promise<ApkInstallResult> {
  return { ok: false, error: '当前环境不支持应用内安装 APK' };
}

export async function installDownloadedApk(_apkPath: string): Promise<ApkInstallResult> {
  return { ok: false, error: '当前环境不支持应用内安装 APK' };
}

export async function cancelApkDownload(): Promise<boolean> {
  return false;
}

export function onApkDownloadProgress(_listener: (event: ApkDownloadProgress) => void): () => void {
  return () => undefined;
}

export async function getBottomInsetDp(): Promise<number> {
  return 0;
}
