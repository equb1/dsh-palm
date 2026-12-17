import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { openAppSettings } from '../../lib/host';
import type { VoiceFeedback } from '../../lib/voiceErrors';
import { font, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { store } from '../useStore';
import { BrandIcon } from './BrandIcon';
import { SmoothCollapse } from './MotionPrimitives';

/**
 * 语音模块结构化反馈卡片（替换原始红字报错与英文 Socket 异常）：
 *  - 按语义级别（info / warn / error）柔和着色，不再用刺眼红条吓用户；
 *  - 提供一步到位的恢复动作按钮（前往配置 Key / 重试下载 / 开启权限 / 语音设置）；
 *  - 若底层有技术细节（如镜像错误或 HTTP 状态），默认折叠，点击「查看详情」再展开。
 */
export function VoiceFeedbackCard({
  feedback,
  onDismiss,
  onAction,
  compact = false,
}: {
  feedback: VoiceFeedback;
  onDismiss?: () => void;
  onAction?: () => void;
  compact?: boolean;
}): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [detailOpen, setDetailOpen] = React.useState(false);

  React.useEffect(() => {
    setDetailOpen(false);
  }, [feedback]);

  const tonePalette =
    feedback.tone === 'info'
      ? {
          bg: c.blueSoft,
          border: c.infoBorder,
          accent: c.blue,
          icon: 'info' as const,
        }
      : feedback.tone === 'warn'
        ? {
            bg: c.warnSoft,
            border: c.warn,
            accent: c.warn,
            icon: 'alert' as const,
          }
        : {
            bg: c.dangerSoft,
            border: c.danger,
            accent: c.danger,
            icon: 'alert' as const,
          };

  const handleAction = (): void => {
    if (onAction) {
      onAction();
      return;
    }
    switch (feedback.actionKind) {
      case 'open-tts-key':
        store.openTtsKeySettings();
        break;
      case 'open-voice-settings':
        store.openVoiceApiSettings();
        break;
      case 'retry-offline-download':
        void store.downloadOfflineAsrModel();
        break;
      case 'open-app-settings':
        void openAppSettings();
        break;
      case 'dismiss':
      default:
        onDismiss?.();
        break;
    }
  };

  return (
    <View
      style={[
        styles.card,
        compact && styles.cardCompact,
        {
          backgroundColor: tonePalette.bg,
          borderColor: tonePalette.border,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={styles.iconWrap}>
          <BrandIcon name={tonePalette.icon} size={15} color={tonePalette.accent} />
        </View>
        <View style={styles.textCol}>
          <Text style={[styles.title, { color: c.text }]}>{feedback.title}</Text>
          <Text style={styles.desc}>{feedback.description}</Text>
        </View>
        {onDismiss ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭提示"
            onPress={onDismiss}
            hitSlop={8}
            style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.6 }]}
          >
            <BrandIcon name="close" size={14} color={c.textDim} />
          </Pressable>
        ) : null}
      </View>

      {feedback.actionLabel || feedback.technicalDetail ? (
        <View style={styles.footerRow}>
          {feedback.actionLabel ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleAction}
              style={({ pressed }) => [
                styles.actionBtn,
                { borderColor: tonePalette.accent },
                pressed && { opacity: 0.72 },
              ]}
            >
              <Text style={[styles.actionBtnText, { color: tonePalette.accent }]}>
                {feedback.actionLabel}
              </Text>
            </Pressable>
          ) : null}
          {feedback.technicalDetail ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setDetailOpen((v) => !v)}
              hitSlop={6}
              style={({ pressed }) => [styles.detailToggle, pressed && { opacity: 0.65 }]}
            >
              <Text style={styles.detailToggleText}>
                {detailOpen ? '收起技术详情 ▴' : '查看技术详情 ▾'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {feedback.technicalDetail ? (
        <SmoothCollapse open={detailOpen} defaultMaxHeight={200}>
          <View style={styles.detailBox}>
            <Text style={styles.detailText} selectable>
              {feedback.technicalDetail}
            </Text>
          </View>
        </SmoothCollapse>
      ) : null}
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    card: {
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: space.md,
      paddingVertical: 11,
      gap: 8,
    },
    cardCompact: {
      marginHorizontal: space.md,
      marginBottom: space.xs,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 9,
    },
    iconWrap: {
      marginTop: 1,
    },
    textCol: {
      flex: 1,
      gap: 2,
    },
    title: {
      fontSize: 13.5,
      fontWeight: '700',
      lineHeight: 18,
    },
    desc: {
      color: c.textDim,
      fontSize: 12,
      lineHeight: 17,
    },
    closeBtn: {
      padding: 2,
    },
    footerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 10,
      paddingLeft: 24,
    },
    actionBtn: {
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      backgroundColor: c.glassStrong,
    },
    actionBtnText: {
      fontSize: 12,
      fontWeight: '600',
    },
    detailToggle: {
      paddingVertical: 4,
    },
    detailToggleText: {
      color: c.textFaint,
      fontSize: 11.5,
    },
    detailBox: {
      marginLeft: 24,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    detailText: {
      fontFamily: font.mono,
      color: c.textDim,
      fontSize: 11,
      lineHeight: 16,
    },
  });
