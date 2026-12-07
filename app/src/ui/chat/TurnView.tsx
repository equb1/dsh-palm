import React from 'react';
import {
  Animated,
  Clipboard,
  Easing,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import type { Approval, Block, Turn } from '../../protocol';
import {
  isPlanReviewApprovalApproved,
  isPlanReviewApprovalKept,
  PLAN_KEPT_RESOLUTION_MARKER,
  summarizeExecutionWalkthrough,
  type PlanTurnLifecycle,
} from '../../lib/planMode';
import {
  approvalBlockView,
  qaViewFromToolBlock,
  readonlyQaToolBlockIds,
} from '../../protocol/qa';
import { MarkdownView } from '../MarkdownView';
import { font, radius, useTheme, useThemedStyles, type Theme } from '../theme';
import { BrandIcon, type BrandIconName } from '../components/BrandIcon';
import { useStoreSelector } from '../useStore';
import { ApprovalCardSlot } from './ApprovalCard';
import { CapabilityCard } from './CapabilityCard';
import { PlanCard, WalkthroughCard } from './PlanCard';
import { ToolDetailView } from './ToolDetailView';
import { buildToolDetailModel, hasToolExpandableContent } from './toolDetailFormat';
import { ReadonlyQaCard } from './ReadonlyQaCard';
import { ShareTurnSheet } from './ShareTurnSheet';
import { shouldCollapseUserText, USER_BUBBLE_COLLAPSE_LINES } from './userBubbleCollapse';
import {
  computeCacheHitRate,
  estimateTokens,
  estimateToolBlockTokens,
  formatCompactNumber,
  formatCompactTokens,
  formatDurationCompact,
  formatHitRate,
  formatSpeed,
  turnTokensPerSec,
} from '../../lib/usageMetrics';

import { computeRevealDurationMs } from './collapsibleMotion';
import {
  computeDisclosureTransition,
  DISCLOSURE_KEEP_ALIVE_MS,
  shouldCommitDisclosureCallback,
} from './disclosureMotionLogic';
import {
  CHAT_EASING,
  LivePulseDot,
  ShimmerLabel,
  StreamStepEntrance,
  ThinkingCadenceLabel,
} from './chatMotion';
import { CHAT_MOTION_DURATION, computeStepRelayTiming } from './chatMotionLogic';
import {
  groupProcessBlocks,
  segmentCompletedTurnBlocks,
  summarizeProcessBlocks,
  type CompletedTurnSegment,
  type ProcessEntry,
  type ToolBlock,
} from './turnSegments';
import {
  extractCalmThinkingSnippet,
  extractThinkingFirstLine,
  THINKING_CALM_INTERVAL_MS,
  THINKING_TICKER_ROWS,
  type CalmThinkingSnippet,
} from './thinkingTickerLogic';

function toolIconName(name: string): BrandIconName {
  const key = name.toLowerCase();
  if (/(bash|shell|exec|command|terminal|python|node)/.test(key)) return 'terminal';
  if (/(read|write|edit|patch|file|doc|office)/.test(key)) return 'fileText';
  if (/(search|grep|glob|find|web|fetch)/.test(key)) return 'search';
  if (/(image|vision|photo)/.test(key)) return 'image';
  return 'wrench';
}

function ThinkingGlyph({ live }: { live: boolean }): React.ReactElement {
  const { palette } = useTheme();
  const pulse = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    if (!live) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.58,
          duration: CHAT_MOTION_DURATION.pulseHalf,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: CHAT_MOTION_DURATION.pulseHalf,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [live, pulse]);

  return (
    <Animated.View style={{ opacity: pulse }}>
      <BrandIcon
        name="sparkles"
        size={13}
        color={live ? palette.blue : palette.textFaint}
        strokeWidth={1.6}
      />
    </Animated.View>
  );
}

const THINKING_LINE_HEIGHT = 19;
const THINKING_FLUID_HEIGHT = THINKING_TICKER_ROWS * THINKING_LINE_HEIGHT;
const THINKING_PUBLISH_INTERVAL_MS = 33;

/**
 * 借鉴 dsh-Go `_FluidTicker` 的 3 行恒高连续滚动思考窗（RN 异步 onLayout 无抽搐版）：
 * - 固定 3 行视口高度（57px），流式思考期间列表总高恒定不抖动；
 * - 内置 `StreamPacer` 把分块 SSE 文本平滑化为匀速字符流，~30fps 更新文本；
 * - 内层 `top: 0` 锚定 + 严格单调递减负 `translateY`：
 *   新折行时先静默落在 57px 视口底部裁切外，当前屏幕文字 0 像素抖动；`onLayout` 到达后
 *   按自适应指数时间常数（0.09s~0.45s）60fps 单向上推，物理杜绝 `bottom: 0` 导致的
 *   「先瞬跳再拽回」抽搐；
 * - 不叠加实色背景渐变遮罩，兼容透明玻璃与 AGSL 动态壁纸（如碧海晴空）。
 */
/**
 * 静谧语义思考预览卡片：
 * 取代高速狂滚的 3 行原始字流，每 >= 900ms 提炼当前最新的完整思考短句/小标题，
 * 以柔和的 260ms 轻浮淡入（6px → 0）切换，随时点击可展开查看完整思考全文。
 */
const ThinkingFluidWindow = React.memo(function ThinkingFluidWindow({
  text,
  onPress,
}: {
  text: string;
  onPress: () => void;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const [displayed, setDisplayed] = React.useState<CalmThinkingSnippet>(() =>
    extractCalmThinkingSnippet(text),
  );
  const displayedKeyRef = React.useRef(`${displayed.heading ?? ''}|${displayed.body}`);
  const lastSwapAtRef = React.useRef<number>(Date.now());
  const pendingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const swapAnim = React.useRef(new Animated.Value(1)).current;

  const commitSnippet = React.useCallback(
    (next: CalmThinkingSnippet): void => {
      const key = `${next.heading ?? ''}|${next.body}`;
      if (!next.body && !next.heading) return;
      if (key === displayedKeyRef.current) return;
      displayedKeyRef.current = key;
      lastSwapAtRef.current = Date.now();
      setDisplayed(next);
      swapAnim.setValue(0);
      Animated.timing(swapAnim, {
        toValue: 1,
        duration: 260,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      }).start();
    },
    [swapAnim],
  );

  React.useEffect(() => {
    const next = extractCalmThinkingSnippet(text);
    const key = `${next.heading ?? ''}|${next.body}`;
    if (!next.body && !next.heading) return;
    if (key === displayedKeyRef.current) return;

    const elapsed = Date.now() - lastSwapAtRef.current;
    if (!displayedKeyRef.current || displayedKeyRef.current === '|' || elapsed >= THINKING_CALM_INTERVAL_MS) {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
      commitSnippet(next);
      return;
    }

    if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = setTimeout(() => {
      pendingTimerRef.current = null;
      commitSnippet(next);
    }, Math.max(80, THINKING_CALM_INTERVAL_MS - elapsed));
  }, [commitSnippet, text]);

  React.useEffect(
    () => () => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    },
    [],
  );

  const translateY = swapAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [6, 0],
  });

  if (!displayed.body && !displayed.heading) return <></>;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="展开完整思考内容"
      style={({ pressed }) => [styles.calmThinkingCard, pressed && { opacity: 0.78 }]}
    >
      <View style={styles.calmThinkingAccent} />
      <Animated.View
        style={[
          styles.calmThinkingContent,
          { opacity: swapAnim, transform: [{ translateY }] },
        ]}
      >
        {displayed.heading ? (
          <Text style={styles.calmThinkingHeading} numberOfLines={1}>
            {displayed.heading}
          </Text>
        ) : null}
        <Text style={styles.calmThinkingBody} numberOfLines={2}>
          {displayed.body || displayed.heading}
        </Text>
      </Animated.View>
    </Pressable>
  );
});

interface SmoothDisclosureState {
  mounted: boolean;
  isOpenSettled: boolean;
  interactive: boolean;
  chevronRotate: Animated.AnimatedInterpolation<string | number>;
  outerClipStyle: Animated.WithAnimatedValue<ViewStyle>;
  innerAnimStyle: Animated.WithAnimatedValue<ViewStyle>;
  onInnerLayout: (e: LayoutChangeEvent) => void;
}

/**
 * O(1) 零节点重连、单调代次保护、任意时刻可平滑反向打断的折叠引擎：
 * - 固定动画样式对象（outerClipStyle / innerAnimStyle 创建后永不换引用），杜绝连点十几次后
 *   Android Fabric NativeAnimatedNodesManager 反复断开/重连导致的渐进卡顿；
 * - 移除逐帧 heightAnim.addListener，反向打断瞬间按耗时解析当前高度，零逐帧 JS 回调开销；
 * - 动画期与关闭保活期内，纯 View 子容器绝对定位锚定真实高度，子节点执行 0 次 Yoga 重排；
 * - 6 秒热保活（Warm Keep-Alive）：反复连点零视图销毁/重建，持续关闭满 6 秒静默回收内存。
 */
function useSmoothDisclosure(
  open: boolean,
  options?: {
    maxAnimatedHeight?: number;
    collapseDurationMs?: number;
    expandDurationMs?: number;
    skipNextEnter?: boolean;
    /** 收起完成后立即卸载节点（避免作为父容器 flex 子项残留幽灵 gap） */
    unmountOnCollapse?: boolean;
  },
): SmoothDisclosureState {
  const maxAnimatedHeight = options?.maxAnimatedHeight ?? 360;
  const expandDurationMs = options?.expandDurationMs ?? 200;
  const collapseDurationMs = options?.collapseDurationMs ?? 190;
  const skipNextEnter = options?.skipNextEnter === true;
  const unmountOnCollapse = options?.unmountOnCollapse === true;

  const [mounted, setMounted] = React.useState(open);
  const [settledOpen, setSettledOpen] = React.useState(open);

  const settledOpenRef = React.useRef(settledOpen);
  settledOpenRef.current = settledOpen;
  const prevOpenRef = React.useRef(open);
  const epochRef = React.useRef(0);
  const measuredHeightRef = React.useRef(0);
  const waitingMeasureRef = React.useRef(false);
  const keepAliveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapseRafRef = React.useRef<number | null>(null);

  // 解析法追踪当前实时高度，彻底省去每帧触发 JS 的 heightAnim.addListener
  const animTrackRef = React.useRef<{
    fromH: number;
    toH: number;
    startMs: number;
    durationMs: number;
    running: boolean;
  }>({
    fromH: 0,
    toH: 0,
    startMs: 0,
    durationMs: 0,
    running: false,
  });

  const chevronAnim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const heightAnim = React.useRef(new Animated.Value(0)).current;
  const opacityAnim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const activeHeightJobRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const activeOpacityJobRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const activeChevronJobRef = React.useRef<Animated.CompositeAnimation | null>(null);

  const sampleCurrentHeight = React.useCallback((): number => {
    const t = animTrackRef.current;
    if (!t.running || t.durationMs <= 0) return t.toH;
    const ratio = Math.max(0, Math.min(1, (Date.now() - t.startMs) / t.durationMs));
    // 三次缓出近似，用于反向打断瞬间估算当前高度
    const eased = 1 - Math.pow(1 - ratio, 3);
    return t.fromH + (t.toH - t.fromH) * eased;
  }, []);

  const clearKeepAliveTimer = React.useCallback((): void => {
    if (keepAliveTimerRef.current !== null) {
      clearTimeout(keepAliveTimerRef.current);
      keepAliveTimerRef.current = null;
    }
    if (collapseRafRef.current !== null) {
      cancelAnimationFrame(collapseRafRef.current);
      collapseRafRef.current = null;
    }
  }, []);

  const stopActiveJobs = React.useCallback((): void => {
    const cur = sampleCurrentHeight();
    animTrackRef.current.fromH = cur;
    animTrackRef.current.toH = cur;
    animTrackRef.current.running = false;

    activeHeightJobRef.current?.stop();
    activeHeightJobRef.current = null;
    activeOpacityJobRef.current?.stop();
    activeOpacityJobRef.current = null;
    activeChevronJobRef.current?.stop();
    activeChevronJobRef.current = null;
  }, [sampleCurrentHeight]);

  const runTransition = React.useCallback(
    (targetOpen: boolean, myEpoch: number, rawHeight: number): void => {
      stopActiveJobs();
      waitingMeasureRef.current = false;

      const clampedH = Math.max(1, Math.min(Math.round(rawHeight), maxAnimatedHeight));
      const wasSettledOpen = settledOpenRef.current;
      let currentH = animTrackRef.current.toH;
      if (!targetOpen && wasSettledOpen) {
        currentH = clampedH;
        animTrackRef.current = { fromH: clampedH, toH: clampedH, startMs: 0, durationMs: 0, running: false };
        heightAnim.setValue(clampedH);
      }

      const currentProgress = wasSettledOpen
        ? 1
        : clampedH > 0
          ? currentH / clampedH
          : 0;

      const plan = computeDisclosureTransition({
        open: targetOpen,
        currentProgress,
        measuredHeight: rawHeight,
        maxAnimatedHeight,
        expandDurationMs,
        collapseDurationMs,
      });

      if (wasSettledOpen) {
        setSettledOpen(false);
        settledOpenRef.current = false;
      }

      const finishClosed = (): void => {
        clearKeepAliveTimer();
        if (unmountOnCollapse) {
          if (epochRef.current === myEpoch && !prevOpenRef.current) {
            setMounted(false);
          }
          return;
        }
        keepAliveTimerRef.current = setTimeout(() => {
          keepAliveTimerRef.current = null;
          if (epochRef.current === myEpoch && !prevOpenRef.current) {
            setMounted(false);
          }
        }, DISCLOSURE_KEEP_ALIVE_MS);
      };

      if (plan.alreadyAtTarget) {
        heightAnim.setValue(plan.targetHeight);
        opacityAnim.setValue(plan.targetProgress);
        animTrackRef.current = {
          fromH: plan.targetHeight,
          toH: plan.targetHeight,
          startMs: 0,
          durationMs: 0,
          running: false,
        };
        if (targetOpen) {
          setSettledOpen(true);
          settledOpenRef.current = true;
        } else {
          finishClosed();
        }
        return;
      }

      const launchTween = (): void => {
        if (epochRef.current !== myEpoch) return;
        animTrackRef.current = {
          fromH: currentH,
          toH: plan.targetHeight,
          startMs: Date.now(),
          durationMs: plan.durationMs,
          running: true,
        };

        const hJob = Animated.timing(heightAnim, {
          toValue: plan.targetHeight,
          duration: plan.durationMs,
          easing: targetOpen
            ? Easing.bezier(0.22, 1, 0.36, 1)
            : Easing.bezier(0.32, 0, 0.2, 1),
          useNativeDriver: false,
        });
        const oJob = Animated.timing(opacityAnim, {
          toValue: plan.targetProgress,
          duration: plan.opacityDurationMs,
          easing: targetOpen ? CHAT_EASING.enter : CHAT_EASING.exit,
          useNativeDriver: true,
        });
        activeHeightJobRef.current = hJob;
        activeOpacityJobRef.current = oJob;
        oJob.start(() => {
          if (activeOpacityJobRef.current === oJob) activeOpacityJobRef.current = null;
        });
        hJob.start(({ finished }) => {
          if (activeHeightJobRef.current === hJob) activeHeightJobRef.current = null;
          if (!shouldCommitDisclosureCallback({ callbackEpoch: myEpoch, currentEpoch: epochRef.current, finished })) {
            return;
          }
          animTrackRef.current = {
            fromH: plan.targetHeight,
            toH: plan.targetHeight,
            startMs: 0,
            durationMs: 0,
            running: false,
          };
          if (targetOpen) {
            setSettledOpen(true);
            settledOpenRef.current = true;
          } else {
            finishClosed();
          }
        });
        // 硬兜底：防止极端低帧率/Fabric 丢回调导致收起卡在中间态
        if (!targetOpen) {
          keepAliveTimerRef.current = setTimeout(() => {
            keepAliveTimerRef.current = null;
            if (epochRef.current === myEpoch && !prevOpenRef.current) {
              heightAnim.setValue(0);
              opacityAnim.setValue(0);
              animTrackRef.current = { fromH: 0, toH: 0, startMs: 0, durationMs: 0, running: false };
              finishClosed();
            }
          }, plan.durationMs + 160);
        }
      };

      // Android Fabric 竞态保护：从 settledOpen(style=undefined) 切回 outerClipStyle 后，
      // 等一帧 React commit 把 heightAnim 重新挂回原生节点再启动收缩动画，确保 100% 稳定收拢归零。
      if (!targetOpen && wasSettledOpen) {
        collapseRafRef.current = requestAnimationFrame(() => {
          collapseRafRef.current = null;
          launchTween();
        });
      } else {
        launchTween();
      }
    },
    [
      clearKeepAliveTimer,
      collapseDurationMs,
      expandDurationMs,
      heightAnim,
      maxAnimatedHeight,
      opacityAnim,
      stopActiveJobs,
      unmountOnCollapse,
    ],
  );

  React.useEffect(() => {
    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;
    const myEpoch = ++epochRef.current;
    clearKeepAliveTimer();
    stopActiveJobs();

    const cJob = Animated.timing(chevronAnim, {
      toValue: open ? 1 : 0,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    activeChevronJobRef.current = cJob;
    cJob.start(() => {
      if (activeChevronJobRef.current === cJob) activeChevronJobRef.current = null;
    });

    if (open) {
      setMounted(true);
      if (skipNextEnter) {
        opacityAnim.setValue(1);
        setSettledOpen(true);
        settledOpenRef.current = true;
        waitingMeasureRef.current = false;
        return;
      }
      if (measuredHeightRef.current > 0) {
        runTransition(true, myEpoch, measuredHeightRef.current);
      } else {
        animTrackRef.current = { fromH: 0, toH: 0, startMs: 0, durationMs: 0, running: false };
        heightAnim.setValue(0);
        opacityAnim.setValue(0);
        if (settledOpenRef.current) {
          setSettledOpen(false);
          settledOpenRef.current = false;
        }
        waitingMeasureRef.current = true;
      }
      return;
    }

    waitingMeasureRef.current = false;
    const fallbackH =
      measuredHeightRef.current > 0
        ? measuredHeightRef.current
        : Math.max(32, animTrackRef.current.toH);
    runTransition(false, myEpoch, fallbackH);
  }, [
    chevronAnim,
    clearKeepAliveTimer,
    heightAnim,
    opacityAnim,
    open,
    runTransition,
    skipNextEnter,
    stopActiveJobs,
  ]);

  React.useEffect(
    () => () => {
      epochRef.current += 1;
      clearKeepAliveTimer();
      stopActiveJobs();
    },
    [clearKeepAliveTimer, stopActiveJobs],
  );

  const onInnerLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const h = Math.round(e.nativeEvent.layout.height);
      if (h <= 0) return;
      measuredHeightRef.current = h;
      if (waitingMeasureRef.current && prevOpenRef.current) {
        waitingMeasureRef.current = false;
        runTransition(true, epochRef.current, h);
      }
    },
    [runTransition],
  );

  const chevronRotate = React.useMemo(
    () =>
      chevronAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ['-90deg', '90deg'],
      }),
    [chevronAnim],
  );
  const translateY = React.useMemo(
    () =>
      opacityAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [-5, 0],
      }),
    [opacityAnim],
  );

  // 永久稳定的 Animated 样式对象：永不因状态切换产生新引用，杜绝 NativeAnimatedNodesManager 反复断连
  const outerClipStyle = React.useMemo<Animated.WithAnimatedValue<ViewStyle>>(
    () => ({ height: heightAnim, overflow: 'hidden' }),
    [heightAnim],
  );
  const innerAnimStyle = React.useMemo<Animated.WithAnimatedValue<ViewStyle>>(
    () => ({ opacity: opacityAnim, transform: [{ translateY }] }),
    [opacityAnim, translateY],
  );

  return {
    mounted,
    isOpenSettled: settledOpen,
    interactive: open,
    chevronRotate,
    outerClipStyle,
    innerAnimStyle,
    onInnerLayout,
  };
}

const DISCLOSURE_PINNED_STYLE: ViewStyle = {
  position: 'absolute',
  left: 0,
  right: 0,
  top: 0,
};
const COMPLETED_PROCESS_STYLE: ViewStyle = { gap: 8, paddingTop: 8 };
const PROCESS_SEGMENT_STYLE: ViewStyle = { gap: 8, paddingTop: 4 };

function SmoothDisclosurePanel({
  disclosure,
  style,
  children,
}: {
  disclosure: SmoothDisclosureState;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.ReactElement | null {
  if (!disclosure.mounted) return null;
  // 内层 Animated.View 的 style 引用永久固定，position:absolute 切换只发生在普通 View 上
  return (
    <Animated.View
      style={disclosure.isOpenSettled ? undefined : disclosure.outerClipStyle}
      pointerEvents={disclosure.interactive ? 'auto' : 'none'}
    >
      <Animated.View style={disclosure.innerAnimStyle}>
        <View
          onLayout={disclosure.onInnerLayout}
          style={disclosure.isOpenSettled ? style : [style, DISCLOSURE_PINNED_STYLE]}
        >
          {children}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const PLAIN_THINKING_MD_RE = /(?:^|\n)\s*(?:#{1,6}\s|```|[-*+]\s|\d+\.\s|\|.+\||>\s)/;

const ThinkingRow = React.memo(function ThinkingRow({
  text,
  onToggle,
  live,
  durationMs,
  tokens,
  estimatedTokens,
  fontScale = 1,
}: {
  text: string;
  onToggle?: () => void;
  live?: boolean;
  durationMs?: number;
  tokens?: number;
  estimatedTokens?: boolean;
  fontScale?: number;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const scrollRef = React.useRef<React.ElementRef<typeof ScrollView>>(null);
  const isLive = live === true;
  // 长思考实时耗时锚点（对齐 Claude / Codex 思考计时器，>=2s 温和浮现）
  const liveStartRef = React.useRef<number>(isLive ? Date.now() : 0);
  const [liveSec, setLiveSec] = React.useState(0);
  React.useEffect(() => {
    if (!isLive) {
      liveStartRef.current = 0;
      setLiveSec(0);
      return;
    }
    if (liveStartRef.current === 0) liveStartRef.current = Date.now();
    const timer = setInterval(() => {
      const sec = Math.floor((Date.now() - liveStartRef.current) / 1000);
      setLiveSec(sec);
    }, 1000);
    return () => clearInterval(timer);
  }, [isLive]);

  const metricBadge = React.useMemo(() => {
    if (isLive) return '';
    const dur = formatDurationCompact(durationMs);
    const resolvedTokens = tokens && tokens > 0 ? tokens : text.trim() ? estimateTokens(text) : 0;
    const isEst = tokens && tokens > 0 ? estimatedTokens !== false : true;
    const tokStr = formatCompactTokens(resolvedTokens, isEst);
    return [dur, tokStr].filter(Boolean).join(' · ');
  }, [durationMs, estimatedTokens, isLive, text, tokens]);

  // dsh-Go 从容留白收口：思考刚结束时先静置 260ms，让 3 行流体窗把尾字顺滑滚完再柔和收拢，
  // 避免 0ms 截断并与下方刚弹出的工具行正面撞车。
  const [tickerLive, setTickerLive] = React.useState(isLive);
  React.useEffect(() => {
    if (isLive) {
      setTickerLive(true);
      return;
    }
    if (open) {
      setTickerLive(false);
      return;
    }
    const timer = setTimeout(() => {
      setTickerLive(false);
    }, CHAT_MOTION_DURATION.thinkingDwell);
    return () => clearTimeout(timer);
  }, [isLive, open]);

  // 思考完成且收起时展示首行静谧摘要（实时思考与留白收口期由下方 3 行流体窗承接，不重复显示）
  const showCompletedPreview = !tickerLive && !open;
  const completedPreview = React.useMemo(
    () => (showCompletedPreview ? extractThinkingFirstLine(text) : ''),
    [showCompletedPreview, text],
  );
  const previewOpacity = React.useRef(new Animated.Value(showCompletedPreview ? 1 : 0)).current;
  const prevShowPreviewRef = React.useRef(showCompletedPreview);
  React.useEffect(() => {
    if (prevShowPreviewRef.current === showCompletedPreview) return;
    prevShowPreviewRef.current = showCompletedPreview;
    Animated.timing(previewOpacity, {
      toValue: showCompletedPreview ? 1 : 0,
      duration: CHAT_MOTION_DURATION.card,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    }).start();
  }, [previewOpacity, showCompletedPreview]);

  // 流式展开态下对超长思考文本做 140ms 节流，避免每 50ms 重排整段文字导致掉帧与闪烁
  const [throttledLiveText, setThrottledLiveText] = React.useState(text);
  const lastLiveSyncRef = React.useRef(0);
  React.useEffect(() => {
    if (!open || !isLive) {
      setThrottledLiveText(text);
      lastLiveSyncRef.current = Date.now();
      return;
    }
    const elapsed = Date.now() - lastLiveSyncRef.current;
    if (elapsed >= 140) {
      lastLiveSyncRef.current = Date.now();
      setThrottledLiveText(text);
      return;
    }
    const timer = setTimeout(() => {
      lastLiveSyncRef.current = Date.now();
      setThrottledLiveText(text);
    }, 140 - elapsed);
    return () => clearTimeout(timer);
  }, [isLive, open, text]);

  const tickerDisclosure = useSmoothDisclosure(tickerLive && !open, {
    maxAnimatedHeight: 110,
    expandDurationMs: 200,
    collapseDurationMs: 210,
    unmountOnCollapse: true,
  });
  const fullDisclosure = useSmoothDisclosure(open, {
    maxAnimatedHeight: 340,
    expandDurationMs: 220,
    collapseDurationMs: 210,
    unmountOnCollapse: true,
  });
  const canSyncLive = open && fullDisclosure.isOpenSettled;
  const displaySource = canSyncLive && isLive ? throttledLiveText : text;
  const liveTruncated = isLive && displaySource.length > 2400;
  const visibleThinking = liveTruncated ? `……\n${displaySource.slice(-2400)}` : displaySource;
  const needsMarkdown = React.useMemo(() => {
    if (!open && !fullDisclosure.mounted) return false;
    return (
      visibleThinking.includes('**') ||
      visibleThinking.includes('`') ||
      PLAIN_THINKING_MD_RE.test(visibleThinking)
    );
  }, [fullDisclosure.mounted, open, visibleThinking]);

  // 思考流式展开态 180ms 节流平滑跟滚，避免生硬瞬跳
  const lastAutoScrollRef = React.useRef(0);
  const handleThinkingContentSizeChange = React.useCallback((): void => {
    if (!isLive) return;
    const now = Date.now();
    if (now - lastAutoScrollRef.current < 180) return;
    lastAutoScrollRef.current = now;
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [isLive]);

  const copyOpacity = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const prevCopyOpenRef = React.useRef(open);
  React.useEffect(() => {
    if (prevCopyOpenRef.current === open) return;
    prevCopyOpenRef.current = open;
    Animated.timing(copyOpacity, {
      toValue: open ? 1 : 0,
      duration: CHAT_MOTION_DURATION.micro,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    }).start();
  }, [copyOpacity, open]);

  const handleTogglePress = React.useCallback((): void => {
    onToggle?.();
    setOpen((v) => !v);
  }, [onToggle]);

  const copyThinking = (): void => {
    Clipboard.setString(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View style={styles.thinkingBox}>
      <View style={styles.thinkingHeaderRow}>
        <Pressable
          onPress={handleTogglePress}
          accessibilityRole="button"
          accessibilityLabel={open ? '收起思考' : '展开思考'}
          style={styles.thinkingHeaderPress}
        >
          <ThinkingGlyph live={isLive} />
          {isLive ? (
            <ThinkingCadenceLabel active style={[styles.thinkingLabel, styles.thinkingActive]}>
              {liveSec >= 2 ? `思考中 · ${liveSec}s` : '思考中'}
            </ThinkingCadenceLabel>
          ) : (
            <Text style={styles.thinkingLabel}>思考</Text>
          )}
          {isLive ? <LivePulseDot size={5} style={{ marginLeft: -2 }} /> : null}
          <Animated.View
            pointerEvents="none"
            style={[styles.thinkingSummarySlot, { opacity: previewOpacity }]}
          >
            {completedPreview ? (
              <Text style={styles.rowText} numberOfLines={1}>
                {completedPreview}
              </Text>
            ) : null}
          </Animated.View>
          {metricBadge ? <Text style={styles.stepMetricText}>{metricBadge}</Text> : null}
          <Animated.View
            style={{
              transform: [{ rotate: fullDisclosure.chevronRotate }],
              marginLeft: 2,
            }}
          >
            <BrandIcon name="back" size={14} color={palette.textFaint} strokeWidth={1.8} />
          </Animated.View>
        </Pressable>
        {open ? (
          <Animated.View style={{ opacity: copyOpacity }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制思考内容"
              onPress={copyThinking}
              hitSlop={6}
              style={({ pressed }) => [styles.thinkingCopyBtn, pressed && { opacity: 0.65 }]}
            >
              <BrandIcon
                name={copied ? 'check' : 'copy'}
                size={12}
                color={copied ? palette.ok : palette.textFaint}
              />
            </Pressable>
          </Animated.View>
        ) : null}
      </View>

      <SmoothDisclosurePanel disclosure={tickerDisclosure} style={styles.thinkingBodyInner}>
        <ThinkingFluidWindow text={text} onPress={handleTogglePress} />
      </SmoothDisclosurePanel>

      <SmoothDisclosurePanel disclosure={fullDisclosure} style={styles.thinkingBodyInner}>
          <ScrollView
            ref={scrollRef}
            style={styles.thinkingScroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            onContentSizeChange={isLive ? handleThinkingContentSizeChange : undefined}
          >
            {needsMarkdown ? (
              <MarkdownView
                text={visibleThinking}
                variant="secondary"
                fontScale={fontScale}
                streaming={false}
                selectable={!isLive && fullDisclosure.isOpenSettled}
              />
            ) : (
              <Text
                selectable={!isLive && fullDisclosure.isOpenSettled}
                style={[
                  styles.thinkingBody,
                  fontScale !== 1 && {
                    fontSize: 12.5 * fontScale,
                    lineHeight: 19 * fontScale,
                  },
                ]}
              >
                {visibleThinking}
              </Text>
            )}
            {isLive ? (
              <ShimmerLabel active style={styles.thinkingMore}>
                {liveTruncated
                  ? '思考实时预览最近片段，完成后可展开全文 / 复制'
                  : '思考仍在输出…'}
              </ShimmerLabel>
            ) : null}
          </ScrollView>
      </SmoothDisclosurePanel>
    </View>
  );
});

const ToolRow = React.memo(function ToolRow({
  block,
  fontScale = 1,
  onToggleExpand,
}: {
  block: Extract<Block, { kind: 'tool' }>;
  fontScale?: number;
  onToggleExpand?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = React.useState(false);
  const canExpand = React.useMemo(() => hasToolExpandableContent(block), [block]);
  const disclosure = useSmoothDisclosure(open && canExpand, {
    maxAnimatedHeight: 340,
    expandDurationMs: 210,
    collapseDurationMs: 200,
    unmountOnCollapse: true,
  });
  // 懒解析：未展开详情时绝不运行 JSON 美化 / ANSI 解析 / 行级 LCS diff，消除长工具列表展开卡顿
  const detailModel = React.useMemo(
    () => (canExpand && (open || disclosure.mounted) ? buildToolDetailModel(block) : null),
    [block, canExpand, disclosure.mounted, open],
  );
  const color =
    block.state === 'running' ? palette.blue : block.state === 'error' ? palette.danger : palette.textFaint;
  const metricBadge = React.useMemo(() => {
    if (block.state === 'running') return '';
    const dur = formatDurationCompact(block.durationMs);
    const resolvedTokens =
      block.tokens && block.tokens > 0 ? block.tokens : estimateToolBlockTokens(block);
    const tokStr = formatCompactTokens(resolvedTokens, block.estimatedTokens !== false);
    return [dur, tokStr].filter(Boolean).join(' · ');
  }, [block]);
  const prevStateRef = React.useRef(block.state);
  const settleAnim = React.useRef(new Animated.Value(1)).current;
  const metricOpacity = React.useRef(new Animated.Value(block.state === 'running' ? 0 : 1)).current;
  const runningGlowAnim = React.useRef(new Animated.Value(block.state === 'running' ? 1 : 0)).current;
  React.useEffect(() => {
    const wasRunning = prevStateRef.current === 'running';
    prevStateRef.current = block.state;
    if (block.state === 'running') {
      metricOpacity.setValue(0);
      Animated.timing(runningGlowAnim, {
        toValue: 1,
        duration: 220,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      }).start();
      return;
    }
    if (wasRunning) {
      settleAnim.setValue(0);
      metricOpacity.setValue(0);
      Animated.parallel([
        Animated.timing(runningGlowAnim, {
          toValue: 0,
          duration: 300,
          easing: CHAT_EASING.exit,
          useNativeDriver: true,
        }),
        Animated.timing(settleAnim, {
          toValue: 1,
          duration: CHAT_MOTION_DURATION.toolSettle,
          easing: CHAT_EASING.enter,
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.delay(60),
          Animated.timing(metricOpacity, {
            toValue: 1,
            duration: CHAT_MOTION_DURATION.card,
            easing: CHAT_EASING.enter,
            useNativeDriver: true,
          }),
        ]),
      ]).start();
    } else {
      runningGlowAnim.setValue(0);
      settleAnim.setValue(1);
      metricOpacity.setValue(1);
    }
  }, [block.state, metricOpacity, runningGlowAnim, settleAnim]);
  const settleScale = settleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.72, 1],
  });

  return (
    <View style={styles.toolRowShell}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.toolRowActiveBg,
          { opacity: runningGlowAnim },
        ]}
      />
      <Pressable
        onPress={
          canExpand
            ? () => {
                onToggleExpand?.();
                setOpen((v) => !v);
              }
            : undefined
        }
        accessibilityRole={canExpand ? 'button' : undefined}
        accessibilityLabel={canExpand ? `${block.name} 详情` : undefined}
        style={styles.row}
      >
        <BrandIcon name={toolIconName(block.name)} size={15} color={color} strokeWidth={1.7} />
        {block.state === 'running' ? (
          <ThinkingCadenceLabel active style={[styles.toolName, { color: palette.blue }]}>
            {block.name}
          </ThinkingCadenceLabel>
        ) : (
          <Text style={styles.toolName}>{block.name}</Text>
        )}
        <Text style={styles.rowText} numberOfLines={1}>
          {block.summary}
        </Text>
        {metricBadge ? (
          <Animated.Text style={[styles.stepMetricText, { opacity: metricOpacity }]}>
            {metricBadge}
          </Animated.Text>
        ) : null}
        {canExpand ? (
          <Animated.View style={{ transform: [{ rotate: disclosure.chevronRotate }] }}>
            <BrandIcon name="back" size={14} color={palette.textFaint} />
          </Animated.View>
        ) : null}
        {block.state === 'running' ? (
          <LivePulseDot size={5} color={color} ripple={false} />
        ) : (
          <Animated.Text
            style={[
              styles.rowState,
              {
                color,
                opacity: settleAnim,
                transform: [{ scale: settleScale }],
              },
            ]}
          >
            {block.state === 'error' ? '×' : '✓'}
          </Animated.Text>
        )}
      </Pressable>
      {canExpand && detailModel && detailModel.hasExpandableContent ? (
        <SmoothDisclosurePanel disclosure={disclosure} style={styles.toolDetailSlot}>
          <ToolDetailView
            model={detailModel}
            fontScale={fontScale}
            selectable={disclosure.isOpenSettled}
          />
        </SmoothDisclosurePanel>
      ) : null}
    </View>
  );
});

/**
 * 连续工具行合并：完整过程展开后，相邻的多个 tool 先收成一行
 * 「N 个工具 · a · b」，点开再看每条详情，避免一次读十个文件时刷屏。
 */
const ToolGroupRow = React.memo(function ToolGroupRow({
  tools,
  fontScale = 1,
  onToggleExpand,
}: {
  tools: ToolBlock[];
  fontScale?: number;
  onToggleExpand?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = React.useState(false);
  const disclosure = useSmoothDisclosure(open, {
    maxAnimatedHeight: 360,
    expandDurationMs: 210,
    collapseDurationMs: 200,
  });
  const names = Array.from(new Set(tools.map((tool) => tool.name)));
  const errors = tools.filter((tool) => tool.state === 'error').length;
  return (
    <View>
      <Pressable
        onPress={() => {
          onToggleExpand?.();
          setOpen((v) => !v);
        }}
        accessibilityRole="button"
        accessibilityLabel={open ? '收起工具组' : '展开工具组'}
        style={styles.row}
      >
        <BrandIcon name="layers" size={15} color={palette.textFaint} />
        <Text style={styles.toolGroupTitle}>{tools.length} 个工具</Text>
        <Text style={styles.rowText} numberOfLines={1}>
          {names.join(' · ')}
        </Text>
        {errors > 0 ? <Text style={[styles.rowState, { color: palette.danger }]}>×{errors}</Text> : null}
        <Animated.View style={{ transform: [{ rotate: disclosure.chevronRotate }] }}>
          <BrandIcon name="back" size={14} color={palette.textFaint} />
        </Animated.View>
      </Pressable>
      <SmoothDisclosurePanel disclosure={disclosure}>
        {tools.map((tool) => (
          <ToolRow
            key={tool.id}
            block={tool}
            fontScale={fontScale}
            onToggleExpand={onToggleExpand}
          />
        ))}
      </SmoothDisclosurePanel>
    </View>
  );
});

const PROCESS_INITIAL_BATCH = 10;
const PROCESS_EXPAND_STEP = 15;

/**
 * 超长过程列表的纯 GPU 轻柔显隐容器（> 10 项时跳过 60fps JS heightAnim 布局重排，彻底消除掉帧）。
 */
const LargeProcessFadeContainer = React.memo(function LargeProcessFadeContainer({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}): React.ReactElement | null {
  const opacity = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const [mounted, setMounted] = React.useState(open);

  React.useEffect(() => {
    if (open) {
      setMounted(true);
      opacity.setValue(0);
      const anim = Animated.timing(opacity, {
        toValue: 1,
        duration: CHAT_MOTION_DURATION.ticker,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      anim.start();
      return () => anim.stop();
    }
    setMounted(false);
    opacity.setValue(0);
    return undefined;
  }, [opacity, open]);

  if (!mounted) return null;
  return <Animated.View style={{ opacity, gap: 8 }}>{children}</Animated.View>;
});

const ProcessEntryList = React.memo(function ProcessEntryList({
  entries,
  approvals,
  onToggleThinking,
  fontScale,
  selectionResetKey,
  isPastTurn,
  interactiveDisabled,
}: {
  entries: readonly ProcessEntry[];
  approvals: Record<string, Approval>;
  onToggleThinking?: () => void;
  fontScale: number;
  selectionResetKey?: number;
  isPastTurn: boolean;
  interactiveDisabled: boolean;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const [shownCount, setShownCount] = React.useState(() =>
    entries.length > PROCESS_INITIAL_BATCH ? PROCESS_INITIAL_BATCH : entries.length,
  );
  React.useEffect(() => {
    if (entries.length <= PROCESS_INITIAL_BATCH) {
      setShownCount(entries.length);
    }
  }, [entries.length]);
  const visibleCount = Math.min(entries.length, Math.max(PROCESS_INITIAL_BATCH, shownCount));
  const remaining = Math.max(0, entries.length - visibleCount);
  const slice = visibleCount < entries.length ? entries.slice(0, visibleCount) : entries;

  return (
    <>
      {slice.map((entry) =>
        entry.kind === 'tools' ? (
          <ToolGroupRow
            key={entry.key}
            tools={entry.tools}
            fontScale={fontScale}
            onToggleExpand={onToggleThinking}
          />
        ) : (
          <React.Fragment key={entry.key}>
            {renderBlock(
              entry.block,
              approvals,
              fontScale,
              selectionResetKey,
              isPastTurn,
              interactiveDisabled,
              undefined,
              undefined,
              onToggleThinking,
            )}
          </React.Fragment>
        ),
      )}
      {remaining > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`展开其余 ${remaining} 项步骤`}
          onPress={() => {
            onToggleThinking?.();
            setShownCount((c) =>
              remaining <= PROCESS_EXPAND_STEP + 5 ? entries.length : c + PROCESS_EXPAND_STEP,
            );
          }}
          style={({ pressed }) => [styles.processMoreBtn, pressed && { opacity: 0.72 }]}
        >
          <Text style={styles.processMoreText}>
            显示其余 {remaining} 项思考/工具步骤 ▾
          </Text>
        </Pressable>
      ) : null}
    </>
  );
});

/**
 * 计划回合的分段可折叠过程条（「规划过程」位于 PlanCard 上方、「执行过程」位于 PlanCard 下方）：
 * 展开任意一段思考/工具时，PlanCard 始终稳稳锚定在规划与执行之间，绝不再被顶到最底部。
 */
const ProcessSegmentRow = React.memo(function ProcessSegmentRow({
  segment,
  defaultOpen,
  approvals,
  fontScale,
  selectionResetKey,
  isPastTurn,
  interactiveDisabled,
  onToggleThinking,
}: {
  segment: Extract<CompletedTurnSegment, { kind: 'process' }>;
  defaultOpen: boolean;
  approvals: Record<string, Approval>;
  fontScale: number;
  selectionResetKey?: number;
  isPastTurn: boolean;
  interactiveDisabled: boolean;
  onToggleThinking?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = React.useState(defaultOpen);
  const disclosure = useSmoothDisclosure(open, {
    maxAnimatedHeight: 420,
    expandDurationMs: 220,
    collapseDurationMs: 230,
    unmountOnCollapse: true,
  });

  const listNode = (
    <ProcessEntryList
      entries={segment.entries}
      approvals={approvals}
      onToggleThinking={onToggleThinking}
      fontScale={fontScale}
      selectionResetKey={selectionResetKey}
      isPastTurn={isPastTurn}
      interactiveDisabled={interactiveDisabled}
    />
  );

  return (
    <View style={styles.processSegmentWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${open ? '收起' : '展开'}${segment.label}`}
        onPress={() => {
          onToggleThinking?.();
          setOpen((v) => !v);
        }}
        style={({ pressed }) => [styles.processSegmentHeader, pressed && { opacity: 0.72 }]}
      >
        <BrandIcon
          name={segment.phase === 'execution' ? 'terminal' : 'layers'}
          size={13}
          color={palette.textDim}
          strokeWidth={1.8}
        />
        <Text style={styles.processSegmentLabel}>{segment.label}</Text>
        {segment.summary ? (
          <Text style={styles.processSegmentSub} numberOfLines={1}>
            · {segment.summary}
          </Text>
        ) : null}
        <Animated.View
          style={{ transform: [{ rotate: disclosure.chevronRotate }] }}
        >
          <BrandIcon name="back" size={13} color={palette.textFaint} />
        </Animated.View>
      </Pressable>
      <SmoothDisclosurePanel disclosure={disclosure} style={PROCESS_SEGMENT_STYLE}>
        {listNode}
      </SmoothDisclosurePanel>
    </View>
  );
});

function trimOuterBlankLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '');
}

const StepRailConnector = React.memo(function StepRailConnector({
  animate,
}: {
  animate: boolean;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const shouldPlay = React.useRef(Boolean(animate)).current;
  const anim = React.useRef(new Animated.Value(shouldPlay ? 0 : 1)).current;
  React.useEffect(() => {
    if (!shouldPlay) return;
    const job = Animated.timing(anim, {
      toValue: 1,
      duration: 240,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    job.start();
    return () => job.stop();
  }, [anim, shouldPlay]);
  return (
    <Animated.View
      style={[
        styles.stepRailLine,
        shouldPlay && {
          opacity: anim.interpolate({ inputRange: [0, 1], outputRange: [0, 0.85] }),
          transform: [
            { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) },
            { scaleY: anim },
          ],
        },
      ]}
    />
  );
});

const PlanRevisionFeedbackBubble = React.memo(function PlanRevisionFeedbackBubble({
  text,
  fontScale = 1,
  animate = false,
}: {
  text: string;
  fontScale?: number;
  animate?: boolean;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const inner = (
    <View style={styles.userRow}>
      <View style={styles.userBubble}>
        <Text
          selectable
          style={[
            styles.userText,
            fontScale !== 1 && { fontSize: 14 * fontScale, lineHeight: 22 * fontScale },
          ]}
        >
          {text}
        </Text>
      </View>
    </View>
  );
  return animate ? <StreamStepEntrance animate>{inner}</StreamStepEntrance> : inner;
});

function renderBlock(
  block: Block,
  approvals: Record<string, Approval>,
  fontScale = 1,
  selectionResetKey?: number,
  isPastTurn = false,
  interactiveDisabled = false,
  onOpenNativePlanReview?: (approval: Approval) => void,
  onApproveNativePlan?: (approval: Approval) => void,
  onToggleExpand?: () => void,
  turnId?: string,
  onTextSettled?: () => void,
  animateBlockEntrance = false,
  live = false,
): React.ReactElement | null {
  switch (block.kind) {
    case 'thinking':
      return (
        <ThinkingRow
          key={block.id}
          text={block.text}
          onToggle={onToggleExpand}
          live={live}
          durationMs={block.durationMs}
          tokens={block.tokens}
          estimatedTokens={block.estimatedTokens}
          fontScale={fontScale}
        />
      );
    case 'tool': {
      // exit_plan_mode 由 PlanCard 完整承载；修订退回在 DSH 底层会以 tool/result isError 表达，绝不画成红叉工具行
      if (block.name === 'exit_plan_mode') return null;
      const qa = qaViewFromToolBlock(block);
      return qa ? (
        <ReadonlyQaCard key={block.id} qa={qa} />
      ) : (
        <ToolRow
          key={block.id}
          block={block}
          fontScale={fontScale}
          onToggleExpand={onToggleExpand}
        />
      );
    }
    case 'text': {
      const streamingText = Boolean(live && !block.done);
      if (!streamingText && block.text.trim().length === 0) return null;
      const cleanText = streamingText
        ? block.text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '')
        : trimOuterBlankLines(block.text);
      if (!streamingText && !cleanText) return null;
      return (
        <MarkdownView
          key={block.id}
          text={cleanText}
          streaming={streamingText}
          turnId={turnId}
          streamKey={block.id}
          onSettled={onTextSettled}
          fontScale={fontScale}
          selectionResetKey={selectionResetKey}
        />
      );
    }
    case 'approval': {
      const view = approvalBlockView(block, approvals, { isPastTurn });
      if (!view) return null;
      const planReviewSnap =
        view.mode === 'interactive' && view.approval.intent?.kind === 'plan-review'
          ? view.approval
          : view.mode === 'readonly' && block.snapshot?.intent?.kind === 'plan-review'
            ? block.snapshot
            : null;
      if (planReviewSnap) {
        const stablePlanKey =
          planReviewSnap.intent?.callId ||
          planReviewSnap.callId ||
          block.approvalId ||
          block.id;
        if (view.mode === 'interactive') {
          return (
            <View key={`plan-slot-${stablePlanKey}`} style={{ gap: 10 }}>
              <PlanCard
                text={view.approval.detail ?? view.approval.summary}
                status="pending"
                fontScale={fontScale}
                animateEntrance={animateBlockEntrance}
                onMorphStart={onToggleExpand}
                onOpenReview={() => onOpenNativePlanReview?.(view.approval)}
                onApprove={
                  !interactiveDisabled && onApproveNativePlan
                    ? () => onApproveNativePlan(view.approval)
                    : undefined
                }
              />
            </View>
          );
        }
        const snap = planReviewSnap;
        const isKept = isPlanReviewApprovalKept(snap);
        const approveLabel = snap.intent?.approve || 'Approve';
        const isApproved =
          isPlanReviewApprovalApproved(snap) ||
          view.qa.status === 'approved' ||
          (view.qa.status === 'answered' &&
            !view.qa.selected.includes('Keep planning') &&
            (view.qa.selected.includes(approveLabel) || snap.resolution?.decision === 'approve'));
        const readonlyStatus: PlanTurnLifecycle = isApproved
          ? 'approved'
          : isKept
            ? 'kept'
            : 'superseded';
        const rawFeedback = (snap.resolution?.custom ?? view.qa.custom ?? '').trim();
        const revisionFeedback =
          readonlyStatus === 'superseded' &&
          rawFeedback.length > 0 &&
          rawFeedback !== PLAN_KEPT_RESOLUTION_MARKER &&
          rawFeedback !== 'cancelled'
            ? rawFeedback
            : '';
        return (
          <View key={`plan-slot-${stablePlanKey}`} style={{ gap: 10 }}>
            <PlanCard
              text={snap.detail ?? snap.summary}
              approved={isApproved}
              superseded={readonlyStatus === 'superseded'}
              status={readonlyStatus}
              fontScale={fontScale}
              animateEntrance={false}
              onMorphStart={onToggleExpand}
              onOpenReview={() => onOpenNativePlanReview?.(snap)}
            />
            {revisionFeedback ? (
              <PlanRevisionFeedbackBubble
                text={revisionFeedback}
                fontScale={fontScale}
                animate={animateBlockEntrance}
              />
            ) : null}
          </View>
        );
      }
      return (
        <ApprovalCardSlot
          key={block.id}
          view={view}
          disabled={interactiveDisabled}
          animateEntrance={animateBlockEntrance}
          onMorphStart={onToggleExpand}
        />
      );
    }
    case 'capability':
      return <CapabilityCard key={block.id} block={block} animateEntrance={animateBlockEntrance} />;
    default:
      return null;
  }
}

function AssistantActions({
  text,
  userText,
  sessionTitle,
  onQuote,
  onRegenerate,
  speechSupported,
  speakingPhase = 'idle',
  onToggleSpeak,
}: {
  text: string;
  userText?: string;
  sessionTitle?: string;
  onQuote?: () => void;
  onRegenerate?: () => void;
  speechSupported?: boolean;
  speakingPhase?: 'idle' | 'loading' | 'playing';
  onToggleSpeak?: () => void;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const running = useStoreSelector(
    (s) => s.detail?.status === 'running' || s.detail?.status === 'waiting_approval',
  );
  const [copied, setCopied] = React.useState(false);
  const [shareOpen, setShareOpen] = React.useState(false);
  if (!text.trim()) return null;

  const copy = (): void => {
    Clipboard.setString(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制回答"
          onPress={copy}
          hitSlop={6}
          style={({ pressed }) => [styles.actionPill, pressed && { opacity: 0.7 }]}
        >
          <BrandIcon
            name={copied ? 'check' : 'copy'}
            size={13}
            color={copied ? palette.ok : palette.textDim}
          />
          <Text style={[styles.actionLabel, copied && { color: palette.ok }]}>
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
        {onQuote && !running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="引用此条追问"
            onPress={onQuote}
            hitSlop={6}
            style={({ pressed }) => [styles.actionPill, pressed && { opacity: 0.7 }]}
          >
            <BrandIcon name="cornerDownLeft" size={13} color={palette.textDim} />
            <Text style={styles.actionLabel}>引用</Text>
          </Pressable>
        ) : null}
        {onRegenerate && !running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新生成"
            onPress={onRegenerate}
            hitSlop={6}
            style={({ pressed }) => [styles.actionPill, pressed && { opacity: 0.7 }]}
          >
            <BrandIcon name="refresh" size={13} color={palette.textDim} />
            <Text style={styles.actionLabel}>重生成</Text>
          </Pressable>
        ) : null}
        {speechSupported && onToggleSpeak ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              speakingPhase === 'loading'
                ? '取消语音加载'
                : speakingPhase === 'playing'
                  ? '停止朗读'
                  : '朗读回答'
            }
            onPress={onToggleSpeak}
            hitSlop={6}
            style={({ pressed }) => [
              styles.actionPill,
              speakingPhase !== 'idle' && {
                backgroundColor: palette.blueSoft,
              },
              pressed && { opacity: 0.7 },
            ]}
          >
            {speakingPhase === 'loading' ? (
              <LivePulseDot size={6} color={palette.blue} />
            ) : (
              <BrandIcon
                name={speakingPhase === 'playing' ? 'square' : 'volume'}
                size={13}
                color={speakingPhase === 'playing' ? palette.blue : palette.textDim}
              />
            )}
            <Text
              style={[
                styles.actionLabel,
                speakingPhase !== 'idle' && { color: palette.blue, fontWeight: '600' },
              ]}
            >
              {speakingPhase === 'loading'
                ? '加载中…'
                : speakingPhase === 'playing'
                  ? '停止'
                  : '朗读'}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="分享回答"
          onPress={() => setShareOpen(true)}
          hitSlop={6}
          style={({ pressed }) => [styles.actionPill, pressed && { opacity: 0.7 }]}
        >
          <BrandIcon name="share" size={13} color={palette.textDim} />
          <Text style={styles.actionLabel}>分享</Text>
        </Pressable>
      </View>
      {shareOpen ? (
        <ShareTurnSheet
          visible={shareOpen}
          onClose={() => setShareOpen(false)}
          userText={userText || ''}
          assistantText={text}
          sessionTitle={sessionTitle}
        />
      ) : null}
    </>
  );
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '';
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes} 分 ${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/**
 * 流式空档心跳：思考结束到 write/工具出现之间、模型慢响应时，
 * 给用户一个“还在继续”的明确信号，避免误以为卡死。
 */
const StreamingHeartbeat = React.memo(function StreamingHeartbeat({
  turn,
  lastStreamActivityAt,
  allowSettling = false,
}: {
  turn: Turn;
  lastStreamActivityAt?: number;
  allowSettling?: boolean;
}): React.ReactElement | null {
  const styles = useThemedStyles(createStyles);
  const [now, setNow] = React.useState(() => Date.now());
  const signature = React.useMemo(
    () =>
      turn.blocks
        .map((b) => {
          if (b.kind === 'text' || b.kind === 'thinking') return `${b.kind}:${b.text.length}`;
          if (b.kind === 'tool') return `tool:${b.state}:${b.summary.length}`;
          return b.kind;
        })
        .join('|'),
    [turn.blocks],
  );
  const prevSigRef = React.useRef(signature);
  const localChangeRef = React.useRef(
    lastStreamActivityAt && lastStreamActivityAt > 0
      ? Math.max(lastStreamActivityAt, turn.createdAt || 0)
      : turn.createdAt || Date.now(),
  );

  React.useEffect(() => {
    if (prevSigRef.current === signature) return;
    prevSigRef.current = signature;
    localChangeRef.current = Date.now();
    setNow(Date.now());
  }, [signature]);

  React.useEffect(() => {
    if (turn.status !== 'streaming') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [turn.status]);

  if (turn.status !== 'streaming' && !allowSettling) return null;
  const anchor = Math.max(
    localChangeRef.current,
    lastStreamActivityAt && lastStreamActivityAt > 0 ? lastStreamActivityAt : 0,
    turn.createdAt || 0,
  );
  const quietMs = Math.max(0, now - anchor);
  const last = turn.blocks[turn.blocks.length - 1];
  const label =
    turn.blocks.length === 0
      ? '正在等待模型'
      : last?.kind === 'tool' && last.state === 'running'
        ? '工具执行中'
        : last?.kind === 'text' || last?.kind === 'thinking'
          ? '正在输出内容'
          : '正在准备下一步';
  const seconds = Math.max(1, Math.round(quietMs / 1000));
  return (
    <View style={styles.heartbeat}>
      <LivePulseDot size={5} />
      <ShimmerLabel active style={styles.heartbeatText}>
        {quietMs < 1500 ? `${label}…` : `${label}… 已等待 ${seconds} 秒`}
      </ShimmerLabel>
    </View>
  );
});

const AssistantTurn = React.memo(function AssistantTurn({
  turn,
  approvals,
  onToggleThinking,
  fallbackDurationMs,
  expandProcess,
  fontScale = 1,
  selectionResetKey,
  previousUserTurnId,
  previousUserText,
  sessionTitle,
  onQuote,
  onRegenerate,
  isPlanTurn = false,
  planApproved = false,
  planStatus,
  onApprovePlan,
  onOpenPlanReview,
  isPlanExecutionTurn = false,
  onOpenWalkthrough,
  speechSupported,
  speakingTurnId,
  speakingPhase,
  onToggleSpeak,
  isPastTurn = false,
  interactiveDisabled = false,
  lastStreamActivityAt,
  onOpenNativePlanReview,
  onApproveNativePlan,
}: {
  turn: Turn;
  approvals: Record<string, Approval>;
  onToggleThinking?: () => void;
  fallbackDurationMs?: number;
  /** 外观设置「完成后收起过程」关掉时，完成的回合默认展开思考/工具 */
  expandProcess?: boolean;
  /** U7 对话字号倍率 */
  fontScale?: number;
  selectionResetKey?: number;
  previousUserTurnId?: string;
  previousUserText?: string;
  sessionTitle?: string;
  onQuote?: (text: string) => void;
  onRegenerate?: (userTurnId: string, userText: string) => void;
  isPlanTurn?: boolean;
  planApproved?: boolean;
  planStatus?: PlanTurnLifecycle;
  onApprovePlan?: (turnId: string) => void;
  onOpenPlanReview?: (turnId: string, auto?: boolean) => void;
  isPlanExecutionTurn?: boolean;
  onOpenWalkthrough?: (turnId: string) => void;
  speechSupported?: boolean;
  speakingTurnId?: string | null;
  speakingPhase?: 'idle' | 'loading' | 'playing';
  onToggleSpeak?: (turnId: string, text: string) => void;
  isPastTurn?: boolean;
  interactiveDisabled?: boolean;
  lastStreamActivityAt?: number;
  onOpenNativePlanReview?: (approval: Approval) => void;
  onApproveNativePlan?: (approval: Approval) => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = React.useState(expandProcess === true);

  const completed = turn.status !== 'streaming';
  const wasStreamingRef = React.useRef(!completed);
  if (!completed) wasStreamingRef.current = true;
  // 仅对历史已完结回合记录已有 block ID（零动画直出）；实时流式新回合允许从第 1 步起全链路播连贯入场动画
  const initialBlockIdsRef = React.useRef<Set<string> | null>(null);
  if (initialBlockIdsRef.current === null) {
    initialBlockIdsRef.current = completed
      ? new Set(turn.blocks.map((b) => b.id))
      : new Set<string>();
  } else if (initialBlockIdsRef.current.size === 0 && completed && turn.blocks.length > 0 && !wasStreamingRef.current) {
    for (const b of turn.blocks) initialBlockIdsRef.current.add(b.id);
  }
  const hasNativePlanReview = React.useMemo(
    () =>
      turn.blocks.some(
        (b) => b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review',
      ),
    [turn.blocks],
  );
  const visibleBlocks = React.useMemo(
    () =>
      turn.blocks.filter(
        (b) =>
          !(b.kind === 'thinking' && !b.text.trim()) &&
          !(b.kind === 'tool' && b.name === 'exit_plan_mode'),
      ),
    [turn.blocks],
  );
  const qaToolIds = React.useMemo(
    () => readonlyQaToolBlockIds(turn.blocks, approvals),
    [turn.blocks, approvals],
  );
  const completedLayout = React.useMemo(
    () => segmentCompletedTurnBlocks(visibleBlocks, qaToolIds),
    [visibleBlocks, qaToolIds],
  );
  const processBlocks = React.useMemo(
    () =>
      visibleBlocks.filter(
        (b) =>
          (b.kind === 'thinking' || b.kind === 'tool') &&
          !(b.kind === 'tool' && qaToolIds.has(b.id)),
      ),
    [visibleBlocks, qaToolIds],
  );
  const processEntries = React.useMemo(() => groupProcessBlocks(processBlocks), [processBlocks]);
  const answerBlocks = React.useMemo(
    () =>
      turn.blocks.filter(
        (b): b is Extract<Block, { kind: 'text' }> =>
          b.kind === 'text' && b.text.trim().length > 0,
      ),
    [turn.blocks],
  );
  // 审批/能力卡是"必须看见"的动作卡，不跟着完整过程折叠
  const noticeBlocks = React.useMemo(
    () =>
      visibleBlocks.filter(
        (b) =>
          b.kind === 'approval' ||
          b.kind === 'capability' ||
          (b.kind === 'tool' && qaToolIds.has(b.id)),
      ),
    [visibleBlocks, qaToolIds],
  );
  const answerText = React.useMemo(
    () => answerBlocks.map((b) => trimOuterBlankLines(b.text)).join('\n\n'),
    [answerBlocks],
  );
  const liveAnswerText = React.useMemo(() => {
    if (answerBlocks.length === 0) return '';
    if (completed) return answerText;
    return answerBlocks
      .map((b, idx) =>
        idx === answerBlocks.length - 1 && !b.done
          ? b.text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '')
          : trimOuterBlankLines(b.text),
      )
      .join('\n\n');
  }, [answerBlocks, answerText, completed]);
  const [answerSettled, setAnswerSettled] = React.useState(
    () => completed || answerBlocks.length === 0,
  );
  const handleAnswerSettled = React.useCallback(() => {
    setAnswerSettled(true);
  }, []);
  React.useEffect(() => {
    if (!completed && answerBlocks.length > 0) {
      setAnswerSettled(false);
      return;
    }
    if (completed && !answerSettled) {
      // 安全兜底：即便正文节拍器在极端情况未触发回调，<=480ms 后必然放出底栏操作按钮
      const guard = setTimeout(() => setAnswerSettled(true), 480);
      return () => clearTimeout(guard);
    }
    return undefined;
  }, [answerBlocks.length, answerSettled, completed]);
  const duration = formatDuration(turn.meta?.durationMs ?? fallbackDurationMs);
  const summary = React.useMemo(
    () => (completed ? summarizeProcessBlocks(turn.blocks) : ''),
    [completed, turn.blocks],
  );

  const prevCompletedRef = React.useRef(completed);
  const justCompletedFromStreamRef = React.useRef(false);
  const userToggledProcessRef = React.useRef(false);
  const autoCollapseTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!prevCompletedRef.current && completed && wasStreamingRef.current) {
    justCompletedFromStreamRef.current = true;
  }
  React.useEffect(() => {
    const wasCompleted = prevCompletedRef.current;
    prevCompletedRef.current = completed;
    if (!wasCompleted && completed && !expandProcess && !userToggledProcessRef.current) {
      // 流式刚完成：先让顶部「已完成」栏平稳浮现且过程区沿用流式已可见态（不闪黑），
      // 静置 200ms 后再从真实高度平滑收缩至 0；若期间用户手动点击则立即取消自动收起
      autoCollapseTimerRef.current = setTimeout(() => {
        autoCollapseTimerRef.current = null;
        justCompletedFromStreamRef.current = false;
        if (!userToggledProcessRef.current) {
          setOpen(false);
        }
      }, 200);
      return () => {
        if (autoCollapseTimerRef.current !== null) {
          clearTimeout(autoCollapseTimerRef.current);
          autoCollapseTimerRef.current = null;
        }
      };
    }
    if (completed) {
      justCompletedFromStreamRef.current = false;
    }
    return undefined;
  }, [completed, expandProcess]);

  const handleToggleCompletedProcess = React.useCallback((): void => {
    if (autoCollapseTimerRef.current !== null) {
      clearTimeout(autoCollapseTimerRef.current);
      autoCollapseTimerRef.current = null;
    }
    userToggledProcessRef.current = true;
    justCompletedFromStreamRef.current = false;
    onToggleThinking?.();
    setOpen((v) => !v);
  }, [onToggleThinking]);

  // 结构性守卫：存在原生 plan-review 方案卡时永不叠加第二张 PlanCard；
  // 轻引擎/旧宿主也需等到方案正文开始输出后再呈现，避免思考下方悬空一张空「正在起草方案」卡片。
  const showPlanCard =
    isPlanTurn && !hasNativePlanReview && answerText.trim().length > 0;
  const hadPlanCardInitiallyRef = React.useRef(showPlanCard);
  const walkthroughSummary = React.useMemo(
    () =>
      completed && isPlanExecutionTurn && !showPlanCard
        ? summarizeExecutionWalkthrough(turn)
        : null,
    [completed, isPlanExecutionTurn, showPlanCard, turn],
  );
  const handleOpenPlanReview = React.useCallback(
    () => onOpenPlanReview?.(turn.id, false),
    [onOpenPlanReview, turn.id],
  );
  const handleApprovePlan = React.useMemo(
    () => (onApprovePlan && planStatus === 'pending' ? () => onApprovePlan(turn.id) : undefined),
    [onApprovePlan, planStatus, turn.id],
  );
  const handleOpenWalkthrough = React.useCallback(
    () => onOpenWalkthrough?.(turn.id),
    [onOpenWalkthrough, turn.id],
  );
  const handleRegenerate = React.useMemo(
    () =>
      onRegenerate && previousUserTurnId && previousUserText
        ? () => onRegenerate(previousUserTurnId, previousUserText)
        : undefined,
    [onRegenerate, previousUserText, previousUserTurnId],
  );
  const handleToggleSpeak = React.useMemo(
    () => (onToggleSpeak ? () => onToggleSpeak(turn.id, answerText) : undefined),
    [answerText, onToggleSpeak, turn.id],
  );
  const isSegmentedPlanTurn = completed && completedLayout.segmented;
  // 已完成回合的过程区统一走单树无克隆平滑折叠：收起完成即卸载，像素级精准复原最初紧凑态
  const completedProcessDisclosure = useSmoothDisclosure(
    completed && !isSegmentedPlanTurn && open && processEntries.length > 0,
    {
      maxAnimatedHeight: 680,
      expandDurationMs: 220,
      collapseDurationMs: 210,
      skipNextEnter: justCompletedFromStreamRef.current,
      unmountOnCollapse: true,
    },
  );
  // 所有实时流式回合完成时，顶部「已完成」摘要栏均平滑展入而非单帧硬挤正文
  const animateSummaryReveal = wasStreamingRef.current;
  const summaryDisclosure = useSmoothDisclosure(completed, {
    maxAnimatedHeight: 72,
    expandDurationMs: 200,
    collapseDurationMs: 180,
  });

  const summaryHeaderNode = isSegmentedPlanTurn ? (
    <View style={styles.summary}>
      <View style={styles.summaryHead}>
        <BrandIcon
          name={turn.status === 'error' ? 'close' : 'check'}
          size={14}
          color={turn.status === 'error' ? palette.danger : palette.ok}
          strokeWidth={2}
        />
        <Text style={styles.summaryTitle}>
          {turn.status === 'stopped' ? '已停止' : turn.status === 'error' ? '出错' : '已完成'}
        </Text>
        {duration ? <Text style={styles.summaryDuration}>，用时 {duration}</Text> : null}
      </View>
      {summary ? <Text style={styles.summarySub}>{summary}</Text> : null}
    </View>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? '收起过程' : '展开过程'}
      onPress={handleToggleCompletedProcess}
      style={styles.summary}
    >
      <View style={styles.summaryHead}>
        <BrandIcon
          name={turn.status === 'error' ? 'close' : 'check'}
          size={14}
          color={turn.status === 'error' ? palette.danger : palette.ok}
          strokeWidth={2}
        />
        <Text style={styles.summaryTitle}>
          {turn.status === 'stopped' ? '已停止' : turn.status === 'error' ? '出错' : '已完成'}
        </Text>
        {duration ? <Text style={styles.summaryDuration}>，用时 {duration}</Text> : null}
        <View style={{ flex: 1 }} />
        <Animated.View
          style={{
            transform: [{ rotate: completedProcessDisclosure.chevronRotate }],
          }}
        >
          <BrandIcon name="back" size={14} color={palette.textFaint} />
        </Animated.View>
      </View>
      {summary ? <Text style={styles.summarySub}>{summary}</Text> : null}
    </Pressable>
  );

  const unsegmentedProcessNode = React.useMemo(
    () => (
      <ProcessEntryList
        entries={processEntries}
        approvals={approvals}
        onToggleThinking={onToggleThinking}
        fontScale={fontScale}
        selectionResetKey={selectionResetKey}
        isPastTurn={isPastTurn}
        interactiveDisabled={interactiveDisabled}
      />
    ),
    [
      approvals,
      fontScale,
      interactiveDisabled,
      isPastTurn,
      onToggleThinking,
      processEntries,
      selectionResetKey,
    ],
  );

  // 流式期间按原始时间顺序保留「正文1 → 思考2 → 工具2 → 正文2」的真实交错结构，
  // 每个正文块独立持有稳定 key 与回合显影台账，后续思考绝不触发上方旧正文重播动画！
  const streamingOrderedBlocks = React.useMemo(
    () =>
      visibleBlocks.filter((b) => {
        if (isPlanTurn && b.kind === 'text') return false;
        if (b.kind === 'text' && b.done && b.text.trim().length === 0) return false;
        return true;
      }),
    [isPlanTurn, visibleBlocks],
  );
  const footerCompleted =
    completed &&
    (answerSettled || showPlanCard || answerBlocks.length === 0 || !wasStreamingRef.current);

  return (
    <View style={styles.assistant}>
      {animateSummaryReveal || completed ? (
        <View>
          {animateSummaryReveal ? (
            <SmoothDisclosurePanel disclosure={summaryDisclosure}>{summaryHeaderNode}</SmoothDisclosurePanel>
          ) : (
            summaryHeaderNode
          )}
          {completed && !isSegmentedPlanTurn ? (
            <SmoothDisclosurePanel disclosure={completedProcessDisclosure} style={COMPLETED_PROCESS_STYLE}>
              {unsegmentedProcessNode}
            </SmoothDisclosurePanel>
          ) : null}
        </View>
      ) : null}

      {completed ? (
        <>
          {isSegmentedPlanTurn ? (
            completedLayout.segments.map((seg) =>
              seg.kind === 'process' ? (
                <ProcessSegmentRow
                  key={seg.key}
                  segment={seg}
                  defaultOpen={expandProcess === true}
                  approvals={approvals}
                  fontScale={fontScale}
                  selectionResetKey={selectionResetKey}
                  isPastTurn={isPastTurn}
                  interactiveDisabled={interactiveDisabled}
                  onToggleThinking={onToggleThinking}
                />
              ) : (
                <React.Fragment key={seg.key}>
                  {renderBlock(
                    seg.block,
                    approvals,
                    fontScale,
                    selectionResetKey,
                    isPastTurn,
                    interactiveDisabled,
                    onOpenNativePlanReview,
                    onApproveNativePlan,
                    onToggleThinking,
                    turn.id,
                    undefined,
                    false,
                  )}
                </React.Fragment>
              ),
            )
          ) : (
            noticeBlocks.map((b) => {
              const stableKey =
                b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review'
                  ? `plan-slot-${b.snapshot.intent.callId || b.snapshot.callId || b.approvalId || b.id}`
                  : b.id;
              return (
                <React.Fragment key={stableKey}>
                  {renderBlock(
                    b,
                    approvals,
                    fontScale,
                    selectionResetKey,
                    isPastTurn,
                    interactiveDisabled,
                    onOpenNativePlanReview,
                    onApproveNativePlan,
                    onToggleThinking,
                    turn.id,
                    undefined,
                    false,
                    false,
                  )}
                </React.Fragment>
              );
            })
          )}

          {showPlanCard ? (
            <PlanCard
              key={`plan-${turn.id}`}
              text={answerText}
              approved={planApproved}
              status={planStatus}
              fontScale={fontScale}
              animateEntrance={!hadPlanCardInitiallyRef.current}
              onMorphStart={onToggleThinking}
              onOpenReview={handleOpenPlanReview}
              onApprove={handleApprovePlan}
            />
          ) : (
            answerBlocks.map((b, idx) => (
              <MarkdownView
                key={b.id}
                text={trimOuterBlankLines(b.text)}
                streaming={false}
                turnId={turn.id}
                streamKey={b.id}
                onSettled={idx === answerBlocks.length - 1 ? handleAnswerSettled : undefined}
                fontScale={fontScale}
                selectionResetKey={selectionResetKey}
              />
            ))
          )}
        </>
      ) : (
        <>
          {streamingOrderedBlocks.map((b, i) => {
            const isNewInStream = !initialBlockIdsRef.current?.has(b.id);
            const isLastStreamingBlock = i === streamingOrderedBlocks.length - 1;
            if (b.kind === 'text') {
              const isStreamingThisText =
                turn.status === 'streaming' && !b.done && isLastStreamingBlock;
              const cleanText = isStreamingThisText
                ? b.text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '')
                : trimOuterBlankLines(b.text);
              if (!isStreamingThisText && !cleanText) return null;
              return (
                <MarkdownView
                  key={b.id}
                  text={cleanText}
                  streaming={isStreamingThisText}
                  turnId={turn.id}
                  streamKey={b.id}
                  onSettled={isLastStreamingBlock ? handleAnswerSettled : undefined}
                  fontScale={fontScale}
                  selectionResetKey={selectionResetKey}
                />
              );
            }
            const blockIsLive =
              turn.status === 'streaming' &&
              !('done' in b && b.done) &&
              isLastStreamingBlock &&
              !(isPlanTurn && answerBlocks.length > 0);
            const rendered = renderBlock(
              b,
              approvals,
              fontScale,
              selectionResetKey,
              isPastTurn,
              interactiveDisabled,
              onOpenNativePlanReview,
              onApproveNativePlan,
              onToggleThinking,
              turn.id,
              undefined,
              isNewInStream,
              blockIsLive,
            );
            if (!rendered) return null;
            const isStepKind = b.kind === 'thinking' || b.kind === 'tool';
            const nextBlock =
              i + 1 < streamingOrderedBlocks.length ? streamingOrderedBlocks[i + 1] : undefined;
            const showStepRail =
              isStepKind && (nextBlock?.kind === 'thinking' || nextBlock?.kind === 'tool');
            const stepContent = showStepRail ? (
              <View>
                {rendered}
                <StepRailConnector animate={isNewInStream} />
              </View>
            ) : (
              rendered
            );
            if (isStepKind && isNewInStream) {
              const prevBlock = i > 0 ? streamingOrderedBlocks[i - 1] : undefined;
              const relay = computeStepRelayTiming(prevBlock?.kind, b.kind);
              return (
                <StreamStepEntrance
                  key={b.id}
                  animate
                  delayMs={relay.delayMs}
                  durationMs={relay.durationMs}
                  translateY={relay.translateY}
                >
                  {stepContent}
                </StreamStepEntrance>
              );
            }
            const stableKey =
              b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review'
                ? `plan-slot-${b.snapshot.intent.callId || b.snapshot.callId || b.approvalId || b.id}`
                : b.id;
            return <React.Fragment key={stableKey}>{stepContent}</React.Fragment>;
          })}
          {showPlanCard ? (
            <PlanCard
              key={`plan-${turn.id}`}
              text={answerText}
              streaming
              approved={planApproved}
              status={planStatus}
              fontScale={fontScale}
              animateEntrance={!hadPlanCardInitiallyRef.current}
              onMorphStart={onToggleThinking}
              onOpenReview={handleOpenPlanReview}
            />
          ) : null}
        </>
      )}

      {walkthroughSummary && onOpenWalkthrough ? (
        <WalkthroughCard
          key={`walkthrough-${turn.id}`}
          summary={walkthroughSummary}
          animateEntrance={wasStreamingRef.current}
          onOpenReport={handleOpenWalkthrough}
        />
      ) : null}

      <TurnFooterMorph
        completed={footerCompleted}
        wasStreaming={wasStreamingRef.current}
        heartbeat={
          <StreamingHeartbeat
            turn={turn}
            lastStreamActivityAt={lastStreamActivityAt}
            allowSettling
          />
        }
        actions={
          <AssistantActions
            text={answerText}
            userText={previousUserText}
            sessionTitle={sessionTitle}
            onQuote={onQuote && answerText.trim() ? () => onQuote(answerText) : undefined}
            onRegenerate={handleRegenerate}
            speechSupported={speechSupported}
            speakingPhase={
              speakingTurnId === turn.id ? (speakingPhase ?? 'playing') : 'idle'
            }
            onToggleSpeak={handleToggleSpeak}
          />
        }
        metrics={
          <TurnMetricsFooter
            turn={turn}
            fallbackDurationMs={fallbackDurationMs}
            onToggleExpand={onToggleThinking}
          />
        }
      />
    </View>
  );
});

/**
 * 回合收口底栏无缝接棒（同槽高度过渡 + 两拍 GPU 错峰上浮）：
 * - 历史回合零动画直出；
 * - 流式回合结束瞬间：心跳条原地轻柔向上溶散（130ms），槽位高度从心跳条高度直接滑向底栏终高
 *   （绝不先塌回 0px，也无 380ms 空窗停顿）；
 * - 操作栏（复制/重生成/朗读/分享）于 45ms 轻柔上浮淡入，下方指标/轨迹栏隔 60ms 错峰跟进，
 *   结束态保持同一节点树，绝不卸载重置内部状态。
 */
const TurnFooterMorph = React.memo(function TurnFooterMorph({
  completed,
  wasStreaming,
  heartbeat,
  actions,
  metrics,
}: {
  completed: boolean;
  wasStreaming: boolean;
  heartbeat: React.ReactNode;
  actions: React.ReactNode;
  metrics: React.ReactNode;
}): React.ReactElement | null {
  const initialPhase = completed ? 'done' : 'streaming';
  const [phase, setPhase] = React.useState<'streaming' | 'morphing' | 'done'>(initialPhase);
  const phaseRef = React.useRef<'streaming' | 'morphing' | 'done'>(initialPhase);
  const setPhaseSync = React.useCallback((next: 'streaming' | 'morphing' | 'done'): void => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const heartbeatHeightRef = React.useRef(24);
  const footerMeasuredRef = React.useRef(false);
  const heightAnim = React.useRef(new Animated.Value(24)).current;
  const hbAnim = React.useRef(new Animated.Value(completed ? 0 : 1)).current;
  const actionsAnim = React.useRef(new Animated.Value(completed ? 1 : 0)).current;
  const metricsAnim = React.useRef(new Animated.Value(completed ? 1 : 0)).current;
  const activeJobRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const hbFadeRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const emptyFallbackRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopActive = React.useCallback((): void => {
    activeJobRef.current?.stop();
    activeJobRef.current = null;
    hbFadeRef.current?.stop();
    hbFadeRef.current = null;
    if (emptyFallbackRef.current) {
      clearTimeout(emptyFallbackRef.current);
      emptyFallbackRef.current = null;
    }
  }, []);

  const runHeightAndCascade = React.useCallback(
    (targetH: number): void => {
      if (emptyFallbackRef.current) {
        clearTimeout(emptyFallbackRef.current);
        emptyFallbackRef.current = null;
      }
      const heightJob = Animated.timing(heightAnim, {
        toValue: Math.max(0, targetH),
        duration: targetH > 0 ? 220 : 170,
        easing: targetH > 0 ? CHAT_EASING.enter : CHAT_EASING.exit,
        useNativeDriver: false,
      });
      const actionsJob = Animated.timing(actionsAnim, {
        toValue: 1,
        delay: 45,
        duration: 190,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      const metricsJob = Animated.timing(metricsAnim, {
        toValue: 1,
        delay: 105,
        duration: 200,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      const job = Animated.parallel(
        targetH > 0 ? [heightJob, actionsJob, metricsJob] : [heightJob],
      );
      activeJobRef.current = job;
      job.start(({ finished }) => {
        if (activeJobRef.current === job) activeJobRef.current = null;
        if (finished && phaseRef.current === 'morphing') setPhaseSync('done');
      });
    },
    [actionsAnim, heightAnim, metricsAnim, setPhaseSync],
  );

  React.useEffect(() => {
    if (!completed) {
      stopActive();
      footerMeasuredRef.current = false;
      hbAnim.setValue(1);
      actionsAnim.setValue(0);
      metricsAnim.setValue(0);
      setPhaseSync('streaming');
      return;
    }
    if (!wasStreaming) {
      stopActive();
      hbAnim.setValue(0);
      actionsAnim.setValue(1);
      metricsAnim.setValue(1);
      setPhaseSync('done');
      return;
    }
    if (phaseRef.current !== 'streaming') return;

    // 立即原地溶散心跳条，同时锁定起始高度等待 1 帧内测量出底栏真实终高
    footerMeasuredRef.current = false;
    heightAnim.setValue(Math.max(20, heartbeatHeightRef.current));
    actionsAnim.setValue(0);
    metricsAnim.setValue(0);
    setPhaseSync('morphing');

    const hbFade = Animated.timing(hbAnim, {
      toValue: 0,
      duration: 130,
      easing: CHAT_EASING.exit,
      useNativeDriver: true,
    });
    hbFadeRef.current = hbFade;
    hbFade.start(({ finished }) => {
      if (hbFadeRef.current === hbFade && finished) hbFadeRef.current = null;
    });

    // 若本轮既无正文也无指标（高度为 0），在 32ms 后平滑收拢心跳条留白
    emptyFallbackRef.current = setTimeout(() => {
      emptyFallbackRef.current = null;
      if (!footerMeasuredRef.current && phaseRef.current === 'morphing') {
        footerMeasuredRef.current = true;
        runHeightAndCascade(0);
      }
    }, 32);
  }, [
    actionsAnim,
    completed,
    hbAnim,
    heightAnim,
    metricsAnim,
    runHeightAndCascade,
    setPhaseSync,
    stopActive,
    wasStreaming,
  ]);

  React.useEffect(() => stopActive, [stopActive]);

  const handleFooterLayout = React.useCallback(
    (e: { nativeEvent: { layout: { height: number } } }): void => {
      if (phaseRef.current !== 'morphing' || footerMeasuredRef.current) return;
      const h = e.nativeEvent.layout.height;
      if (h <= 0) return;
      footerMeasuredRef.current = true;
      runHeightAndCascade(h);
    },
    [runHeightAndCascade],
  );

  if (completed && !wasStreaming) {
    return (
      <View>
        {actions}
        {metrics}
      </View>
    );
  }

  if (phase === 'streaming') {
    return (
      <View
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          if (h > 0) heartbeatHeightRef.current = h;
        }}
      >
        {heartbeat}
      </View>
    );
  }

  const hbTranslateY = hbAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-4, 0],
  });
  const actionsTranslateY = actionsAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [6, 0],
  });
  const metricsTranslateY = metricsAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [5, 0],
  });

  const morphing = phase === 'morphing';

  return (
    <Animated.View style={morphing ? { height: heightAnim, overflow: 'hidden' } : undefined}>
      {morphing ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            opacity: hbAnim,
            transform: [{ translateY: hbTranslateY }],
          }}
        >
          {heartbeat}
        </Animated.View>
      ) : null}
      <View
        onLayout={morphing ? handleFooterLayout : undefined}
        style={morphing ? { position: 'absolute', top: 0, left: 0, right: 0 } : undefined}
      >
        <Animated.View
          style={
            morphing
              ? { opacity: actionsAnim, transform: [{ translateY: actionsTranslateY }] }
              : undefined
          }
        >
          {actions}
        </Animated.View>
        <Animated.View
          style={
            morphing
              ? { opacity: metricsAnim, transform: [{ translateY: metricsTranslateY }] }
              : undefined
          }
        >
          {metrics}
        </Animated.View>
      </View>
    </Animated.View>
  );
});

const TurnMetricsFooter = React.memo(function TurnMetricsFooter({
  turn,
  fallbackDurationMs,
  onToggleExpand,
}: {
  turn: Turn;
  fallbackDurationMs?: number;
  onToggleExpand?: () => void;
}): React.ReactElement | null {
  const styles = useThemedStyles(createStyles);
  const [expanded, setExpanded] = React.useState(false);
  const detailDisclosure = useSmoothDisclosure(expanded, {
    maxAnimatedHeight: 160,
    expandDurationMs: 190,
    collapseDurationMs: 180,
  });

  const u = turn.usage;
  const meta = turn.meta;
  const speed = formatSpeed(turnTokensPerSec(turn));
  const hitRate = formatHitRate(computeCacheHitRate(u));
  const ttft = formatDurationCompact(meta?.ttftMs);
  const totalIn =
    u && (u.inputTokens !== undefined || u.cacheReadTokens !== undefined || u.cacheWriteTokens !== undefined)
      ? (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
      : undefined;

  const summaryParts = React.useMemo(() => {
    const out: string[] = [];
    if (speed) out.push(speed);
    if (hitRate) out.push(`缓存 ${hitRate}`);
    if (ttft) out.push(`TTFT ${ttft}`);
    if (totalIn !== undefined) {
      out.push(`入 ${formatCompactNumber(totalIn)}${u?.cacheReadTokens ? `(命中 ${formatCompactNumber(u.cacheReadTokens)})` : ''}`);
    }
    if (u?.outputTokens !== undefined) {
      out.push(`出 ${formatCompactNumber(u.outputTokens)}`);
    }
    return out;
  }, [hitRate, speed, totalIn, ttft, u?.cacheReadTokens, u?.outputTokens]);

  if (summaryParts.length === 0) return null;

  const llmTime = formatDurationCompact(meta?.llmMs);
  const toolTime = formatDurationCompact(meta?.toolMs);
  const totalTime = formatDurationCompact(meta?.durationMs ?? fallbackDurationMs);

  return (
    <View style={styles.turnMetricsWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={expanded ? '收起本轮消耗明细' : '展开本轮消耗明细'}
        onPress={() => {
          onToggleExpand?.();
          setExpanded((v) => !v);
        }}
        style={({ pressed }) => [styles.turnMetricsRow, pressed && { opacity: 0.7 }]}
      >
        <Text style={styles.turnMetricsText} numberOfLines={2}>
          {summaryParts.join(' · ')}
        </Text>
      </Pressable>
      <SmoothDisclosurePanel disclosure={detailDisclosure} style={styles.turnMetricsCard}>
          {totalTime ? <Text style={styles.turnMetricsDetail}>总耗时 {totalTime}</Text> : null}
          {llmTime ? <Text style={styles.turnMetricsDetail}>LLM {llmTime}</Text> : null}
          {toolTime ? <Text style={styles.turnMetricsDetail}>工具 {toolTime}</Text> : null}
          {u?.inputTokens !== undefined ? (
            <Text style={styles.turnMetricsDetail}>未缓存输入 {formatCompactNumber(u.inputTokens)}</Text>
          ) : null}
          {u?.cacheReadTokens !== undefined ? (
            <Text style={styles.turnMetricsDetail}>缓存读取 {formatCompactNumber(u.cacheReadTokens)}</Text>
          ) : null}
          {u?.cacheWriteTokens !== undefined && u.cacheWriteTokens > 0 ? (
            <Text style={styles.turnMetricsDetail}>缓存写入 {formatCompactNumber(u.cacheWriteTokens)}</Text>
          ) : null}
          {u?.reasoningTokens !== undefined && u.reasoningTokens > 0 ? (
            <Text style={styles.turnMetricsDetail}>推理 {formatCompactNumber(u.reasoningTokens)}</Text>
          ) : null}
          {u?.outputTokens !== undefined ? (
            <Text style={styles.turnMetricsDetail}>输出 {formatCompactNumber(u.outputTokens)}</Text>
          ) : null}
      </SmoothDisclosurePanel>
    </View>
  );
});

interface TurnViewProps {
  turn: Turn;
  approvals: Record<string, Approval>;
  onToggleThinking?: () => void;
  fallbackDurationMs?: number;
  expandProcess?: boolean;
  fontScale?: number;
  onPressUserTurn?: (turn: Turn, text: string) => void;
  selectionResetKey?: number;
  previousUserTurnId?: string;
  previousUserText?: string;
  sessionTitle?: string;
  onQuote?: (text: string) => void;
  onRegenerate?: (userTurnId: string, userText: string) => void;
  isPlanTurn?: boolean;
  planApproved?: boolean;
  planStatus?: PlanTurnLifecycle;
  onApprovePlan?: (turnId: string) => void;
  onOpenPlanReview?: (turnId: string, auto?: boolean) => void;
  isPlanExecutionTurn?: boolean;
  onOpenWalkthrough?: (turnId: string) => void;
  speechSupported?: boolean;
  speakingTurnId?: string | null;
  speakingPhase?: 'idle' | 'loading' | 'playing';
  onToggleSpeak?: (turnId: string, text: string) => void;
  isPastTurn?: boolean;
  interactiveDisabled?: boolean;
  lastStreamActivityAt?: number;
  onOpenNativePlanReview?: (approval: Approval) => void;
  onApproveNativePlan?: (approval: Approval) => void;
  /** 仅对会话打开后新追加的回合播轻柔 GPU 入场动画，历史消息绝不重播 */
  animateEntrance?: boolean;
}

const TurnEntrance = React.memo(function TurnEntrance({
  animate,
  children,
}: {
  animate?: boolean;
  children: React.ReactElement;
}): React.ReactElement {
  const shouldPlay = React.useRef(Boolean(animate)).current;
  const progress = React.useRef(new Animated.Value(shouldPlay ? 0 : 1)).current;

  React.useEffect(() => {
    if (!shouldPlay) return;
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: CHAT_MOTION_DURATION.card,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [progress, shouldPlay]);

  if (!shouldPlay) return children;
  const opacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.2, 1],
  });
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [12, 0],
  });
  return (
    <Animated.View style={{ opacity, transform: [{ translateY }] }}>
      {children}
    </Animated.View>
  );
});

const UserBubble = React.memo(function UserBubble({
  turn,
  text,
  steerTag,
  fontScale,
  onPressUserTurn,
  onToggleExpand,
}: {
  turn: Turn;
  text: string;
  steerTag: string | null;
  fontScale: number;
  onPressUserTurn?: (turn: Turn, text: string) => void;
  onToggleExpand?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [expanded, setExpanded] = React.useState(false);
  const [animating, setAnimating] = React.useState(false);
  const [layoutOverflow, setLayoutOverflow] = React.useState(false);
  const chevronAnim = React.useRef(new Animated.Value(0)).current;
  const heightAnim = React.useRef(new Animated.Value(0)).current;
  const currentHeightRef = React.useRef(0);
  const collapsedHeightRef = React.useRef(0);
  const fullHeightRef = React.useRef(0);
  const waitingFullMeasureRef = React.useRef(false);
  const activeHeightAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    const id = heightAnim.addListener(({ value }) => {
      currentHeightRef.current = value;
    });
    return () => {
      heightAnim.removeListener(id);
      activeHeightAnimRef.current?.stop();
    };
  }, [heightAnim]);

  React.useEffect(() => {
    Animated.timing(chevronAnim, {
      toValue: expanded ? 1 : 0,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    }).start();
  }, [chevronAnim, expanded]);

  const chevronRotate = React.useMemo(
    () =>
      chevronAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ['0deg', '180deg'],
      }),
    [chevronAnim],
  );

  const heuristicLong = React.useMemo(() => shouldCollapseUserText(text), [text]);
  const collapsible = heuristicLong || layoutOverflow;

  const animateHeightTo = React.useCallback(
    (target: number, direction: 'expand' | 'collapse', nextExpanded: boolean): void => {
      activeHeightAnimRef.current?.stop();
      const delta = Math.abs(target - currentHeightRef.current);
      const duration = computeRevealDurationMs(delta, direction);
      const anim = Animated.timing(heightAnim, {
        toValue: Math.max(1, target),
        duration,
        easing: direction === 'expand' ? CHAT_EASING.enter : CHAT_EASING.exit,
        useNativeDriver: false,
      });
      activeHeightAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (activeHeightAnimRef.current === anim) activeHeightAnimRef.current = null;
        if (finished) {
          currentHeightRef.current = target;
          if (!nextExpanded) {
            collapsedHeightRef.current = target;
          } else {
            fullHeightRef.current = target;
          }
          setAnimating(false);
        }
      });
    },
    [heightAnim],
  );

  const toggleExpand = React.useCallback((): void => {
    onToggleExpand?.();
    const next = !expanded;
    if (next) {
      const startH = currentHeightRef.current || collapsedHeightRef.current;
      if (startH > 0) {
        heightAnim.setValue(startH);
        currentHeightRef.current = startH;
        setAnimating(true);
        if (fullHeightRef.current > startH) {
          waitingFullMeasureRef.current = false;
          setExpanded(true);
          animateHeightTo(fullHeightRef.current, 'expand', true);
          return;
        }
        waitingFullMeasureRef.current = true;
        setExpanded(true);
        return;
      }
      setExpanded(true);
      return;
    }
    const fromH = currentHeightRef.current || fullHeightRef.current;
    const toH = collapsedHeightRef.current;
    if (fromH > 0 && toH > 0 && fromH > toH) {
      waitingFullMeasureRef.current = false;
      heightAnim.setValue(fromH);
      currentHeightRef.current = fromH;
      setAnimating(true);
      setExpanded(false);
      animateHeightTo(toH, 'collapse', false);
      return;
    }
    setAnimating(false);
    setExpanded(false);
  }, [animateHeightTo, expanded, heightAnim, onToggleExpand]);

  const handleTextBoxLayout = React.useCallback(
    (height: number): void => {
      if (height <= 0) return;
      if (!animating) {
        currentHeightRef.current = height;
        if (expanded) fullHeightRef.current = height;
        else collapsedHeightRef.current = height;
        return;
      }
      if (waitingFullMeasureRef.current && expanded) {
        waitingFullMeasureRef.current = false;
        fullHeightRef.current = height;
        if (height > currentHeightRef.current) {
          animateHeightTo(height, 'expand', true);
        } else {
          setAnimating(false);
        }
      }
    },
    [animateHeightTo, animating, expanded],
  );

  const clampLines = collapsible && !expanded && !animating ? USER_BUBBLE_COLLAPSE_LINES : undefined;

  return (
    <View style={styles.userRow}>
      <View style={styles.userBubble}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${steerTag ? `${steerTag}，` : ''}用户消息：${text}，点击回填到输入框`}
          onPress={onPressUserTurn ? () => onPressUserTurn(turn, text) : undefined}
          style={({ pressed }) => [pressed && styles.userBubblePressed]}
        >
          {steerTag ? (
            <View
              style={[
                styles.userTag,
                steerTag === '已排队' ? styles.userTagQueued : styles.userTagSteer,
              ]}
            >
              <Text
                style={[
                  styles.userTagText,
                  steerTag === '已排队' ? styles.userTagTextQueued : styles.userTagTextSteer,
                ]}
              >
                {steerTag}
              </Text>
            </View>
          ) : null}
          <Animated.View
            style={
              animating
                ? { height: heightAnim, overflow: 'hidden' }
                : undefined
            }
          >
            <View
              style={animating ? styles.userTextMeasureInner : undefined}
              onLayout={(e) => handleTextBoxLayout(e.nativeEvent.layout.height)}
            >
              <Text
                numberOfLines={clampLines}
                ellipsizeMode="tail"
                onTextLayout={(e) => {
                  if (!layoutOverflow && e.nativeEvent.lines.length > USER_BUBBLE_COLLAPSE_LINES) {
                    setLayoutOverflow(true);
                  }
                }}
                style={[
                  styles.userText,
                  fontScale !== 1 && { fontSize: 14 * fontScale, lineHeight: 22 * fontScale },
                ]}
              >
                {text}
              </Text>
            </View>
          </Animated.View>
        </Pressable>

        {collapsible ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? '收起用户消息' : '查看完整用户消息'}
            hitSlop={6}
            onPress={toggleExpand}
            style={({ pressed }) => [styles.userExpandBtn, pressed && { opacity: 0.68 }]}
          >
            <Text style={styles.userExpandText}>{expanded ? '收起' : '查看完整内容'}</Text>
            <Animated.View style={{ transform: [{ rotate: chevronRotate }] }}>
              <BrandIcon name="chevronDown" size={13} color={palette.blue} strokeWidth={2.2} />
            </Animated.View>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

function TurnViewImpl({
  turn,
  approvals,
  onToggleThinking,
  fallbackDurationMs,
  expandProcess,
  fontScale = 1,
  onPressUserTurn,
  selectionResetKey,
  previousUserTurnId,
  previousUserText,
  sessionTitle,
  onQuote,
  onRegenerate,
  isPlanTurn,
  planApproved,
  planStatus,
  onApprovePlan,
  onOpenPlanReview,
  isPlanExecutionTurn,
  onOpenWalkthrough,
  speechSupported,
  speakingTurnId,
  speakingPhase,
  onToggleSpeak,
  isPastTurn = false,
  interactiveDisabled = false,
  lastStreamActivityAt,
  onOpenNativePlanReview,
  onApproveNativePlan,
  animateEntrance = false,
}: TurnViewProps): React.ReactElement {
  if (turn.role === 'user') {
    const text = turn.blocks
      .map((b) => (b.kind === 'text' ? b.text : ''))
      .join('')
      .trim();
    // 运行中插话 / 排队（含已落库但下一轮尚未开始的排队消息）
    const steerTag =
      turn.meta?.queued === true
        ? '已排队'
        : turn.meta?.pending === true && turn.meta.steer === true
          ? '插话'
          : null;
    return (
      <TurnEntrance animate={animateEntrance}>
        <UserBubble
          turn={turn}
          text={text}
          steerTag={steerTag}
          fontScale={fontScale}
          onPressUserTurn={onPressUserTurn}
          onToggleExpand={onToggleThinking}
        />
      </TurnEntrance>
    );
  }

  return (
    <TurnEntrance animate={animateEntrance}>
      <AssistantTurn
        turn={turn}
        approvals={approvals}
        onToggleThinking={onToggleThinking}
        fallbackDurationMs={fallbackDurationMs}
        expandProcess={expandProcess}
        fontScale={fontScale}
        selectionResetKey={selectionResetKey}
        previousUserTurnId={previousUserTurnId}
        previousUserText={previousUserText}
        sessionTitle={sessionTitle}
        onQuote={onQuote}
        onRegenerate={onRegenerate}
        isPlanTurn={isPlanTurn}
        planApproved={planApproved}
        planStatus={planStatus}
        onApprovePlan={onApprovePlan}
        onOpenPlanReview={onOpenPlanReview}
        isPlanExecutionTurn={isPlanExecutionTurn}
        onOpenWalkthrough={onOpenWalkthrough}
        isPastTurn={isPastTurn}
        interactiveDisabled={interactiveDisabled}
        lastStreamActivityAt={lastStreamActivityAt}
        speechSupported={speechSupported}
        speakingTurnId={speakingTurnId}
        speakingPhase={speakingPhase}
        onToggleSpeak={onToggleSpeak}
        onOpenNativePlanReview={onOpenNativePlanReview}
        onApproveNativePlan={onApproveNativePlan}
      />
    </TurnEntrance>
  );
}

function sameRelevantApprovals(
  turn: Turn,
  prevApprovals: Record<string, Approval>,
  nextApprovals: Record<string, Approval>,
): boolean {
  if (prevApprovals === nextApprovals) return true;
  for (const b of turn.blocks) {
    if (b.kind === 'approval') {
      if (prevApprovals[b.approvalId] !== nextApprovals[b.approvalId]) return false;
      const callId = b.snapshot?.callId;
      if (callId && prevApprovals[callId] !== nextApprovals[callId]) return false;
    } else if (b.kind === 'tool' && b.name === 'ask_user_question') {
      if (prevApprovals[b.id] !== nextApprovals[b.id]) return false;
    }
  }
  return true;
}

function areTurnViewPropsEqual(prev: TurnViewProps, next: TurnViewProps): boolean {
  const prevSpeakingPhase =
    prev.speakingTurnId === prev.turn.id ? (prev.speakingPhase ?? 'playing') : 'idle';
  const nextSpeakingPhase =
    next.speakingTurnId === next.turn.id ? (next.speakingPhase ?? 'playing') : 'idle';
  return (
    prev.turn === next.turn &&
    sameRelevantApprovals(prev.turn, prev.approvals, next.approvals) &&
    prev.fallbackDurationMs === next.fallbackDurationMs &&
    prev.expandProcess === next.expandProcess &&
    prev.fontScale === next.fontScale &&
    prev.selectionResetKey === next.selectionResetKey &&
    prev.previousUserTurnId === next.previousUserTurnId &&
    prev.previousUserText === next.previousUserText &&
    prev.sessionTitle === next.sessionTitle &&
    prev.isPlanTurn === next.isPlanTurn &&
    prev.planApproved === next.planApproved &&
    prev.planStatus === next.planStatus &&
    prev.isPlanExecutionTurn === next.isPlanExecutionTurn &&
    prev.speechSupported === next.speechSupported &&
    prevSpeakingPhase === nextSpeakingPhase &&
    (prev.turn.status !== 'streaming' || prev.lastStreamActivityAt === next.lastStreamActivityAt) &&
    prev.onToggleThinking === next.onToggleThinking &&
    prev.onPressUserTurn === next.onPressUserTurn &&
    prev.onQuote === next.onQuote &&
    prev.onRegenerate === next.onRegenerate &&
    prev.onApprovePlan === next.onApprovePlan &&
    prev.onOpenPlanReview === next.onOpenPlanReview &&
    prev.onOpenWalkthrough === next.onOpenWalkthrough &&
    prev.onToggleSpeak === next.onToggleSpeak &&
    prev.onOpenNativePlanReview === next.onOpenNativePlanReview &&
    prev.onApproveNativePlan === next.onApproveNativePlan
  );
}

export const TurnView = React.memo(TurnViewImpl, areTurnViewPropsEqual);

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    backgroundColor: c.bubble,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.lg,
    maxWidth: '84%',
  },
  userBubblePressed: {
    opacity: 0.75,
  },
  userTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    marginBottom: 5,
  },
  userTagSteer: { backgroundColor: c.blueSoft },
  userTagQueued: { backgroundColor: c.warnSoft },
  userTagText: { fontSize: 10, lineHeight: 14, fontWeight: '600' },
  userTagTextSteer: { color: c.blue },
  userTagTextQueued: { color: c.warn },
  userText: { color: c.text, fontSize: 14, lineHeight: 22 },
  userTextMeasureInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  userExpandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 3,
    marginTop: 6,
    paddingTop: 2,
  },
  userExpandText: {
    color: c.blue,
    fontSize: 13,
    fontWeight: '500',
  },

  assistant: { gap: 8 },
  summary: {
    paddingVertical: 8,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  summaryHead: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  summaryCheck: { color: c.ok, fontSize: 12, fontWeight: '700' },
  summaryTitle: { color: c.text, fontSize: 13, fontWeight: '600' },
  summaryDuration: { color: c.textDim, fontSize: 12 },
  summarySub: { color: c.textFaint, fontSize: 11.5, lineHeight: 16 },
  processSegmentWrap: {
    gap: 2,
  },
  processSegmentHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  processSegmentLabel: {
    color: c.text,
    fontSize: 12.5,
    fontWeight: '600',
  },
  processSegmentSub: {
    flex: 1,
    color: c.textFaint,
    fontSize: 11.5,
  },
  stepRailLine: {
    width: 1.5,
    height: 14,
    marginLeft: 10,
    marginTop: 2,
    marginBottom: 1,
    borderRadius: 1,
    backgroundColor: c.borderStrong,
    opacity: 0.85,
  },
  toolRowShell: {
    position: 'relative',
    borderRadius: radius.md,
  },
  toolRowActiveBg: {
    position: 'absolute',
    top: 0,
    right: -6,
    bottom: 0,
    left: -6,
    borderRadius: radius.md,
    backgroundColor: c.blueSoft,
  },
  calmThinkingCard: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 9,
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  calmThinkingAccent: {
    width: 2.5,
    borderRadius: 2,
    backgroundColor: c.blue,
    opacity: 0.72,
  },
  calmThinkingContent: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  calmThinkingHeading: {
    color: c.text,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  calmThinkingBody: {
    color: c.textDim,
    fontSize: 12.5,
    lineHeight: 18,
  },
  processMoreBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    marginTop: 2,
  },
  processMoreText: {
    color: c.blue,
    fontSize: 12,
    fontWeight: '600',
  },
  heartbeat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 3,
  },
  heartbeatDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: c.blue,
    opacity: 0.8,
  },
  heartbeatText: { color: c.textFaint, fontSize: 11.5, lineHeight: 16 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 4 },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  actionLabel: { color: c.textDim, fontSize: 11.5, fontWeight: '500' },

  row: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 2 },
  rowGlyph: { color: c.textFaint, fontSize: 11 },
  rowText: { color: c.textDim, fontSize: 13, flex: 1 },
  rowTextLive: { fontSize: 12, lineHeight: 16 },
  toolGroupTitle: { color: c.textDim, fontSize: 12, fontWeight: '600' },
  thinkingLabel: { color: c.textFaint, fontSize: 12, lineHeight: 16 },
  toolName: { color: c.textFaint, fontSize: 11, fontFamily: font.mono },
  rowState: { fontSize: 11 },
  stepMetricText: {
    color: c.textFaint,
    fontSize: 10.5,
    fontFamily: font.mono,
    marginRight: 2,
  },
  turnMetricsWrap: { marginTop: 2, gap: 4 },
  turnMetricsRow: { alignSelf: 'flex-start', paddingVertical: 2 },
  turnMetricsText: {
    color: c.textFaint,
    fontSize: 11,
    lineHeight: 16,
    fontFamily: font.mono,
  },
  turnMetricsCard: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.md,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  turnMetricsDetail: {
    color: c.textDim,
    fontSize: 11,
    fontFamily: font.mono,
  },
  chevron: { color: c.textFaint, fontSize: 11 },

  thinkingBox: {
    paddingVertical: 2,
  },
  thinkingSummarySlot: {
    flex: 1,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thinkingFluidThread: {
    marginLeft: 18,
    paddingLeft: 12,
    paddingVertical: 2,
    borderLeftWidth: 2,
    borderLeftColor: c.border,
  },
  thinkingFluidViewport: {
    height: THINKING_FLUID_HEIGHT,
    overflow: 'hidden',
  },
  thinkingFluidInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  thinkingBodyInner: {
    paddingTop: 6,
  },
  thinkingHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  thinkingHeaderPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 2,
  },
  thinkingCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  thinkingActive: { color: c.blue },
  liveDot: { color: c.blue, fontSize: 8, paddingHorizontal: 2 },
  thinkingBodyWrap: {
    marginLeft: 18,
    paddingLeft: 12,
    paddingBottom: 6,
    borderLeftWidth: 2,
    borderLeftColor: c.border,
  },
  thinkingScroll: {
    maxHeight: 240,
    marginLeft: 18,
    paddingLeft: 12,
    paddingBottom: 6,
    borderLeftWidth: 2,
    borderLeftColor: c.border,
  },
  thinkingBody: { color: c.textDim, fontSize: 12.5, lineHeight: 19 },
  thinkingMore: { color: c.textFaint, fontSize: 11, lineHeight: 16, paddingTop: 6 },
  toolDetailSlot: {
    paddingLeft: 18,
    paddingTop: 4,
    paddingBottom: 4,
  },
  toolDetail: {
    padding: 8,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    backgroundColor: c.bgElevated,
  },
  toolDetailScroll: {
    maxHeight: 240,
  },
  toolDetailText: { color: c.textDim, fontFamily: font.mono, fontSize: 11.5, lineHeight: 17 },
});
