import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  clearStorageBucket,
  getStorageBreakdown,
  hostAvailable,
  type StorageBreakdown,
  type StorageBucketId,
} from '../../lib/host';
import { confirmAppDialog, showToast } from '../../lib/uiDialog';
import { IconButton } from '../parts';
import { useStackPressRetentionOffset } from '../components/ScreenStack';
import { store } from '../useStore';
import {
  radius,
  space,
  topInset,
  useTheme,
  useThemedStyles,
  type Palette,
  type Theme,
} from '../theme';

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 100 ? kb.toFixed(1).replace(/\.0$/, '') : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 100 ? mb.toFixed(2).replace(/\.?0+$/, '') : mb.toFixed(1).replace(/\.0$/, '')} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2).replace(/\.?0+$/, '')} GB`;
}

interface BucketItem {
  id: Exclude<StorageBucketId, 'all_safe'>;
  title: string;
  bytes: number;
  desc: string;
  confirmTitle: string;
  confirmBody: string;
  confirmLabel?: string;
  danger?: boolean;
}

export function StorageScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette, resolved } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const pressRetention = useStackPressRetentionOffset();

  const [data, setData] = React.useState<StorageBreakdown | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [busyBucket, setBusyBucket] = React.useState<StorageBucketId | null>(null);

  const load = React.useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const next = await getStorageBreakdown();
      setData(next);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void load(false);
  }, [load]);

  const runClear = React.useCallback(
    async (
      bucket: StorageBucketId,
      confirmTitle: string,
      confirmBody: string,
      opts?: { confirmLabel?: string; danger?: boolean },
    ) => {
      if (busyBucket) return;
      const confirmed = await confirmAppDialog({
        title: confirmTitle,
        message: confirmBody,
        confirmLabel: opts?.confirmLabel ?? '确认清除',
        cancelLabel: '取消',
        destructive: opts?.danger,
      });
      if (!confirmed) return;

      setBusyBucket(bucket);
      try {
        const res = await clearStorageBucket(bucket);
        if (bucket === 'local_sessions' && res.ok) {
          void store.refreshSessions();
        }
        if (bucket === 'asr_model' && res.ok) {
          void store.refreshOfflineAsrStatus();
        }
        const freedLabel = res.freedBytes > 0 ? `（释放 ${formatStorageBytes(res.freedBytes)}）` : '';
        showToast(`${res.message || (res.ok ? '已清理' : '清理失败')}${freedLabel}`, {
          tone: res.ok ? 'success' : 'warn',
        });
        await load(true);
      } finally {
        setBusyBucket(null);
      }
    },
    [busyBucket, load],
  );

  const buckets: BucketItem[] = React.useMemo(() => {
    if (!data) return [];
    return [
      {
        id: 'temp_cache',
        title: '临时缓存',
        bytes: data.tempCacheBytes,
        desc: '应用运行产生的临时数据，包括更新包残留、语音/朗读缓存、截屏缓存与运行日志。清理后不影响正常使用。',
        confirmTitle: '清除临时缓存？',
        confirmBody: `将释放约 ${formatStorageBytes(data.tempCacheBytes)} 临时缓存，不会影响会话、工作区文件与个人长期记忆。`,
      },
      {
        id: 'runtime_cache',
        title: '本地运行环境缓存',
        bytes: data.runtimeCacheBytes,
        desc: '按需展开的本地 Linux 工具链与 Python/Office 环境。清理后不影响日常对话，下次执行本地任务时自动恢复。',
        confirmTitle: '清除本地运行环境缓存？',
        confirmBody: `将释放约 ${formatStorageBytes(data.runtimeCacheBytes)} 空间，保留日常对话底座、会话与全部工作区文件。`,
      },
      {
        id: 'asr_model',
        title: '离线语音识别模型',
        bytes: data.asrModelBytes,
        desc: '本地离线语音转文字模型（SenseVoice）。清理后仍可使用在线语音识别，需要离线识别时可在语音设置重新下载。',
        confirmTitle: '删除离线语音模型？',
        confirmBody: `将释放 ${formatStorageBytes(data.asrModelBytes)}。如需再次离线转文字，可在「语音与朗读」重新下载。`,
      },
      {
        id: 'uploads_exports',
        title: '上传附件与导出文件',
        bytes: data.uploadsExportsBytes,
        desc: '对话中上传的图片/文档副本与导出的记录压缩包。清理后历史消息中的本地图片预览将不可见，不影响文字记录。',
        confirmTitle: '清除上传附件与导出文件？',
        confirmBody: `将删除 ${formatStorageBytes(data.uploadsExportsBytes)} 的本地上传副本与导出压缩包，历史聊天中的图片缩略图将无法预览。`,
        danger: true,
      },
      {
        id: 'backups',
        title: '本地备份文件',
        bytes: data.backupsBytes,
        desc: '保存在本机的全量备份压缩包（Vault ZIP）。如已导出到电脑或网盘，可安全清理。',
        confirmTitle: '清除本地备份文件？',
        confirmBody: `将删除 ${formatStorageBytes(data.backupsBytes)} 的本地备份压缩包。请确认重要备份已另存。`,
        danger: true,
      },
      {
        id: 'local_sessions',
        title: '本机对话数据',
        bytes: data.localSessionsBytes,
        desc: '仅保存在本机的对话记录。清理后无法恢复，个人长期记忆（MEMORY.md）与技能文件不会被删除。',
        confirmTitle: '清除全部本机对话数据？',
        confirmBody: `将永久删除本机所有会话记录（${formatStorageBytes(data.localSessionsBytes)}），操作不可撤销。个人长期记忆与已装技能会被保留。`,
        confirmLabel: '确认清空会话',
        danger: true,
      },
    ];
  }, [data]);

  const totalDisplayBytes = data ? data.cleanableTotalBytes : 0;
  const safeBytes = data ? data.safeCleanableBytes : 0;
  const fixedTotalBytes = data ? data.apkAndLibsBytes + data.lightBaseBytes : 0;

  return (
    <View style={[styles.root, resolved === 'seaside' && { backgroundColor: 'transparent' }]}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>存储空间</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={palette.blue}
          />
        }
      >
        {/* 顶部总览区：对标简洁清晰的占用展示 + 右侧「全部清除」胶囊 */}
        <View style={styles.heroRow}>
          <View style={styles.heroLeft}>
            <Text style={styles.heroLabel}>Crabstack 可管理数据空间</Text>
            {loading && !data ? (
              <View style={styles.heroLoadingRow}>
                <ActivityIndicator size="small" color={palette.blue} />
                <Text style={styles.heroLoadingText}>正在统计空间…</Text>
              </View>
            ) : (
              <Text style={styles.heroValue}>{formatStorageBytes(totalDisplayBytes)}</Text>
            )}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="全部清除安全缓存"
            disabled={!hostAvailable || busyBucket !== null || safeBytes <= 0}
            pressRetentionOffset={pressRetention}
            onPress={() =>
              void runClear(
                'all_safe',
                '一键清除全部安全缓存？',
                `将清理临时缓存与本地运行环境缓存（共约 ${formatStorageBytes(safeBytes)}）。\n\n你的本机对话记录、工作区文档、个人长期记忆、技能与离线语音模型都会完整保留。`,
                { confirmLabel: '全部清除' },
              )
            }
            style={({ pressed }) => [
              styles.clearAllBtn,
              (!hostAvailable || safeBytes <= 0) && styles.clearAllBtnDisabled,
              pressed && { opacity: 0.82, transform: [{ scale: 0.97 }] },
            ]}
          >
            {busyBucket === 'all_safe' ? (
              <ActivityIndicator size="small" color={palette.onAccent} />
            ) : (
              <Text
                style={[
                  styles.clearAllText,
                  (!hostAvailable || safeBytes <= 0) && styles.clearAllTextDisabled,
                ]}
              >
                全部清除
              </Text>
            )}
          </Pressable>
        </View>

        {!hostAvailable ? (
          <View style={styles.card}>
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyTitle}>当前环境暂不支持统计本机存储</Text>
              <Text style={styles.itemDesc}>请在 Android 真机安装包中使用存储空间管理功能。</Text>
            </View>
          </View>
        ) : (
          <>
            <View style={styles.card}>
              {buckets.map((item, idx) => {
                const isBusy = busyBucket === item.id;
                const disabled = busyBucket !== null || item.bytes <= 0;
                return (
                  <View
                    key={item.id}
                    style={[styles.row, idx > 0 && styles.rowBorder]}
                  >
                    <View style={styles.rowTop}>
                      <View style={styles.rowTitleCol}>
                        <Text style={styles.itemTitle}>{item.title}</Text>
                        <Text style={styles.itemSize}>{formatStorageBytes(item.bytes)}</Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`清除${item.title}`}
                        disabled={disabled}
                        pressRetentionOffset={pressRetention}
                        onPress={() =>
                          void runClear(item.id, item.confirmTitle, item.confirmBody, {
                            confirmLabel: item.confirmLabel,
                            danger: item.danger,
                          })
                        }
                        style={({ pressed }) => [
                          styles.clearBtn,
                          item.danger && item.bytes > 0 && styles.clearBtnDanger,
                          disabled && styles.clearBtnDisabled,
                          pressed && !disabled && { opacity: 0.72, transform: [{ scale: 0.97 }] },
                        ]}
                      >
                        {isBusy ? (
                          <ActivityIndicator
                            size="small"
                            color={item.danger ? palette.danger : palette.text}
                          />
                        ) : (
                          <Text
                            style={[
                              styles.clearBtnText,
                              item.danger && item.bytes > 0 && styles.clearBtnTextDanger,
                              disabled && styles.clearBtnTextDisabled,
                            ]}
                          >
                            清除
                          </Text>
                        )}
                      </Pressable>
                    </View>
                    <Text style={styles.itemDesc}>{item.desc}</Text>
                  </View>
                );
              })}
            </View>

            {/* 底部固定组件透明说明卡片 */}
            {data ? (
              <View style={styles.fixedCard}>
                <View style={styles.fixedHeader}>
                  <Text style={styles.fixedTitle}>基础运行组件（系统固定占用）</Text>
                  <Text style={styles.fixedTotal}>{formatStorageBytes(fixedTotalBytes)}</Text>
                </View>
                <Text style={styles.fixedMeta}>
                  应用本体与原生库 {formatStorageBytes(data.apkAndLibsBytes)} · 日常轻量底座{' '}
                  {formatStorageBytes(data.lightBaseBytes)}
                </Text>
                <Text style={styles.fixedHint}>
                  为保障离线能力与本地运行环境随时可用，以上核心组件不参与清理；「全部清除」仅释放临时缓存与重型运行环境缓存，绝不误删会话、文件与记忆。
                </Text>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (theme: Theme) => {
  const c: Palette = theme.palette;
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
      paddingTop: topInset,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingVertical: 10,
    },
    title: {
      fontSize: 17,
      fontWeight: '600',
      color: c.text,
      letterSpacing: -0.2,
    },
    body: {
      flex: 1,
    },
    scroll: {
      paddingHorizontal: space.lg,
      paddingTop: 10,
      paddingBottom: 36,
      gap: 16,
    },
    heroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 4,
      paddingVertical: 6,
      gap: 12,
    },
    heroLeft: {
      flex: 1,
      gap: 4,
    },
    heroLabel: {
      fontSize: 13.5,
      color: c.textDim,
      fontWeight: '500',
    },
    heroValue: {
      fontSize: 32,
      lineHeight: 38,
      fontWeight: '700',
      color: c.text,
      letterSpacing: -0.8,
    },
    heroLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      height: 38,
    },
    heroLoadingText: {
      fontSize: 14,
      color: c.textDim,
    },
    clearAllBtn: {
      paddingHorizontal: 22,
      height: 42,
      borderRadius: 999,
      backgroundColor: theme.resolved === 'dark' ? c.blue : c.text,
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 104,
    },
    clearAllBtnDisabled: {
      backgroundColor: c.glass,
    },
    clearAllText: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.resolved === 'dark' ? c.onAccent : c.bg,
    },
    clearAllTextDisabled: {
      color: c.textFaint,
    },
    card: {
      borderRadius: radius.xl,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 18,
      paddingVertical: 4,
    },
    row: {
      paddingVertical: 16,
      gap: 8,
    },
    rowBorder: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    rowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    rowTitleCol: {
      flex: 1,
      gap: 4,
    },
    itemTitle: {
      fontSize: 15,
      fontWeight: '500',
      color: c.text,
    },
    itemSize: {
      fontSize: 20,
      lineHeight: 25,
      fontWeight: '700',
      color: c.text,
      letterSpacing: -0.3,
    },
    itemDesc: {
      fontSize: 12.5,
      lineHeight: 19,
      color: c.textDim,
    },
    clearBtn: {
      paddingHorizontal: 18,
      height: 36,
      minWidth: 74,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.bg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    clearBtnDanger: {
      borderColor: c.dangerBorderSoft,
      backgroundColor: c.dangerSoft,
    },
    clearBtnDisabled: {
      borderColor: c.border,
      backgroundColor: c.glass,
      opacity: 0.6,
    },
    clearBtnText: {
      fontSize: 13.5,
      fontWeight: '500',
      color: c.text,
    },
    clearBtnTextDanger: {
      color: c.danger,
    },
    clearBtnTextDisabled: {
      color: c.textFaint,
    },
    fixedCard: {
      borderRadius: radius.lg,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: 14,
      gap: 6,
    },
    fixedHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    fixedTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textDim,
    },
    fixedTotal: {
      fontSize: 13.5,
      fontWeight: '600',
      color: c.text,
    },
    fixedMeta: {
      fontSize: 12,
      color: c.textDim,
    },
    fixedHint: {
      fontSize: 11.5,
      lineHeight: 17,
      color: c.textFaint,
    },
    emptyWrap: {
      paddingVertical: 28,
      alignItems: 'center',
      gap: 6,
    },
    emptyTitle: {
      fontSize: 15,
      fontWeight: '600',
      color: c.text,
    },
  });
};
