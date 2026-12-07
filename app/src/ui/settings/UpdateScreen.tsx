import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { showAppDialog } from '../../lib/uiDialog';

import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import { updateRuntimeInfo } from '../../lib/updates';
import { updateController } from '../../state/updateController';
import {
  getDshRuntimeInfo,
  hostAvailable,
  installDshRuntimeOverride,
  onDshUpdateProgress,
  rollbackDshRuntimeOverride,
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
  const globalUpdate = React.useSyncExternalStore(
    updateController.subscribe,
    updateController.getSnapshot,
    updateController.getSnapshot,
  );
  const checking = globalUpdate.checking;
  const note = globalUpdate.note;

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
    return () => {
      unsubDsh();
    };
  }, [refreshDshInfo]);

  const activeDshVersion = dshInfo?.activeVersion ?? PLUGIN_COMPAT_SNAPSHOT.dsh;

  const handleCheckDsh = async (): Promise<void> => {
    if (dshBusy) return;
    setDshBusy('check');
    setDshNote('正在检查本地运行环境内核更新…');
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
      setDshNote(`DSH ${dshManifest.version} 已热更新就绪并同步插件库；下次加载本地运行环境立即生效。`);
      showAppDialog({
        title: '核心引擎更新完成',
        message: `已切换至版本 ${dshManifest.version}（若启动异常会自动回滚到内置版）。现在重启本地运行环境吗？`,
        actions: [
          {
            text: '立即重启本地运行环境',
            style: 'primary',
            onPress: () => {
              void store.reclaimProot('manual').then(() => store.warmLocalHost());
            },
          },
          { text: '稍后', style: 'cancel' },
        ],
      });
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

  /** 手动检查更新：复用全局统一更新弹窗，忽略自动检查冷却与「稍后再说」静默 */
  const handleCheckUpdate = async (): Promise<void> => {
    await updateController.checkForUpdates({ manual: true });
    refresh();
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
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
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
              <Pressable onPress={() => updateController.clearNote()}>
                <Text style={[styles.note, { color: palette.text }]}>{note}</Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>本地运行环境内核更新（免重装 APK）</Text>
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
              本地运行环境内核更新独立于界面热更新；一键下载校验生效，若新内核异常会自动回滚到内置版本。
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
