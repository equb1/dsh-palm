import React from 'react';
import { Animated, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { UnifiedUpdateOffer } from '../../lib/appRelease';
import { formatBytesCompact } from '../../lib/dshRuntimeUpdate';
import type { ApkDownloadProgress } from '../../lib/host';
import { Btn, Pill } from '../parts';
import { motion, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { BottomSheet } from './BottomSheet';
import { BrandIcon } from './BrandIcon';

export type UpdateModalStage =
  | 'ready'
  | 'downloading'
  | 'ota-ready'
  | 'apk-needs-permission'
  | 'apk-launched'
  | 'error';

function formatPublishedAt(raw?: string): string | null {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 统一更新弹窗（同时覆盖「完整安装包 APK」与「同版本热更新 OTA」）：
 *  - 先展示版本标签与清晰的条列式更新内容（脱敏无个人信息）；
 *  - 用户点击确认后再开始下载；
 *  - APK 支持应用内实时进度条 + 调起系统安装器（及权限引导/浏览器兜底）；
 *  - 热更新下载完成后支持一键重启生效。
 */
export function AppUpdateModal({
  visible,
  offer,
  stage,
  apkProgress,
  otaProgress = null,
  errorMessage,
  nativeApkSupported,
  onClose,
  onStartDownload,
  onCancelDownload,
  onRestartOta,
  onInstallApk,
}: {
  visible: boolean;
  offer: UnifiedUpdateOffer | null;
  stage: UpdateModalStage;
  apkProgress: ApkDownloadProgress | null;
  otaProgress?: number | null;
  errorMessage: string | null;
  nativeApkSupported: boolean;
  onClose: () => void;
  onStartDownload: () => void;
  onCancelDownload: () => void;
  onRestartOta: () => void;
  onInstallApk: () => void;
}): React.ReactElement | null {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);

  const isApk = offer?.kind === 'apk';
  const otaDownloading = Boolean(visible && offer && !isApk && stage === 'downloading');
  const [otaDisplayPct, setOtaDisplayPct] = React.useState(0);
  const otaRealRef = React.useRef<number | null>(otaProgress);
  otaRealRef.current = otaProgress;
  const fillAnim = React.useRef(new Animated.Value(0)).current;
  const shimmerAnim = React.useRef(new Animated.Value(0)).current;
  const [trackWidth, setTrackWidth] = React.useState(0);

  // OTA 下载动态进度：优先跟踪 expo-updates 原生 downloadProgress，无 Content-Length 时以平滑曲线持续推进
  React.useEffect(() => {
    if (!otaDownloading) {
      setOtaDisplayPct(stage === 'ota-ready' ? 100 : 0);
      return;
    }
    setOtaDisplayPct(8);
    const timer = setInterval(() => {
      setOtaDisplayPct((prev) => {
        const nativeRatio = otaRealRef.current;
        if (typeof nativeRatio === 'number' && Number.isFinite(nativeRatio) && nativeRatio > 0) {
          const nativeTarget = nativeRatio >= 0.99 ? 98 : Math.min(96, Math.round(nativeRatio * 96));
          if (nativeTarget > prev) {
            return Math.min(nativeTarget, prev + Math.max(2, Math.ceil((nativeTarget - prev) * 0.45)));
          }
          return prev;
        }
        if (prev >= 88) return prev;
        const step = Math.max(0.7, (88 - prev) * 0.075);
        return Math.min(88, Number((prev + step).toFixed(1)));
      });
    }, 120);
    return () => clearInterval(timer);
  }, [otaDownloading, stage]);

  const rawApkPct = Math.max(0, Math.min(100, Math.round(apkProgress?.progress ?? 0)));
  const activePct = isApk
    ? Math.max(4, rawApkPct)
    : stage === 'ota-ready'
      ? 100
      : Math.max(6, Math.min(99, Math.round(otaDisplayPct)));

  React.useEffect(() => {
    if (stage !== 'downloading') {
      fillAnim.setValue(0);
      return;
    }
    Animated.timing(fillAnim, {
      toValue: activePct / 100,
      duration: motion.duration.fast,
      easing: motion.easing.fluid,
      useNativeDriver: false,
    }).start();
  }, [activePct, fillAnim, stage]);

  React.useEffect(() => {
    if (!otaDownloading) {
      shimmerAnim.stopAnimation();
      shimmerAnim.setValue(0);
      return;
    }
    shimmerAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(shimmerAnim, {
        toValue: 1,
        duration: 1350,
        easing: motion.easing.emphasis,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [otaDownloading, shimmerAnim]);

  if (!offer) return null;

  const dateText = formatPublishedAt(offer.publishedAt);
  const sizeText = isApk && offer.sizeBytes ? formatBytesCompact(offer.sizeBytes) : null;
  const metaParts = [
    `v${offer.version}`,
    ...(sizeText ? [sizeText] : []),
    ...(dateText ? [dateText] : []),
  ];

  const pct = rawApkPct;
  const dlText =
    apkProgress && apkProgress.totalBytes > 0
      ? `${formatBytesCompact(apkProgress.bytesDownloaded)} / ${formatBytesCompact(apkProgress.totalBytes)} (${pct}%)`
      : apkProgress && apkProgress.bytesDownloaded > 0
        ? `已下载 ${formatBytesCompact(apkProgress.bytesDownloaded)}`
        : '准备下载…';
  const otaStageLabel =
    activePct < 15
      ? '正在连接更新服务器…'
      : activePct >= 90
        ? '正在校验并写入热更新…'
        : '正在下载热更新资源…';
  const animatedFillWidth = fillAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });
  const shimmerTranslateX = shimmerAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-72, Math.max(180, trackWidth + 72)],
  });

  const handleClose = (): void => {
    if (stage === 'downloading') return;
    onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={handleClose} sheetStyle={styles.sheet}>
      <View style={styles.content}>
        <View style={styles.heroRow}>
          <View style={[styles.heroIcon, { backgroundColor: c.blueSoft }]}>
            <BrandIcon name={isApk ? 'download' : 'sparkles'} size={20} color={c.blue} />
          </View>
          <View style={styles.heroText}>
            <View style={styles.titleRow}>
              <Text style={styles.title} numberOfLines={1}>
                {offer.title}
              </Text>
              <Pill>
                <Text style={[styles.kindBadge, { color: isApk ? c.blue : c.ok }]}>
                  {isApk ? '完整安装包' : '热更新 · 免重装'}
                </Text>
              </Pill>
            </View>
            <Text style={styles.meta}>{metaParts.join(' · ')}</Text>
          </View>
        </View>

        <View style={styles.notesCard}>
          <Text style={styles.notesHeader}>本次更新内容</Text>
          <ScrollView style={styles.notesScroll} nestedScrollEnabled>
            <View style={styles.notesList}>
              {offer.notes.map((line, idx) => (
                <View key={`${idx}-${line.slice(0, 16)}`} style={styles.noteRow}>
                  <View style={styles.noteDot} />
                  <Text style={styles.noteText}>{line}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>

        {stage === 'downloading' ? (
          <View style={styles.progressBox}>
            <View style={styles.progressTop}>
              <Text style={styles.progressLabel}>
                {isApk ? (apkProgress?.phase || '正在下载安装包…') : otaStageLabel}
              </Text>
              <Text style={styles.progressMeta}>
                {isApk ? dlText : `${activePct}%`}
              </Text>
            </View>
            <View
              style={styles.progressTrack}
              onLayout={(e) => {
                const w = e.nativeEvent.layout.width;
                if (w > 0) setTrackWidth(w);
              }}
            >
              <Animated.View
                style={[
                  styles.progressFill,
                  {
                    width: animatedFillWidth,
                    backgroundColor: c.blue,
                  },
                ]}
              />
              {otaDownloading ? (
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.progressShimmer,
                    { transform: [{ translateX: shimmerTranslateX }] },
                  ]}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        {stage === 'ota-ready' ? (
          <View style={[styles.banner, { backgroundColor: c.okSoft, borderColor: c.ok }]}>
            <Text style={[styles.bannerText, { color: c.text }]}>
              热更新已下载完成，重启应用后立即生效（本地会话与配置完整保留）。
            </Text>
          </View>
        ) : null}

        {stage === 'apk-needs-permission' ? (
          <View style={[styles.banner, { backgroundColor: c.blueSoft, borderColor: c.infoBorder }]}>
            <Text style={[styles.bannerText, { color: c.text }]}>
              安装包已下载完成。请在刚打开的系统页面开启「允许安装未知应用」，返回后点下方按钮即可直接安装。
            </Text>
          </View>
        ) : null}

        {stage === 'apk-launched' ? (
          <View style={[styles.banner, { backgroundColor: c.okSoft, borderColor: c.ok }]}>
            <Text style={[styles.bannerText, { color: c.text }]}>
              已调起系统安装界面，请按提示完成覆盖安装（所有本地数据与密钥均会保留）。
            </Text>
          </View>
        ) : null}

        {stage === 'error' && errorMessage ? (
          <View style={[styles.banner, { backgroundColor: c.warnSoft, borderColor: c.warn }]}>
            <Text style={[styles.bannerText, { color: c.text }]}>{errorMessage}</Text>
          </View>
        ) : null}

        <View style={styles.actions}>
          {stage === 'ready' ? (
            <>
              <Btn
                label={
                  isApk
                    ? nativeApkSupported
                      ? '立即下载并安装'
                      : '前往下载完整安装包'
                    : '立即下载并更新'
                }
                kind="primary"
                onPress={onStartDownload}
              />
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => [styles.ghostRow, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.ghostText}>稍后再说</Text>
              </Pressable>
            </>
          ) : null}

          {stage === 'downloading' ? (
            isApk ? (
              <Btn label="取消下载" kind="ghost" onPress={onCancelDownload} />
            ) : (
              <Btn label="下载中，请稍候…" kind="ghost" disabled onPress={() => undefined} />
            )
          ) : null}

          {stage === 'ota-ready' ? (
            <>
              <Btn label="立即重启生效" kind="primary" onPress={onRestartOta} />
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => [styles.ghostRow, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.ghostText}>稍后手动重启</Text>
              </Pressable>
            </>
          ) : null}

          {stage === 'apk-needs-permission' || stage === 'apk-launched' ? (
            <>
              <Btn
                label={stage === 'apk-needs-permission' ? '已开启权限，立即安装' : '再次拉起安装界面'}
                kind="primary"
                onPress={onInstallApk}
              />
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => [styles.ghostRow, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.ghostText}>关闭</Text>
              </Pressable>
            </>
          ) : null}

          {stage === 'error' ? (
            <>
              <Btn label="重试下载" kind="primary" onPress={onStartDownload} />
              <View style={styles.errorRow}>
                {isApk ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void Linking.openURL(offer.apkUrl);
                    }}
                    style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.7 }]}
                  >
                    <Text style={styles.secondaryBtnText}>浏览器下载 APK</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={onClose}
                  style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.7 }]}
                >
                  <Text style={styles.ghostText}>关闭</Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </View>
      </View>
    </BottomSheet>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    sheet: {
      paddingHorizontal: space.lg,
      paddingTop: space.sm,
      paddingBottom: space.xl,
    },
    content: {
      gap: 14,
    },
    heroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    heroIcon: {
      width: 42,
      height: 42,
      borderRadius: 21,
      alignItems: 'center',
      justifyContent: 'center',
    },
    heroText: {
      flex: 1,
      gap: 3,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    title: {
      flexShrink: 1,
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
    },
    kindBadge: {
      fontSize: 11,
      fontWeight: '600',
    },
    meta: {
      color: c.textDim,
      fontSize: 12,
    },
    notesCard: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: 8,
    },
    notesHeader: {
      color: c.text,
      fontSize: 13,
      fontWeight: '700',
    },
    notesScroll: {
      maxHeight: 220,
    },
    notesList: {
      gap: 7,
    },
    noteRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    noteDot: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      backgroundColor: c.blue,
      marginTop: 7,
    },
    noteText: {
      flex: 1,
      color: c.text,
      fontSize: 13,
      lineHeight: 19,
    },
    progressBox: {
      gap: 6,
    },
    progressTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    progressLabel: {
      color: c.text,
      fontSize: 12.5,
      fontWeight: '600',
    },
    progressMeta: {
      color: c.textDim,
      fontSize: 11.5,
    },
    progressTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: c.glassStrong,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      borderRadius: 3,
    },
    progressShimmer: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 0,
      width: 64,
      borderRadius: 3,
      backgroundColor: 'rgba(255, 255, 255, 0.34)',
    },
    banner: {
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    bannerText: {
      fontSize: 12.5,
      lineHeight: 18,
    },
    actions: {
      gap: 8,
      marginTop: 2,
    },
    ghostRow: {
      alignItems: 'center',
      paddingVertical: 9,
      borderRadius: radius.md,
    },
    ghostText: {
      color: c.textDim,
      fontSize: 13,
      fontWeight: '500',
    },
    errorRow: {
      flexDirection: 'row',
      gap: 8,
    },
    secondaryBtn: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
    },
    secondaryBtnText: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
  });
