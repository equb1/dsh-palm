import React from 'react';
import { Clipboard, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '../components/BottomSheet';
import { BrandIcon } from '../components/BrandIcon';
import { MarkdownView } from '../MarkdownView';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

/**
 * 移动端独立计划审阅与确认窗口：
 * 参考主流 Agent（Antigravity / DSH）的独立 Plan 窗口体验，
 * 顶部清晰审阅计划全文，底部单手拇指区一键批准执行或提修改意见。
 */
export function PlanReviewSheet({
  visible,
  text,
  approved = false,
  streaming = false,
  fontScale = 1,
  onClose,
  onApprove,
  onRevise,
}: {
  visible: boolean;
  text: string;
  approved?: boolean;
  streaming?: boolean;
  fontScale?: number;
  onClose: () => void;
  onApprove?: () => void;
  onRevise?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!visible) setCopied(false);
  }, [visible]);

  const copyPlan = (): void => {
    Clipboard.setString(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} sheetStyle={styles.sheet}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={[styles.iconBox, approved && styles.iconBoxOk]}>
            <BrandIcon
              name={approved ? 'check' : 'layers'}
              size={16}
              color={approved ? palette.ok : palette.blue}
              strokeWidth={2}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>
              {streaming
                ? '正在起草执行计划…'
                : approved
                  ? '执行计划（已批准）'
                  : '确认执行计划'}
            </Text>
            <Text style={styles.sub}>
              {streaming
                ? '方案生成中，完成后即可批准执行或提修改意见'
                : approved
                  ? '本计划已通过确认并开始执行'
                  : '审阅无误后点击下方「批准并开始执行」（正文支持长按自由选词）'}
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制计划"
          onPress={copyPlan}
          style={({ pressed }) => [styles.toolBtn, pressed && { opacity: 0.7 }]}
        >
          <BrandIcon
            name={copied ? 'check' : 'copy'}
            size={13}
            color={copied ? palette.ok : palette.blue}
          />
          <Text style={[styles.toolBtnText, copied && { color: palette.ok }]}>
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭计划窗口"
          onPress={onClose}
          style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.7 }]}
        >
          <BrandIcon name="close" size={16} color={palette.textDim} />
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator
      >
        <MarkdownView
          text={text.trim().length > 0 ? text : '正在分析需求并生成可执行步骤…'}
          streaming={streaming}
          fontScale={fontScale}
        />
      </ScrollView>

      {!streaming && !approved ? (
        <View style={styles.footer}>
          {onRevise ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="补充修改意见"
              onPress={onRevise}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
            >
              <BrandIcon name="pen" size={14} color={palette.text} />
              <Text style={styles.secondaryText}>提修改意见</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="暂不执行"
              onPress={onClose}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
            >
              <Text style={styles.secondaryText}>暂不执行</Text>
            </Pressable>
          )}
          {onApprove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="批准并开始执行"
              onPress={onApprove}
              style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.82 }]}
            >
              <BrandIcon name="check" size={15} color="#FFFFFF" strokeWidth={2.2} />
              <Text style={styles.primaryText}>批准并开始执行</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </BottomSheet>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    sheet: {
      height: '86%',
      backgroundColor: c.bg,
      paddingTop: space.md,
      paddingHorizontal: space.lg,
      paddingBottom: space.xl,
      gap: space.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    titleRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
    },
    iconBox: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconBoxOk: {
      backgroundColor: c.okSoft,
    },
    title: {
      color: c.text,
      fontSize: 15,
      fontWeight: '700',
    },
    sub: {
      color: c.textFaint,
      fontSize: 11.5,
      marginTop: 1,
    },
    toolBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    toolBtnText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
    },
    closeBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingBottom: space.lg,
    },
    footer: {
      flexDirection: 'row',
      gap: 10,
      paddingTop: space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
    },
    secondaryText: {
      color: c.text,
      fontSize: 13.5,
      fontWeight: '600',
    },
    primaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 12,
      borderRadius: radius.md,
      backgroundColor: c.blue,
    },
    primaryText: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '700',
    },
  });

