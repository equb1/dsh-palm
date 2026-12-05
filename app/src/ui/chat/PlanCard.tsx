import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  extractPlanTitle,
  type ExecutionWalkthroughSummary,
  type PlanTurnLifecycle,
} from '../../lib/planMode';
import { BrandIcon } from '../components/BrandIcon';
import { MarkdownView } from '../MarkdownView';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { CardEntrance } from './chatMotion';

function extractPlanPreview(text: string): { text: string; totalLines: number; truncated: boolean } {
  const lines = text.split('\n');
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (lines.length <= 10 && text.length <= 360) {
    return { text, totalLines: nonEmpty.length, truncated: false };
  }
  const preview = lines.slice(0, 10).join('\n').slice(0, 360).trimEnd();
  return { text: `${preview}\n…`, totalLines: nonEmpty.length, truncated: true };
}

function fileBasename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Plan 模式非阻塞产物卡片（对齐 Antigravity）：
 * - 展示真实方案标题与精简正文预览；
 * - 仅保留「查看全文」与「批准并执行」，修改意见直接在聊天输入框发送即可。
 */
export const PlanCard = React.memo(function PlanCard({
  text,
  approved = false,
  superseded = false,
  streaming = false,
  status,
  fontScale = 1,
  animateEntrance = false,
  onMorphStart,
  onOpenReview,
  onApprove,
}: {
  text: string;
  approved?: boolean;
  superseded?: boolean;
  streaming?: boolean;
  status?: PlanTurnLifecycle;
  fontScale?: number;
  animateEntrance?: boolean;
  onMorphStart?: () => void;
  onOpenReview: () => void;
  onApprove?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const resolvedStatus: PlanTurnLifecycle =
    status ?? (streaming ? 'streaming' : approved ? 'approved' : superseded ? 'superseded' : 'pending');
  const isStreaming = resolvedStatus === 'streaming';
  const isApproved = resolvedStatus === 'approved';
  const isDismissed = resolvedStatus === 'kept';
  const isSuperseded = resolvedStatus === 'superseded';
  const isPending = resolvedStatus === 'pending';
  const planTitle = React.useMemo(() => extractPlanTitle(text), [text]);
  const canApprove = isPending && Boolean(onApprove);
  const prevCanApproveRef = React.useRef(canApprove);
  React.useEffect(() => {
    if (prevCanApproveRef.current && !canApprove) {
      onMorphStart?.();
    }
    prevCanApproveRef.current = canApprove;
  }, [canApprove, onMorphStart]);
  const preview = React.useMemo(() => {
    if (!isStreaming) return extractPlanPreview(text);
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
  }, [isStreaming, text]);

  return (
    <CardEntrance animate={animateEntrance}>
      <View style={[styles.card, (isApproved || isSuperseded || isDismissed) && styles.cardMuted]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View
            style={[
              styles.iconBox,
              isApproved && styles.iconBoxApproved,
              (isSuperseded || isDismissed) && styles.iconBoxSuperseded,
            ]}
          >
            <BrandIcon
              name={isApproved ? 'check' : isDismissed ? 'fileText' : 'layers'}
              size={14}
              color={
                isApproved
                  ? palette.ok
                  : isDismissed || isSuperseded
                    ? palette.textDim
                    : palette.blue
              }
              strokeWidth={2}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={1}>
              {isStreaming ? '正在生成计划…' : planTitle}
            </Text>
            <Text style={styles.meta}>
              {isStreaming
                ? preview.totalLines > 0
                  ? `已生成 ${preview.totalLines} 行 · ${text.trim().length} 字`
                  : '正在整理实施计划…'
                : isApproved
                  ? '已批准并开始执行 · 可随时回看'
                  : isDismissed
                    ? '已退出计划模式 · 方案保留供回看'
                    : isSuperseded
                      ? '已有更新版本 · 当前版本仅保留回看'
                      : `共 ${Math.max(1, preview.totalLines)} 行 · 直接发消息可修改方案`}
            </Text>
          </View>
        </View>
        <View
          style={[
            styles.badge,
            isApproved
              ? styles.badgeOk
              : isDismissed || isSuperseded
                ? styles.badgeSuperseded
                : styles.badgePending,
          ]}
        >
          <Text
            style={[
              styles.badgeText,
              isApproved
                ? styles.badgeTextOk
                : isDismissed || isSuperseded
                  ? styles.badgeTextSuperseded
                  : styles.badgeTextPending,
            ]}
          >
            {isStreaming
              ? '生成中'
              : isApproved
                ? '已批准'
                : isDismissed
                  ? '已关闭'
                  : isSuperseded
                    ? '已更新'
                    : '待确认'}
          </Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isStreaming ? '实时查看方案草稿' : '查看完整方案'}
        onPress={onOpenReview}
        style={({ pressed }) => [styles.previewWrap, pressed && { opacity: 0.82 }]}
      >
        {isStreaming ? (
          <Text style={styles.streamingHint}>
            {preview.totalLines > 0
              ? `方案正在生成（已起草 ${preview.totalLines} 行 · ${text.trim().length} 字），点击可展开全文阅读…`
              : '正在分析并整理可执行方案或评估清单…'}
          </Text>
        ) : preview.text ? (
          <MarkdownView text={preview.text} fontScale={fontScale} selectable={false} />
        ) : (
          <Text style={styles.streamingHint}>点击打开全文窗口查看方案详情…</Text>
        )}
        {!isStreaming && preview.truncated ? (
          <Text style={styles.expandHint}>点击打开全文窗口阅读完整内容 ›</Text>
        ) : null}
      </Pressable>

      <View style={styles.actionsWrap}>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isStreaming ? '实时查看草稿' : '查看完整方案'}
            onPress={onOpenReview}
            style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
          >
            <BrandIcon name="fileText" size={14} color={palette.text} />
            <Text style={styles.secondaryText}>
              {isStreaming
                ? '实时查看'
                : isApproved
                  ? '查看方案详情'
                  : isSuperseded
                    ? '查看旧版方案'
                    : '查看全文'}
            </Text>
          </Pressable>
          {canApprove && onApprove ? (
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
      </View>
    </CardEntrance>
  );
});

/**
 * 计划执行完成报告（Walkthrough）轻量产物卡：
 * 零额外大模型轮次，基于本次执行回合的工具块与最终总结生成紧凑验收入口，
 * 点击直接打开统一全屏文档窗阅读与复制。
 */
export const WalkthroughCard = React.memo(function WalkthroughCard({
  summary,
  animateEntrance = false,
  onOpenReport,
}: {
  summary: ExecutionWalkthroughSummary;
  animateEntrance?: boolean;
  onOpenReport: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const shownFiles = summary.touchedFiles.slice(0, 3);
  const extraFiles = Math.max(0, summary.touchedFiles.length - shownFiles.length);
  const metaParts: string[] = [];
  if (summary.toolCount > 0) metaParts.push(`执行 ${summary.toolCount} 次工具`);
  if (summary.touchedFiles.length > 0) metaParts.push(`涉及 ${summary.touchedFiles.length} 个文件`);
  metaParts.push(`总结 ${summary.lineCount} 行`);

  return (
    <CardEntrance animate={animateEntrance}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="查看完整执行完成报告"
        onPress={onOpenReport}
        style={({ pressed }) => [styles.walkthroughCard, pressed && { opacity: 0.84 }]}
      >
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={[styles.iconBox, styles.iconBoxApproved]}>
            <BrandIcon name="check" size={14} color={palette.ok} strokeWidth={2.2} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>执行完成报告</Text>
            <Text style={styles.meta}>{metaParts.join(' · ')}</Text>
          </View>
        </View>
        <View style={[styles.badge, styles.badgeOk]}>
          <Text style={[styles.badgeText, styles.badgeTextOk]}>已完成</Text>
        </View>
      </View>
      {shownFiles.length > 0 ? (
        <View style={styles.fileChipRow}>
          {shownFiles.map((file) => (
            <View key={file} style={styles.fileChip}>
              <Text style={styles.fileChipText} numberOfLines={1}>
                {fileBasename(file)}
              </Text>
            </View>
          ))}
          {extraFiles > 0 ? (
            <View style={styles.fileChip}>
              <Text style={styles.fileChipText}>+{extraFiles}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={styles.walkthroughFooter}>
        <BrandIcon name="fileText" size={13} color={palette.blue} />
        <Text style={styles.walkthroughLink}>打开独立窗口查看完整报告 ›</Text>
      </View>
      </Pressable>
    </CardEntrance>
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
    cardMuted: {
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
    iconBoxSuperseded: {
      backgroundColor: c.glassStrong,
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
    badgeSuperseded: {
      backgroundColor: c.glassStrong,
    },
    badgeKept: {
      backgroundColor: c.glassStrong,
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
    badgeTextSuperseded: {
      color: c.textDim,
    },
    badgeTextKept: {
      color: c.text,
    },
    walkthroughCard: {
      marginTop: 4,
      borderRadius: radius.lg,
      backgroundColor: c.bgElevated,
      borderWidth: 1,
      borderColor: c.border,
      padding: space.md,
      gap: 8,
    },
    fileChipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    fileChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.sm,
      backgroundColor: c.glass,
      maxWidth: 150,
    },
    fileChipText: {
      color: c.textDim,
      fontSize: 11,
      fontWeight: '500',
    },
    walkthroughFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingTop: 2,
    },
    walkthroughLink: {
      color: c.blue,
      fontSize: 12.5,
      fontWeight: '600',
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
    actionsWrap: {
      gap: 8,
    },
    approveSlotInner: {
      paddingTop: 0,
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

