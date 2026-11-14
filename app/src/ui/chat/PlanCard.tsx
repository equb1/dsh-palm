import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BrandIcon } from '../components/BrandIcon';
import { MarkdownView } from '../MarkdownView';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

function extractPlanPreview(text: string): { text: string; totalLines: number; truncated: boolean } {
  const lines = text.split('\n');
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (lines.length <= 10 && text.length <= 360) {
    return { text, totalLines: nonEmpty.length, truncated: false };
  }
  const preview = lines.slice(0, 10).join('\n').slice(0, 360).trimEnd();
  return { text: `${preview}\n…`, totalLines: nonEmpty.length, truncated: true };
}

/**
 * Plan 模式独立计划卡片：将计划回合与普通正文区分开，
 * 避免长计划刷屏，并支持一键进入独立审查窗口或直接批准执行。
 */
export const PlanCard = React.memo(function PlanCard({
  text,
  approved = false,
  streaming = false,
  fontScale = 1,
  onOpenReview,
  onApprove,
}: {
  text: string;
  approved?: boolean;
  streaming?: boolean;
  fontScale?: number;
  onOpenReview: () => void;
  onApprove?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const preview = React.useMemo(() => {
    if (!streaming) return extractPlanPreview(text);
    const trimmed = text.trim();
    if (!trimmed) return { text: '', totalLines: 0, truncated: false };
    const lines = trimmed.split('\n');
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    const snippet = lines.slice(0, 4).join('\n').slice(0, 160).trimEnd();
    return {
      text: lines.length > 4 || trimmed.length > 160 ? `${snippet}\n…` : snippet,
      totalLines: nonEmpty.length,
      truncated: lines.length > 4 || trimmed.length > 160,
    };
  }, [streaming, text]);

  return (
    <View style={[styles.card, approved && styles.cardApproved]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={[styles.iconBox, approved && styles.iconBoxApproved]}>
            <BrandIcon
              name={approved ? 'check' : 'layers'}
              size={14}
              color={approved ? palette.ok : palette.blue}
              strokeWidth={2}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>
              {streaming ? '正在制定执行计划…' : '执行计划'}
            </Text>
            <Text style={styles.meta}>
              {streaming
                ? preview.totalLines > 0
                  ? `已起草 ${preview.totalLines} 行 · ${text.trim().length} 字`
                  : '正在整理可执行步骤，完成后将弹出确认窗口'
                : approved
                  ? '已批准并进入执行 · 可随时回看'
                  : `共 ${Math.max(1, preview.totalLines)} 行 · 确认后再执行`}
            </Text>
          </View>
        </View>
        <View style={[styles.badge, approved ? styles.badgeOk : styles.badgePending]}>
          <Text style={[styles.badgeText, approved ? styles.badgeTextOk : styles.badgeTextPending]}>
            {streaming ? '生成中' : approved ? '已批准' : '待确认'}
          </Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={streaming ? '实时查看执行计划草稿' : '查看完整执行计划'}
        onPress={onOpenReview}
        style={({ pressed }) => [styles.previewWrap, pressed && { opacity: 0.82 }]}
      >
        {streaming ? (
          <Text style={styles.streamingHint}>
            {preview.totalLines > 0
              ? `方案已在独立计划窗口实时生成（已起草 ${preview.totalLines} 行 · ${text.trim().length} 字），点击可打开窗口查看…`
              : '正在独立计划窗口构思可执行步骤，稍候可直接在窗口内确认或修改…'}
          </Text>
        ) : preview.text ? (
          <MarkdownView text={preview.text} fontScale={fontScale} selectable={false} />
        ) : (
          <Text style={styles.streamingHint}>点击打开独立窗口查看执行计划…</Text>
        )}
        {!streaming && preview.truncated ? (
          <Text style={styles.expandHint}>点击打开独立窗口阅读完整计划 ›</Text>
        ) : null}
      </Pressable>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={streaming ? '实时查看草稿' : '查看完整计划'}
          onPress={onOpenReview}
          style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
        >
          <BrandIcon name="fileText" size={14} color={palette.text} />
          <Text style={styles.secondaryText}>
            {streaming ? '实时查看草稿' : approved ? '查看计划详情' : '独立窗口查看'}
          </Text>
        </Pressable>
        {!streaming && !approved && onApprove ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="批准并开始执行"
            onPress={onApprove}
            style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.8 }]}
          >
            <BrandIcon name="check" size={14} color="#FFFFFF" strokeWidth={2.2} />
            <Text style={styles.primaryText}>批准并执行</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    card: {
      borderRadius: radius.lg,
      backgroundColor: c.bgElevated,
      borderWidth: 1,
      borderColor: c.borderStrong,
      padding: space.md,
      gap: 10,
    },
    cardApproved: {
      borderColor: c.border,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    titleRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
    },
    iconBox: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconBoxApproved: {
      backgroundColor: c.okSoft,
    },
    title: {
      color: c.text,
      fontSize: 14,
      fontWeight: '700',
    },
    meta: {
      color: c.textDim,
      fontSize: 11.5,
      marginTop: 1,
    },
    badge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
    },
    badgePending: {
      backgroundColor: c.blueSoft,
    },
    badgeOk: {
      backgroundColor: c.okSoft,
    },
    badgeText: {
      fontSize: 11,
      fontWeight: '600',
    },
    badgeTextPending: {
      color: c.blue,
    },
    badgeTextOk: {
      color: c.ok,
    },
    previewWrap: {
      backgroundColor: c.glass,
      borderRadius: radius.md,
      paddingHorizontal: 10,
      paddingVertical: 8,
      maxHeight: 200,
      overflow: 'hidden',
      gap: 6,
    },
    expandHint: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
      paddingTop: 2,
    },
    streamingHint: {
      color: c.textDim,
      fontSize: 12.5,
      lineHeight: 18,
    },
    actions: {
      flexDirection: 'row',
      gap: 8,
    },
    secondaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
    },
    secondaryText: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    primaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.blue,
    },
    primaryText: {
      color: '#FFFFFF',
      fontSize: 13,
      fontWeight: '600',
    },
  });

