import React from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  checkForUpdate,
  downloadUpdate,
  reloadWithUpdate,
  updateFailureMessage,
  updateRuntimeInfo,
} from '../../lib/updates';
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
 * 版本与更新：显示当前版本 / OTA 状态，并提供一个「检查并更新」动作。
 *
 * release 包启动时 expo-updates 会自动检查（ON_LOAD），这里主要用于手动重试：
 *  - 确认当前跑的是内置包还是热更新；
 *  - 连不上服务器时重试；
 *  - 检查 → 下载 → 重启，一个按钮走完。
 */
export function UpdateScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [info, setInfo] = React.useState(() => updateRuntimeInfo());
  const [busy, setBusy] = React.useState<'check' | 'download' | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  /** 已经下载好、等重启生效的更新 */
  const [pending, setPending] = React.useState<{ updateId?: string; createdAt?: string } | null>(null);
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
    return onDshUpdateProgress((evt) => {
      setDshProgress(evt);
    });
  }, [refreshDshInfo]);

  const activeDshVersion = dshInfo?.activeVersion ?? PLUGIN_COMPAT_SNAPSHOT.dsh;

  const handleCheckDsh = async (): Promise<void> => {
    if (dshBusy) return;
    setDshBusy('check');
    setDshNote('正在检查官方 DSH 运行时更新…');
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
    setDshProgress({ phase: `准备下载 DSH ${dshManifest.version}…`, progress: 1, version: dshManifest.version });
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
      Alert.alert('DSH 内核更新完成', `已切换至 DSH ${dshManifest.version}（若新版本启动异常会自动回滚到内置版）。现在重启完整模式吗？`, [
        { text: '稍后', style: 'cancel' },
        {
          text: '立即重启完整模式',
          onPress: () => {
            void store.reclaimProot('manual').then(() => store.switchEngine('full'));
          },
        },
      ]);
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

  const restart = async (): Promise<void> => {
    try {
      await reloadWithUpdate();
    } catch (error) {
      setNote(updateFailureMessage(error));
      setBusy(null);
    }
  };

  /** 一个按钮干完：检查 → 下载 → 提示重启；已下载则直接重启 */
  const checkAndUpdate = async (): Promise<void> => {
    if (busy) return;
    if (pending) {
      setBusy('download');
      setNote('正在重启应用…');
      await restart();
      return;
    }
    setBusy('check');
    setNote('正在检查更新…');
    try {
      const result = await checkForUpdate();
      if (!result.available) {
        setNote('已经是最新版本。');
        return;
      }
      setBusy('download');
      setNote('发现新版本，正在下载…');
      const fetched = await downloadUpdate();
      if (fetched.rolledBack) {
        setNote('服务器要求回滚到内置版本，正在重启…');
        await restart();
        return;
      }
      if (!fetched.downloaded) {
        setNote('已经是最新版本，无需下载。');
        return;
      }
      setPending({ updateId: fetched.updateId, createdAt: fetched.createdAt });
      setNote('更新已下载，重启后生效。');
      Alert.alert('更新已下载', '重启应用后生效，现在重启吗？', [
        { text: '稍后', style: 'cancel' },
        { text: '立即重启', onPress: () => void restart() },
      ]);
    } catch (error) {
      setNote(updateFailureMessage(error));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const statusText = !info.supported
    ? 'web 不支持'
    : !info.enabled
      ? '未启用（开发构建）'
      : info.isEmbeddedLaunch
        ? '内置版本'
        : '热更新版本';

  const buttonLabel = pending
    ? '重启应用更新'
    : busy === 'check'
      ? '检查中…'
      : busy === 'download'
        ? '下载中…'
        : '检查并更新';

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
            <Text style={styles.cardTitle}>当前运行版本</Text>
            <Row label="安装包版本" value={info.appVersion ?? '—'} />
            <Row label="runtimeVersion" value={info.runtimeVersion ?? '—'} />
            <Row label="更新 ID" value={info.updateId ?? '内置包'} mono />
            <Row
              label="更新创建时间"
              value={info.createdAt ? info.createdAt.toLocaleString() : '—'}
            />
            <Row label="检查策略" value={info.checkAutomatically ?? '—'} />
            {pending ? (
              <Row
                label="待生效更新"
                value={pending.updateId ? pending.updateId.slice(0, 8) : '已下载'}
                mono
              />
            ) : null}
            <Text style={styles.hint}>
              {info.enabled
                ? 'App 启动时会自动检查热更新；新版本在下次冷启动生效。只有 JS / 图片等资源能热更新，改原生代码必须重新打包。'
                : '当前是开发构建或 Expo Go，expo-updates 不会启用。安装 release APK 后才会检查热更新。'}
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>更新</Text>
            <Text style={styles.hint}>
              点下面的按钮：先查有没有新版本，有就下载；下载完可以选择立即重启生效。
              发布端在 Expo 官方 EAS Update（expo.dev 的 @npcdyc/dsh-palm）。
            </Text>
            <View style={styles.actions}>
              <Btn
                label={buttonLabel}
                onPress={() => void checkAndUpdate()}
                disabled={busy !== null || !info.enabled}
                style={{ flex: 1 }}
              />
            </View>
            {note ? (
              <Pressable onPress={() => setNote(null)}>
                <Text style={[styles.note, info.enabled && { color: palette.text }]}>{note}</Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>完整模式 DSH 内核热更新（免重装 APK）</Text>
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
              官方 @deepseek-ai/dsh 发新版后，云端定时构建裁剪校验好的 linux-arm64 运行时层与插件清单；手机端一键下载覆盖生效，若新内核异常会自动回滚到内置版本。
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
                  label={dshBusy === 'check' ? '检查中…' : '检查 DSH 内核更新'}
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

          <Text style={styles.footnote}>
            界面与快速模式改动走上方 EAS 热更新；完整模式 DSH 内核与插件兼容库走本卡片独立热更新；仅当原生 Kotlin 代码变更时才需重新安装 APK。
          </Text>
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
    footnote: { color: c.textFaint, fontSize: 11.5, lineHeight: 17, paddingHorizontal: 2 },
  });
