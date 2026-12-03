import React from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Btn, IconButton, Pill } from '../parts';
import { AppUpdateModal, type UpdateModalStage } from '../components/AppUpdateModal';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  fetchLatestAppRelease,
  resolveUnifiedUpdateOffer,
  type UnifiedUpdateOffer,
} from '../../lib/appRelease';
import {
  checkForUpdate,
  downloadUpdate,
  OtaDownloadProgressObserver,
  reloadWithUpdate,
  updateFailureMessage,
  updateRuntimeInfo,
} from '../../lib/updates';
import {
  apkUpdaterAvailable,
  cancelApkDownload,
  downloadAndInstallApk,
  getDshRuntimeInfo,
  hostAvailable,
  installDownloadedApk,
  installDshRuntimeOverride,
  onApkDownloadProgress,
  onDshUpdateProgress,
  rollbackDshRuntimeOverride,
  type ApkDownloadProgress,
  type DshRuntimeInfo,
  type DshUpdateProgress,
} from '../../lib/host';
import {
  checkDshRuntimeUpdate,
  formatBytesCompact,
  type DshRuntimeManifest,
} from '../../lib/dshRuntimeUpdate';
import { PLUGIN_COMPAT_SNAPSHOT } from '../../lib/pluginCatalog';
import { store } from '../useStore';

/**
 * 版本与更新：
 *  - 点击「检查更新」并行检测「完整安装包（APK）」与「同版本热更新（OTA）」；
 *  - 发现新版本后先弹出更新弹窗展示清晰的中文更新内容，确认后再下载更新；
 *  - 界面严格脱敏，不展示任何个人账号或内部标识。
 */
export function UpdateScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [info, setInfo] = React.useState(() => updateRuntimeInfo());
  const [checking, setChecking] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);

  // 统一更新弹窗状态（热更新 / 完整安装包共用）
  const [offer, setOffer] = React.useState<UnifiedUpdateOffer | null>(null);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [modalStage, setModalStage] = React.useState<UpdateModalStage>('ready');
  const [modalError, setModalError] = React.useState<string | null>(null);
  const [apkProgress, setApkProgress] = React.useState<ApkDownloadProgress | null>(null);
  const [otaProgress, setOtaProgress] = React.useState<number | null>(null);
  const [downloadedApkPath, setDownloadedApkPath] = React.useState<string | null>(null);

  // 完整模式 DSH 内核热更新状态
  const [dshInfo, setDshInfo] = React.useState<DshRuntimeInfo | null>(null);
  const [dshManifest, setDshManifest] = React.useState<DshRuntimeManifest | null>(null);
  const [dshBusy, setDshBusy] = React.useState<'check' | 'install' | 'rollback' | null>(null);
  const [dshProgress, setDshProgress] = React.useState<DshUpdateProgress | null>(null);
  const [dshNote, setDshNote] = React.useState<string | null>(null);

  const refreshDshInfo = React.useCallback(async () => {
    const cur = await getDshRuntimeInfo().catch(() => null);
    setDshInfo(cur);
  }, []);

  React.useEffect(() => {
    if (!hostAvailable) return;
    void refreshDshInfo();
    const unsubDsh = onDshUpdateProgress((evt) => setDshProgress(evt));
    const unsubApk = onApkDownloadProgress((evt) => setApkProgress(evt));
    return () => {
      unsubDsh();
      unsubApk();
    };
  }, [refreshDshInfo]);

  const activeDshVersion = dshInfo?.activeVersion ?? PLUGIN_COMPAT_SNAPSHOT.dsh;

  const handleCheckDsh = async (): Promise<void> => {
    if (dshBusy) return;
    setDshBusy('check');
    setDshNote('正在检查完整模式内核更新…');
    try {
      const res = await checkDshRuntimeUpdate(activeDshVersion);
      if (res.error) {
        setDshManifest(null);
        setDshNote(res.error);
        return;
      }
      if (!res.hasUpdate || !res.latest) {
        setDshManifest(null);
        setDshNote(`当前已是最新 DSH 内核（${activeDshVersion}）。`);
        return;
      }
      setDshManifest(res.latest);
      setDshNote(
        `发现新版 DSH ${res.latest.version}（约 ${formatBytesCompact(res.latest.bytes)}），点击下方按钮即可免重装 APK 热更新。`,
      );
    } finally {
      setDshBusy(null);
    }
  };

  const handleInstallDsh = async (): Promise<void> => {
    if (dshBusy || !dshManifest) return;
    setDshBusy('install');
    setDshProgress({
      phase: `准备下载 DSH ${dshManifest.version}…`,
      progress: 1,
      version: dshManifest.version,
    });
    setDshNote(null);
    try {
      const res = await installDshRuntimeOverride(
        dshManifest.tarUrl,
        dshManifest.version,
        dshManifest.sha256,
        dshManifest.pluginCompatUrl ?? null,
      );
      if (!res.ok) {
        setDshNote(`安装失败：${res.error ?? '未知错误'}`);
        return;
      }
      setDshManifest(null);
      await refreshDshInfo();
      setDshNote(`DSH ${dshManifest.version} 已热更新就绪并同步插件库；下次启动完整模式立即生效。`);
      Alert.alert(
        'DSH 内核更新完成',
        `已切换至 DSH ${dshManifest.version}（若新版本启动异常会自动回滚到内置版）。现在重启完整模式吗？`,
        [
          { text: '稍后', style: 'cancel' },
          {
            text: '立即重启完整模式',
            onPress: () => {
              void store.reclaimProot('manual').then(() => store.switchEngine('full'));
            },
          },
        ],
      );
    } finally {
      setDshBusy(null);
      setDshProgress(null);
    }
  };

  const handleRollbackDsh = async (): Promise<void> => {
    if (dshBusy) return;
    setDshBusy('rollback');
    try {
      const ok = await rollbackDshRuntimeOverride();
      await refreshDshInfo();
      setDshManifest(null);
      setDshNote(
        ok
          ? `已回滚至 APK 内置 DSH ${dshInfo?.bundledVersion ?? PLUGIN_COMPAT_SNAPSHOT.dsh}。`
          : '回滚失败，请重试。',
      );
    } finally {
      setDshBusy(null);
    }
  };

  const refresh = (): void => setInfo(updateRuntimeInfo());

  const handleRestartOta = async (): Promise<void> => {
    try {
      await reloadWithUpdate();
    } catch (error) {
      setModalError(updateFailureMessage(error));
      setModalStage('error');
    }
  };

  /** 仅检查更新（不自动下载）：查到热更新或新版完整安装包后，先弹窗展示更新内容 */
  const handleCheckUpdate = async (): Promise<void> => {
    if (checking) return;
    setChecking(true);
    setNote('正在检查更新…');
    try {
      const current = updateRuntimeInfo();
      setInfo(current);

      const [releaseRes, otaRes] = await Promise.allSettled([
        fetchLatestAppRelease(),
        current.enabled ? checkForUpdate() : Promise.resolve({ available: false as const }),
      ]);

      const releaseManifest = releaseRes.status === 'fulfilled' ? releaseRes.value : null;
      const otaCheck = otaRes.status === 'fulfilled' ? otaRes.value : null;

      const found = resolveUnifiedUpdateOffer({
        currentVersion: current.appVersion,
        currentRuntimeVersion: current.runtimeVersion,
        releaseManifest,
        otaCheck,
      });

      if (found) {
        setOffer(found);
        setModalStage('ready');
        setModalError(null);
        setApkProgress(null);
        setDownloadedApkPath(null);
        setModalOpen(true);
        setNote(null);
        return;
      }

      if (otaRes.status === 'rejected' && !releaseManifest) {
        setNote(updateFailureMessage(otaRes.reason));
        return;
      }
      setNote(`当前已是最新版本（v${current.appVersion ?? '—'}）。`);
    } catch (error) {
      setNote(updateFailureMessage(error));
    } finally {
      setChecking(false);
      refresh();
    }
  };

  /** 用户在弹窗中查看更新内容并点击确认后，再执行下载/安装 */
  const handleStartDownload = async (): Promise<void> => {
    if (!offer || modalStage === 'downloading') return;
    setModalError(null);

    if (offer.kind === 'ota') {
      setOtaProgress(null);
      setModalStage('downloading');
      try {
        const fetched = await downloadUpdate();
        if (fetched.rolledBack) {
          await handleRestartOta();
          return;
        }
        if (!fetched.downloaded) {
          setModalOpen(false);
          setNote('当前已是最新版本，无需下载。');
          return;
        }
        setOtaProgress(1);
        setModalStage('ota-ready');
        refresh();
      } catch (error) {
        setModalError(updateFailureMessage(error));
        setModalStage('error');
      }
      return;
    }

    // 完整安装包 APK：新版原生支持应用内进度条直装；老版本自动降级调起系统浏览器下载
    if (!apkUpdaterAvailable) {
      try {
        await Linking.openURL(offer.apkUrl);
        setModalStage('apk-launched');
      } catch {
        setModalError('无法打开下载链接，请稍后重试。');
        setModalStage('error');
      }
      return;
    }

    setModalStage('downloading');
    setApkProgress({
      phase: '正在连接下载服务…',
      progress: 1,
      bytesDownloaded: 0,
      totalBytes: offer.sizeBytes ?? 0,
      version: offer.version,
    });
    const res = await downloadAndInstallApk(offer.apkUrl, offer.version, offer.sha256 ?? null);
    if (!res.ok) {
      if (res.cancelled) {
        setModalStage('ready');
        setApkProgress(null);
        return;
      }
      setModalError(res.error || '安装包下载失败，请稍后重试。');
      setModalStage('error');
      return;
    }
    if (res.apkPath) setDownloadedApkPath(res.apkPath);
    if (res.needsPermission) {
      setModalStage('apk-needs-permission');
    } else {
      setModalStage('apk-launched');
    }
  };

  const handleCancelDownload = (): void => {
    void cancelApkDownload();
  };

  const handleInstallLocalApk = async (): Promise<void> => {
    if (!downloadedApkPath) {
      void handleStartDownload();
      return;
    }
    const res = await installDownloadedApk(downloadedApkPath);
    if (!res.ok) {
      setModalError(res.error || '无法拉起系统安装界面，请改用浏览器下载。');
      setModalStage('error');
      return;
    }
    setModalStage(res.needsPermission ? 'apk-needs-permission' : 'apk-launched');
  };

  const statusText = !info.supported
    ? '网页版'
    : !info.enabled
      ? '开发版本'
      : info.isEmbeddedLaunch
        ? '内置版本'
        : '热更新版本';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>版本与更新</Text>
        <Pill>
          <Text style={[styles.status, info.enabled && { color: palette.ok }]}>{statusText}</Text>
        </Pill>
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>当前版本</Text>
            <Row label="应用版本" value={info.appVersion ? `v${info.appVersion}` : '—'} />
            <Row label="运行方式" value={statusText} />
            {info.createdAt ? (
              <Row label="最近更新时间" value={info.createdAt.toLocaleString()} />
            ) : null}
            <Text style={styles.hint}>
              支持同版本在线热更新（免重装）以及新版完整安装包检测与一键下载安装。
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>应用更新</Text>
            <Text style={styles.hint}>
              点击检查更新后，会先弹窗展示本次更新内容（区分热更新与完整安装包），由你确认后再下载更新。
            </Text>
            <View style={styles.actions}>
              <Btn
                label={checking ? '正在检查更新…' : '检查更新'}
                onPress={() => void handleCheckUpdate()}
                disabled={checking}
                style={{ flex: 1 }}
              />
            </View>
            {note ? (
              <Pressable onPress={() => setNote(null)}>
                <Text style={[styles.note, { color: palette.text }]}>{note}</Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>完整模式内核更新（免重装 APK）</Text>
            <Row label="当前运行内核" value={`DSH ${activeDshVersion}`} mono />
            <Row
              label="来源"
              value={
                dshInfo?.overrideVersion
                  ? `热更新覆盖层${dshInfo.overrideHealthy ? ' · 已验证稳定' : ' · 待首次启动验证'}`
                  : `APK 内置（${dshInfo?.bundledVersion ?? PLUGIN_COMPAT_SNAPSHOT.dsh}）`
              }
            />
            {dshManifest ? (
              <Row
                label="发现新版"
                value={`DSH ${dshManifest.version} · ${formatBytesCompact(dshManifest.bytes)}`}
                mono
              />
            ) : null}
            <Text style={styles.hint}>
              完整模式内核更新独立于界面热更新；一键下载校验生效，若新内核异常会自动回滚到内置版本。
            </Text>
            {dshProgress ? (
              <View style={styles.dshProgressWrap}>
                <Text style={styles.dshProgressText}>
                  {dshProgress.phase} {dshProgress.progress > 0 ? `${dshProgress.progress}%` : ''}
                </Text>
                <View style={styles.dshProgressTrack}>
                  <View
                    style={[
                      styles.dshProgressFill,
                      { width: `${Math.max(4, Math.min(100, dshProgress.progress))}%` },
                    ]}
                  />
                </View>
              </View>
            ) : null}
            <View style={styles.actions}>
              {dshManifest ? (
                <Btn
                  label={dshBusy === 'install' ? '安装中…' : `热更新至 ${dshManifest.version}`}
                  onPress={() => void handleInstallDsh()}
                  disabled={dshBusy !== null || !hostAvailable}
                  style={{ flex: 1 }}
                />
              ) : (
                <Btn
                  label={dshBusy === 'check' ? '检查中…' : '检查内核更新'}
                  kind="ghost"
                  onPress={() => void handleCheckDsh()}
                  disabled={dshBusy !== null || !hostAvailable}
                  style={{ flex: 1 }}
                />
              )}
              {dshInfo?.overrideVersion ? (
                <Btn
                  label={dshBusy === 'rollback' ? '回滚中…' : '回滚内置版'}
                  kind="ghost"
                  onPress={() => void handleRollbackDsh()}
                  disabled={dshBusy !== null}
                />
              ) : null}
            </View>
            {dshNote ? (
              <Pressable onPress={() => setDshNote(null)}>
                <Text style={[styles.note, { color: palette.text }]}>{dshNote}</Text>
              </Pressable>
            ) : null}
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>

      {modalOpen && modalStage === 'downloading' && offer?.kind === 'ota' && info.enabled ? (
        <OtaDownloadProgressObserver onProgress={setOtaProgress} />
      ) : null}

      <AppUpdateModal
        visible={modalOpen}
        offer={offer}
        stage={modalStage}
        apkProgress={apkProgress}
        otaProgress={otaProgress}
        errorMessage={modalError}
        nativeApkSupported={apkUpdaterAvailable}
        onClose={() => setModalOpen(false)}
        onStartDownload={() => void handleStartDownload()}
        onCancelDownload={handleCancelDownload}
        onRestartOta={() => void handleRestartOta()}
        onInstallApk={() => void handleInstallLocalApk()}
      />
    </View>
  );
}

function Row({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, mono && styles.rowValueMono]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
    body: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    status: { color: c.textFaint, fontSize: 11, fontWeight: '600' },
    scroll: { padding: space.lg, gap: 12, paddingBottom: space.xxl },
    card: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: space.sm,
    },
    cardTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
    hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    rowLabel: { color: c.textDim, fontSize: 12.5 },
    rowValue: { flex: 1, color: c.text, fontSize: 12.5, fontWeight: '500', textAlign: 'right' },
    rowValueMono: { fontSize: 11, fontFamily: 'monospace' },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: 4 },
    note: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    dshProgressWrap: { gap: 6, marginTop: 4 },
    dshProgressText: { color: c.text, fontSize: 12, fontWeight: '500' },
    dshProgressTrack: {
      height: 5,
      borderRadius: 3,
      backgroundColor: c.glassStrong,
      overflow: 'hidden',
    },
    dshProgressFill: {
      height: '100%',
      borderRadius: 3,
      backgroundColor: c.blue,
    },
  });
