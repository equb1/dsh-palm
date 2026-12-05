import React from 'react';
import { AppState, Platform } from 'react-native';

import { apkUpdaterAvailable, hostAvailable, onApkDownloadProgress } from '../../lib/host';
import {
  NativeUpdatesObserver,
  nativeUpdatesHookAvailable,
  updateRuntimeInfo,
  type UpdateCheckSummary,
} from '../../lib/updates';
import { updateController } from '../../state/updateController';
import { useStoreSelector } from '../useStore';
import { AppUpdateModal } from './AppUpdateModal';

class SilentObserverBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * 全局自动更新宿主（挂载在 App 根壳）：
 * - 冷启动 2.5s 后及回前台时（30 分钟冷却）静默检查 APK / OTA 更新；
 * - 若发现新版本且当前未处于运行中/待审批对话，主动弹出统一更新弹窗；
 * - 设置页手动「检查更新」共用同一套弹窗与下载进度状态。
 */
export function GlobalUpdateModalHost(): React.ReactElement | null {
  const snap = React.useSyncExternalStore(
    updateController.subscribe,
    updateController.getSnapshot,
    updateController.getSnapshot,
  );
  const conversationBusy = useStoreSelector(
    (s) => s.detail?.status === 'running' || s.detail?.status === 'waiting_approval',
  );
  const busyRef = React.useRef(conversationBusy);
  busyRef.current = conversationBusy;

  const runtimeInfo = React.useMemo(() => updateRuntimeInfo(), []);
  const handleOtaProgress = React.useCallback((progress: number | null) => {
    updateController.setOtaProgress(progress);
  }, []);
  const handleNativeUpdate = React.useCallback(
    (event: { pending: boolean; summary: UpdateCheckSummary }) => {
      void updateController.notifyNativeOta(event, {
        conversationBusy: busyRef.current,
      });
    },
    [],
  );

  // 订阅原生 APK 下载进度
  React.useEffect(() => {
    if (!hostAvailable) return;
    return onApkDownloadProgress((evt) => {
      updateController.setApkProgress(evt);
    });
  }, []);

  // 冷启动延迟 2.5s 自动检测 + 切回前台按冷却检测（不阻塞 <1s 首屏）
  React.useEffect(() => {
    if (Platform.OS === 'web') return;
    const bootTimer = setTimeout(() => {
      void updateController.checkForUpdates({
        manual: false,
        conversationBusy: busyRef.current,
      });
    }, 2500);

    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      void updateController.checkForUpdates({
        manual: false,
        conversationBusy: busyRef.current,
      });
    });

    return () => {
      clearTimeout(bootTimer);
      sub.remove();
    };
  }, []);

  // 对话从活跃回到空闲时，补弹此前延后的更新弹窗
  const prevBusyRef = React.useRef(conversationBusy);
  React.useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = conversationBusy;
    if (wasBusy && !conversationBusy) {
      void updateController.onConversationIdle();
    }
  }, [conversationBusy]);

  return (
    <>
      {Platform.OS !== 'web' && runtimeInfo.enabled && nativeUpdatesHookAvailable ? (
        <SilentObserverBoundary>
          <NativeUpdatesObserver
            onProgress={handleOtaProgress}
            onNativeUpdate={handleNativeUpdate}
          />
        </SilentObserverBoundary>
      ) : null}

      <AppUpdateModal
        visible={snap.visible}
        offer={snap.offer}
        stage={snap.stage}
        apkProgress={snap.apkProgress}
        otaProgress={snap.otaProgress}
        errorMessage={snap.errorMessage}
        nativeApkSupported={apkUpdaterAvailable}
        onClose={() => updateController.dismiss()}
        onStartDownload={() => void updateController.startDownload()}
        onCancelDownload={() => updateController.cancelDownload()}
        onRestartOta={() => void updateController.restartOta()}
        onInstallApk={() => void updateController.installLocalApk()}
      />
    </>
  );
}
