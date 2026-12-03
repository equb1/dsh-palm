import React from 'react';
import {
  Clipboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { getBottomInsetDp } from '../../lib/host';
import { extractPlanTitle, type PlanTurnLifecycle } from '../../lib/planMode';
import { BottomSheet } from '../components/BottomSheet';
import { BrandIcon } from '../components/BrandIcon';
import { MarkdownView } from '../MarkdownView';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

let cachedBottomInset: number | null = null;

/**
 * 移动端独立计划审阅与确认窗口：
 * 参考主流 Agent（Antigravity / DSH）的独立 Plan 窗口体验，
 * 顶部清晰审阅计划全文，底部单手拇指区一键批准执行或提修改意见。
 */
export function PlanReviewSheet({
  visible,
  text,
  variant = 'plan',
  approved = false,
  superseded = false,
  streaming = false,
  status,
  fontScale = 1,
  onClose,
  onApprove,
  onRevise,
  onReviseWithText,
}: {
  visible: boolean;
  text: string;
  variant?: 'plan' | 'walkthrough';
  approved?: boolean;
  superseded?: boolean;
  streaming?: boolean;
  status?: PlanTurnLifecycle;
  fontScale?: number;
  onClose: () => void;
  onApprove?: () => void;
  onRevise?: () => void;
  onReviseWithText?: (feedback: string) => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const rawStatus: PlanTurnLifecycle =
    status ?? (streaming ? 'streaming' : approved ? 'approved' : superseded ? 'superseded' : 'pending');
  // 退场动画期间（visible=false）父级往往已清空 activePlanTurnId，导致 text/status 瞬间归零闪白；
  // 冻结退场前最后一帧快照直到下一次打开，保证下滑退场全程内容完整连贯。
  const frozenRef = React.useRef<{
    text: string;
    status: PlanTurnLifecycle;
    variant: 'plan' | 'walkthrough';
  }>({
    text,
    status: rawStatus,
    variant,
  });
  if (visible) {
    frozenRef.current = { text, status: rawStatus, variant };
  }
  const activeText = visible ? text : frozenRef.current.text;
  const resolvedStatus = visible ? rawStatus : frozenRef.current.status;
  const activeVariant = visible ? variant : frozenRef.current.variant;
  const isWalkthrough = activeVariant === 'walkthrough';
  const isStreaming = !isWalkthrough && resolvedStatus === 'streaming';
  const isApproved = !isWalkthrough && resolvedStatus === 'approved';
  const isDismissed = !isWalkthrough && resolvedStatus === 'kept';
  const isSuperseded = !isWalkthrough && resolvedStatus === 'superseded';
  const planTitle = React.useMemo(() => extractPlanTitle(activeText), [activeText]);
  const [copied, setCopied] = React.useState(false);
  const [reviseInputOpen, setReviseInputOpen] = React.useState(false);
  const [reviseDraft, setReviseDraft] = React.useState('');
  const [bottomInset, setBottomInset] = React.useState<number>(() =>
    cachedBottomInset ?? (Platform.OS === 'android' ? 24 : 0),
  );
  // 流式输出时对传给 MarkdownView 的文本做 110ms 合批节流，避免原生 Modal 内部每 token 全量重建块树引发 Fabric 崩溃
  const [renderedText, setRenderedText] = React.useState(activeText);
  const throttleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlushRef = React.useRef<number>(0);
  const latestTextRef = React.useRef(activeText);
  latestTextRef.current = activeText;

  const scrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const stickToBottomRef = React.useRef(false);
  const scrollOffsetRef = React.useRef(0);
  const contentHeightRef = React.useRef(0);
  const viewportHeightRef = React.useRef(0);
  const pendingScrollTopRef = React.useRef(false);
  const [showScrollBottom, setShowScrollBottom] = React.useState(false);
  const prevVisibleRef = React.useRef(visible);

  React.useEffect(() => {
    if (cachedBottomInset !== null) return;
    let cancelled = false;
    void getBottomInsetDp().then((inset) => {
      if (cancelled || typeof inset !== 'number' || !Number.isFinite(inset)) return;
      const safeInset = Math.max(0, Math.round(inset));
      cachedBottomInset = safeInset;
      setBottomInset(safeInset);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    const justOpened = !prevVisibleRef.current && visible;
    prevVisibleRef.current = visible;
    if (justOpened) {
      setCopied(false);
      setReviseInputOpen(false);
      setReviseDraft('');
      stickToBottomRef.current = Boolean(streaming);
      scrollOffsetRef.current = 0;
      pendingScrollTopRef.current = !streaming;
      setShowScrollBottom(false);
      if (!streaming) {
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ y: 0, animated: false });
        });
      }
    }
    if (!visible) {
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      return;
    }
    if (!streaming || activeText.trim().length === 0) {
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      lastFlushRef.current = Date.now();
      setRenderedText(activeText);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastFlushRef.current;
    if (elapsed >= 110) {
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      lastFlushRef.current = now;
      setRenderedText(activeText);
      return;
    }
    if (!throttleTimerRef.current) {
      throttleTimerRef.current = setTimeout(() => {
        throttleTimerRef.current = null;
        lastFlushRef.current = Date.now();
        setRenderedText(latestTextRef.current);
      }, 110 - elapsed);
    }
  }, [activeText, streaming, visible]);

  React.useEffect(() => {
    return () => {
      if (throttleTimerRef.current) clearTimeout(throttleTimerRef.current);
    };
  }, []);

  const copyPlan = (): void => {
    Clipboard.setString(activeText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const evaluateScrollBottom = React.useCallback(
    (offsetY: number, contentH: number, viewportH: number) => {
      scrollOffsetRef.current = offsetY;
      contentHeightRef.current = contentH;
      viewportHeightRef.current = viewportH;
      const overflow = contentH - viewportH;
      if (viewportH <= 0 || overflow <= 64) {
        stickToBottomRef.current = Boolean(streaming);
        setShowScrollBottom(false);
        return;
      }
      const distanceFromBottom = Math.max(0, overflow - offsetY);
      const nearBottom = distanceFromBottom <= 48;
      if (nearBottom) {
        stickToBottomRef.current = Boolean(streaming);
        setShowScrollBottom(false);
      } else {
        stickToBottomRef.current = false;
        setShowScrollBottom(true);
      }
    },
    [streaming],
  );

  const handleScroll = React.useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      evaluateScrollBottom(contentOffset.y, contentSize.height, layoutMeasurement.height);
    },
    [evaluateScrollBottom],
  );

  const scrollToEnd = React.useCallback((animated: boolean) => {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollToEnd({ animated });
    });
  }, []);

  const prevStreamingRef = React.useRef(streaming);
  React.useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = streaming;
    if (wasStreaming && !streaming && visible && stickToBottomRef.current) {
      scrollToEnd(false);
    }
  }, [streaming, visible, scrollToEnd]);

  const handleContentSizeChange = React.useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      if (!visible) return;
      if (streaming && stickToBottomRef.current) {
        scrollToEnd(false);
        return;
      }
      if (pendingScrollTopRef.current) {
        pendingScrollTopRef.current = false;
        scrollOffsetRef.current = 0;
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ y: 0, animated: false });
        });
      }
      evaluateScrollBottom(scrollOffsetRef.current, height, viewportHeightRef.current);
    },
    [visible, streaming, scrollToEnd, evaluateScrollBottom],
  );

  const handleScrollLayout = React.useCallback(
    (e: LayoutChangeEvent) => {
      const vh = e.nativeEvent.layout.height;
      viewportHeightRef.current = vh;
      if (!visible) return;
      if (streaming && stickToBottomRef.current) {
        scrollToEnd(false);
        return;
      }
      if (pendingScrollTopRef.current) {
        pendingScrollTopRef.current = false;
        scrollOffsetRef.current = 0;
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ y: 0, animated: false });
        });
      }
      evaluateScrollBottom(scrollOffsetRef.current, contentHeightRef.current, vh);
    },
    [visible, streaming, scrollToEnd, evaluateScrollBottom],
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      sheetStyle={[
        styles.sheet,
        { paddingBottom: Math.max(space.sm, bottomInset > 0 ? bottomInset : space.md) },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View
            style={[
              styles.iconBox,
              (isWalkthrough || isApproved) && styles.iconBoxOk,
              (isSuperseded || isDismissed) && { backgroundColor: palette.glassStrong },
            ]}
          >
            <BrandIcon
              name={isWalkthrough || isApproved ? 'check' : isDismissed ? 'fileText' : 'layers'}
              size={16}
              color={
                isWalkthrough || isApproved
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
              {isWalkthrough
                ? '执行完成报告'
                : isStreaming
                  ? '正在生成计划…'
                  : planTitle}
            </Text>
            <Text style={styles.sub}>
              {isWalkthrough
                ? '本次计划执行已完成 · 正文支持长按选词与一键复制'
                : isStreaming
                  ? '方案生成中，完成后可批准执行或直接对话修改'
                  : isApproved
                    ? '本方案已通过确认并进入执行'
                    : isDismissed
                      ? '已退出计划模式 · 当前方案仅保留回看'
                      : isSuperseded
                        ? '此方案已有更新版本 · 仅保留回看'
                        : '可批准执行，或关闭窗口直接在聊天框发消息修改'}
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

      <View style={styles.scrollWrap}>
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator
          onScroll={handleScroll}
          onScrollEndDrag={handleScroll}
          onMomentumScrollEnd={handleScroll}
          scrollEventThrottle={16}
          onLayout={handleScrollLayout}
          onContentSizeChange={handleContentSizeChange}
        >
          <MarkdownView
            text={renderedText.trim().length > 0 ? renderedText : '正在分析需求并生成可执行步骤…'}
            streaming={streaming}
            fontScale={fontScale}
          />
          <View style={{ height: 28 }} />
        </ScrollView>
        {showScrollBottom ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="回到底部"
            onPress={() => {
              stickToBottomRef.current = true;
              setShowScrollBottom(false);
              scrollToEnd(true);
            }}
            style={({ pressed }) => [styles.scrollBottomPill, pressed && { opacity: 0.78 }]}
          >
            <BrandIcon name="chevronDown" size={14} color={palette.blue} strokeWidth={2.2} />
            <Text style={styles.scrollBottomText}>回到底部</Text>
          </Pressable>
        ) : null}
      </View>

      {!isWalkthrough && resolvedStatus === 'pending' && reviseInputOpen && onReviseWithText ? (
        <View style={styles.reviseBox}>
          <TextInput
            style={styles.reviseInput}
            value={reviseDraft}
            onChangeText={setReviseDraft}
            placeholder="输入修改意见，模型将在计划模式下原位修订…"
            placeholderTextColor={palette.textFaint}
            multiline
          />
          <View style={styles.reviseActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setReviseInputOpen(false)}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
            >
              <Text style={styles.secondaryText}>取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                const msg = reviseDraft.trim();
                if (!msg) return;
                setReviseInputOpen(false);
                setReviseDraft('');
                onReviseWithText(msg);
              }}
              style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.82 }]}
            >
              <Text style={styles.primaryText}>提交修订意见</Text>
            </Pressable>
          </View>
        </View>
      ) : !isWalkthrough && resolvedStatus === 'pending' ? (
        <View style={styles.footer}>
          {onReviseWithText || onRevise ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="补充修改意见"
              onPress={() => {
                if (onReviseWithText) {
                  setReviseInputOpen(true);
                } else {
                  onRevise?.();
                }
              }}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.72 }]}
            >
              <BrandIcon name="pen" size={14} color={palette.text} />
              <Text style={styles.secondaryText}>提修改意见</Text>
            </Pressable>
          ) : null}
          {onApprove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="批准并开始执行"
              onPress={onApprove}
              style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.82 }]}
            >
              <BrandIcon name="check" size={15} color="#FFFFFF" strokeWidth={2.2} />
              <Text style={styles.primaryText}>批准并执行</Text>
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
    scrollWrap: {
      flex: 1,
      position: 'relative',
    },
    scroll: {
      flex: 1,
    },
    scrollContent: {
      paddingBottom: space.xl,
    },
    scrollBottomPill: {
      position: 'absolute',
      right: 6,
      bottom: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
    },
    scrollBottomText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
    },
    footer: {
      flexDirection: 'row',
      gap: 10,
      paddingTop: space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    footerStack: {
      gap: 8,
      paddingTop: space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    footerRow: {
      flexDirection: 'row',
      gap: 10,
    },
    flexBtn: {
      flex: 1,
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
    primaryBtnFull: {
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
    reviseBox: {
      gap: 8,
      paddingTop: space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    reviseInput: {
      minHeight: 68,
      maxHeight: 140,
      padding: space.sm,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      color: c.text,
      fontSize: 13.5,
      textAlignVertical: 'top',
    },
    reviseActions: {
      flexDirection: 'row',
      gap: 10,
    },
  });

