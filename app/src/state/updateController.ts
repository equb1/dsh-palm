import { Linking } from 'react-native';

import {
  AUTO_UPDATE_COOLDOWN_MS,
  fetchLatestAppRelease,
  resolveUnifiedUpdateOffer,
  shouldAutoPromptUpdate,
  updateOfferFingerprint,
  type UnifiedUpdateOffer,
  type UpdatePromptSnooze,
} from '../lib/appRelease';
import {
  apkUpdaterAvailable,
  cancelApkDownload,
  downloadAndInstallApk,
  installDownloadedApk,
  type ApkDownloadProgress,
} from '../lib/host';
import {
  checkForUpdate,
  downloadUpdate,
  reloadWithUpdate,
  updateFailureMessage,
  updateRuntimeInfo,
  type UpdateCheckSummary,
} from '../lib/updates';
import { loadUpdateSnooze, saveUpdateSnooze } from '../lib/updateSnooze';
import type { UpdateModalStage } from '../ui/components/AppUpdateModal';

export interface GlobalUpdateState {
  checking: boolean;
  visible: boolean;
  offer: UnifiedUpdateOffer | null;
  stage: UpdateModalStage;
  apkProgress: ApkDownloadProgress | null;
  otaProgress: number | null;
  errorMessage: string | null;
  downloadedApkPath: string | null;
  /** 仅用于设置页手动检查后的状态文案提示 */
  note: string | null;
}

const INITIAL_STATE: GlobalUpdateState = {
  checking: false,
  visible: false,
  offer: null,
  stage: 'ready',
  apkProgress: null,
  otaProgress: null,
  errorMessage: null,
  downloadedApkPath: null,
  note: null,
};

/**
 * 全局应用更新控制器（冷启动 / 回前台自动检测 + 设置页手动检查共用）：
 * - 发现新版 APK 或新热更新（OTA）后自动弹出统一更新弹窗；
 * - 对话活跃期间暂缓弹出，待回合结束后自动弹出，绝不打断干活；
 * - 点击「稍后再说」对该版本/updateId 静默 24 小时，有新更新立即再弹。
 */
class UpdateController {
  private state: GlobalUpdateState = INITIAL_STATE;
  private listeners = new Set<() => void>();
  private lastAutoCheckAt = 0;
  private deferredPrompt: { offer: UnifiedUpdateOffer; stage: 'ready' | 'ota-ready' } | null = null;
  private cachedSnooze: UpdatePromptSnooze | null | undefined = undefined;
  private inFlightPromise: Promise<UnifiedUpdateOffer | null> | null = null;
  private inFlightManual = false;
  private nativeOta: { pending: boolean; summary: UpdateCheckSummary } | null = null;
  private lastNativePromptKey: string | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GlobalUpdateState => this.state;

  private patch(next: Partial<GlobalUpdateState>): void {
    this.state = { ...this.state, ...next };
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  }

  private async ensureSnoozeLoaded(): Promise<UpdatePromptSnooze | null> {
    if (this.cachedSnooze === undefined) {
      this.cachedSnooze = await loadUpdateSnooze().catch(() => null);
    }
    return this.cachedSnooze;
  }

  clearNote(): void {
    if (this.state.note !== null) this.patch({ note: null });
  }

  setApkProgress(progress: ApkDownloadProgress): void {
    if (this.state.stage !== 'downloading' || this.state.offer?.kind !== 'apk') return;
    this.patch({ apkProgress: progress });
  }

  setOtaProgress(progress: number | null): void {
    if (this.state.stage !== 'downloading' || this.state.offer?.kind !== 'ota') return;
    this.patch({ otaProgress: progress });
  }

  /**
   * 接收 expo-updates 原生状态机上报的待安装（isUpdatePending）或可用（isUpdateAvailable）热更新。
   * 当 APK 启用 checkAutomatically: ON_LOAD 时，原生层会在后台自动拉取最新热更新，
   * 此处确保下载完成或发现新版后立即主动弹出统一更新弹窗（无需等用户手动点检查）。
   */
  async notifyNativeOta(
    event: { pending: boolean; summary: UpdateCheckSummary },
    options?: { conversationBusy?: boolean },
  ): Promise<void> {
    this.nativeOta = event;
    const current = updateRuntimeInfo();
    const offer = resolveUnifiedUpdateOffer({
      currentVersion: current.appVersion,
      currentRuntimeVersion: current.runtimeVersion,
      otaCheck: event.summary,
    });
    if (!offer || offer.kind !== 'ota') return;

    const targetStage: 'ready' | 'ota-ready' = event.pending ? 'ota-ready' : 'ready';
    const promptKey = `${updateOfferFingerprint(offer)}:${targetStage}`;

    // 若弹窗已经开着且正在展示同一 OTA，下载完成时顺滑切到「立即重启应用」
    if (
      this.state.visible &&
      this.state.offer?.kind === 'ota' &&
      event.pending &&
      (this.state.stage === 'ready' || this.state.stage === 'downloading')
    ) {
      this.lastNativePromptKey = promptKey;
      this.patch({
        offer,
        otaProgress: 1,
        stage: 'ota-ready',
        errorMessage: null,
      });
      return;
    }

    if (this.lastNativePromptKey === promptKey) return;
    if (this.state.visible) return;

    const snooze = await this.ensureSnoozeLoaded();
    const decision = shouldAutoPromptUpdate({
      offer,
      snooze,
      now: Date.now(),
      conversationBusy: options?.conversationBusy,
    });
    if (decision === 'prompt') {
      this.lastNativePromptKey = promptKey;
      this.deferredPrompt = null;
      this.patch({
        offer,
        stage: targetStage,
        errorMessage: null,
        apkProgress: null,
        otaProgress: targetStage === 'ota-ready' ? 1 : null,
        downloadedApkPath: null,
        visible: true,
      });
    } else if (decision === 'defer-busy') {
      this.deferredPrompt = { offer, stage: targetStage };
    }
  }

  async checkForUpdates(options?: {
    manual?: boolean;
    conversationBusy?: boolean;
  }): Promise<UnifiedUpdateOffer | null> {
    const manual = options?.manual === true;
    const now = Date.now();

    // 若已有在途检查：自动检查直接复用；手动点击绝不吞掉，立即升级为手动模式并展示检查中状态！
    if (this.inFlightPromise) {
      if (manual) {
        this.inFlightManual = true;
        this.patch({ checking: true, note: '正在检查更新…' });
      }
      return this.inFlightPromise;
    }

    if (!manual) {
      if (this.state.visible) return null;
      if (this.lastAutoCheckAt > 0 && now - this.lastAutoCheckAt < AUTO_UPDATE_COOLDOWN_MS) {
        return null;
      }
    }

    this.inFlightManual = manual;
    if (manual) {
      this.patch({ checking: true, note: '正在检查更新…' });
    }

    const task = (async (): Promise<UnifiedUpdateOffer | null> => {
      try {
        const current = updateRuntimeInfo();
        const [releaseRes, otaRes] = await Promise.allSettled([
          fetchLatestAppRelease(),
          current.enabled ? checkForUpdate() : Promise.resolve({ available: false as const }),
        ]);

        const releaseManifest = releaseRes.status === 'fulfilled' ? releaseRes.value : null;
        const remoteOtaCheck = otaRes.status === 'fulfilled' ? otaRes.value : null;
        // 若原生 ON_LOAD 已静默下载待安装热更新，checkForUpdateAsync 可能返回 available=false，必须兜底复用原生待安装信息
        const otaCheck =
          remoteOtaCheck?.available
            ? remoteOtaCheck
            : this.nativeOta?.summary ?? remoteOtaCheck;
        const isPendingNativeOta = Boolean(
          this.nativeOta?.pending &&
            (!remoteOtaCheck?.available ||
              !remoteOtaCheck.updateId ||
              remoteOtaCheck.updateId === this.nativeOta.summary.updateId),
        );

        const anySourceSucceeded =
          releaseManifest !== null || otaRes.status === 'fulfilled' || this.nativeOta !== null;
        if (anySourceSucceeded) {
          this.lastAutoCheckAt = Date.now();
        }

        const found = resolveUnifiedUpdateOffer({
          currentVersion: current.appVersion,
          currentRuntimeVersion: current.runtimeVersion,
          releaseManifest,
          otaCheck,
        });

        const isManual = manual || this.inFlightManual;

        if (found) {
          const targetStage: 'ready' | 'ota-ready' =
            found.kind === 'ota' && isPendingNativeOta ? 'ota-ready' : 'ready';

          if (isManual) {
            this.deferredPrompt = null;
            this.patch({
              checking: false,
              offer: found,
              stage: targetStage,
              errorMessage: null,
              apkProgress: null,
              otaProgress: targetStage === 'ota-ready' ? 1 : null,
              downloadedApkPath: null,
              visible: true,
              note: null,
            });
            return found;
          }

          const snooze = await this.ensureSnoozeLoaded();
          const decision = shouldAutoPromptUpdate({
            offer: found,
            snooze,
            now: Date.now(),
            conversationBusy: options?.conversationBusy,
          });
          if (decision === 'prompt') {
            this.deferredPrompt = null;
            this.patch({
              offer: found,
              stage: targetStage,
              errorMessage: null,
              apkProgress: null,
              otaProgress: targetStage === 'ota-ready' ? 1 : null,
              downloadedApkPath: null,
              visible: true,
            });
          } else if (decision === 'defer-busy') {
            this.deferredPrompt = { offer: found, stage: targetStage };
          }
          return found;
        }

        if (isManual) {
          if (otaRes.status === 'rejected' && !releaseManifest) {
            this.patch({ checking: false, note: updateFailureMessage(otaRes.reason) });
          } else {
            this.patch({
              checking: false,
              note: `当前已是最新版本（v${current.appVersion ?? '—'}）。`,
            });
          }
        }
        return null;
      } catch (error) {
        if (manual || this.inFlightManual) {
          this.patch({ checking: false, note: updateFailureMessage(error) });
        }
        return null;
      } finally {
        const wasManual = manual || this.inFlightManual;
        this.inFlightPromise = null;
        this.inFlightManual = false;
        if (wasManual && this.state.checking) {
          this.patch({ checking: false });
        }
      }
    })();

    this.inFlightPromise = task;
    return task;
  }

  /** 对话从活跃回到空闲时，若此前检测到新更新但因对话忙碌而延后，现在顺滑弹出 */
  async onConversationIdle(): Promise<void> {
    if (!this.deferredPrompt || this.state.visible) return;
    const pending = this.deferredPrompt;
    const snooze = await this.ensureSnoozeLoaded();
    const decision = shouldAutoPromptUpdate({
      offer: pending.offer,
      snooze,
      now: Date.now(),
      conversationBusy: false,
    });
    this.deferredPrompt = null;
    if (decision !== 'prompt') return;
    this.patch({
      offer: pending.offer,
      stage: pending.stage,
      errorMessage: null,
      apkProgress: null,
      otaProgress: pending.stage === 'ota-ready' ? 1 : null,
      downloadedApkPath: null,
      visible: true,
    });
  }

  dismiss(): void {
    if (this.state.stage === 'downloading') return;
    const offer = this.state.offer;
    const shouldSnooze = Boolean(
      offer && (this.state.stage === 'ready' || this.state.stage === 'ota-ready'),
    );
    this.patch({ visible: false });
    if (shouldSnooze && offer) {
      const snooze: UpdatePromptSnooze = {
        fingerprint: updateOfferFingerprint(offer),
        dismissedAt: Date.now(),
      };
      this.cachedSnooze = snooze;
      void saveUpdateSnooze(snooze);
    }
  }

  async startDownload(): Promise<void> {
    const { offer, stage } = this.state;
    if (!offer || stage === 'downloading') return;
    this.patch({ errorMessage: null });

    if (offer.kind === 'ota') {
      this.patch({ otaProgress: null, stage: 'downloading' });
      try {
        const fetched = await downloadUpdate();
        if (fetched.rolledBack) {
          await this.restartOta();
          return;
        }
        if (!fetched.downloaded) {
          this.patch({ visible: false, note: '当前已是最新版本，无需下载。' });
          return;
        }
        this.patch({ otaProgress: 1, stage: 'ota-ready' });
      } catch (error) {
        this.patch({
          errorMessage: updateFailureMessage(error),
          stage: 'error',
        });
      }
      return;
    }

    if (!apkUpdaterAvailable) {
      try {
        await Linking.openURL(offer.apkUrl);
        this.patch({ stage: 'apk-launched' });
      } catch {
        this.patch({
          errorMessage: '无法打开下载链接，请稍后重试。',
          stage: 'error',
        });
      }
      return;
    }

    this.patch({
      stage: 'downloading',
      apkProgress: {
        phase: '正在连接下载服务…',
        progress: 1,
        bytesDownloaded: 0,
        totalBytes: offer.sizeBytes ?? 0,
        version: offer.version,
      },
    });
    const res = await downloadAndInstallApk(offer.apkUrl, offer.version, offer.sha256 ?? null);
    if (!res.ok) {
      if (res.cancelled) {
        this.patch({ stage: 'ready', apkProgress: null });
        return;
      }
      this.patch({
        errorMessage: res.error || '安装包下载失败，请稍后重试。',
        stage: 'error',
      });
      return;
    }
    this.patch({
      ...(res.apkPath ? { downloadedApkPath: res.apkPath } : {}),
      stage: res.needsPermission ? 'apk-needs-permission' : 'apk-launched',
    });
  }

  cancelDownload(): void {
    void cancelApkDownload();
  }

  async restartOta(): Promise<void> {
    try {
      await reloadWithUpdate();
    } catch (error) {
      this.patch({
        errorMessage: updateFailureMessage(error),
        stage: 'error',
      });
    }
  }

  async installLocalApk(): Promise<void> {
    const { downloadedApkPath } = this.state;
    if (!downloadedApkPath) {
      await this.startDownload();
      return;
    }
    const res = await installDownloadedApk(downloadedApkPath);
    if (!res.ok) {
      this.patch({
        errorMessage: res.error || '无法拉起系统安装界面，请改用浏览器下载。',
        stage: 'error',
      });
      return;
    }
    this.patch({
      stage: res.needsPermission ? 'apk-needs-permission' : 'apk-launched',
    });
  }
}

export const updateController = new UpdateController();
