import React from 'react';
import { Animated, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

import { CHAT_EASING } from './chatMotion';
import { CHAT_MOTION_DURATION } from './chatMotionLogic';
import {
  computeRevealDurationMs,
  initialCollapsiblePhase,
  isCollapsibleClipped,
  isCollapsibleMounted,
  reduceCollapsibleOpen,
  type CollapsiblePhase,
} from './collapsibleMotion';

export interface CollapsibleMotionState {
  renderBody: boolean;
  phase: CollapsiblePhase;
  chevronRotate: Animated.AnimatedInterpolation<string | number>;
  bodyAnimatedStyle: { height: Animated.Value; overflow: 'hidden' } | undefined;
  bodyInnerStyle:
    | {
        position?: 'absolute';
        top?: number;
        left?: number;
        right?: number;
        opacity: Animated.AnimatedInterpolation<number>;
        transform: Array<{ translateY: Animated.AnimatedInterpolation<number> }>;
      }
    | undefined;
  onBodyLayout: (height: number) => void;
}

const CollapsibleStaticChildren = React.memo(function CollapsibleStaticChildren({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return <>{children}</>;
});

/**
 * 裁剪高度顺滑折叠动效 v2（对标 Antigravity / Claude 零闪烁展开体验）：
 * - 状态机：closed -> measuring -> expanding -> open -> collapsing -> closed
 * - 外层仅做 height 裁剪（JS driver），内层独立做 opacity + translateY（全 GPU native driver），
 *   彻底移除完成帧切换 renderToHardwareTextureAndroid 引起的 Android Fabric 1 帧闪烁；
 * - 实时监听 heightAnim 当前像素值，展开/收起中途反向点击无缝平滑接续，不跳回起点。
 */
export function useCollapsibleMotion(
  open: boolean,
  defaultMaxHeight: number,
): CollapsibleMotionState {
  const [phase, setPhase] = React.useState<CollapsiblePhase>(() => initialCollapsiblePhase(open));
  const phaseRef = React.useRef<CollapsiblePhase>(phase);
  const measuredHeightRef = React.useRef<number>(open ? Math.max(1, defaultMaxHeight) : 0);
  const currentHeightRef = React.useRef<number>(open ? Math.max(1, defaultMaxHeight) : 0);
  const heightAnim = React.useRef(new Animated.Value(open ? Math.max(1, defaultMaxHeight) : 0)).current;
  const revealAnim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const chevronAnim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const heightJobRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const revealJobRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const prevOpenRef = React.useRef(open);

  React.useEffect(() => {
    if (phase === 'closed' || phase === 'open') return;
    const id = heightAnim.addListener(({ value }) => {
      currentHeightRef.current = value;
    });
    return () => heightAnim.removeListener(id);
  }, [heightAnim, phase]);

  const commitPhase = React.useCallback((next: CollapsiblePhase): void => {
    phaseRef.current = next;
    setPhase((prev) => (prev === next ? prev : next));
  }, []);

  const stopActive = React.useCallback((): void => {
    if (heightJobRef.current) {
      heightJobRef.current.stop();
      heightJobRef.current = null;
    }
    if (revealJobRef.current) {
      revealJobRef.current.stop();
      revealJobRef.current = null;
    }
  }, []);

  const startExpand = React.useCallback(
    (targetHeight: number): void => {
      stopActive();
      const safeHeight = Math.max(1, targetHeight);
      const remaining = Math.max(1, safeHeight - currentHeightRef.current);
      const duration = computeRevealDurationMs(remaining, 'expand');
      commitPhase('expanding');

      const hJob = Animated.timing(heightAnim, {
        toValue: safeHeight,
        duration,
        easing: CHAT_EASING.enter,
        useNativeDriver: false,
      });
      // 对标 dsh-Go ExpandReveal：展开时前 20% 先让出空间，后 80% 柔润淡入
      const fadeDelay = Math.round(duration * 0.2);
      const rJob = Animated.timing(revealAnim, {
        toValue: 1,
        delay: fadeDelay,
        duration: Math.max(120, duration - fadeDelay),
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      heightJobRef.current = hJob;
      revealJobRef.current = rJob;

      rJob.start();
      hJob.start(({ finished }) => {
        if (heightJobRef.current === hJob) heightJobRef.current = null;
        if (finished && phaseRef.current === 'expanding') {
          currentHeightRef.current = safeHeight;
          commitPhase('open');
        }
      });
    },
    [commitPhase, heightAnim, revealAnim, stopActive],
  );

  const startCollapse = React.useCallback(
    (fromHeight: number): void => {
      stopActive();
      const liveHeight =
        phaseRef.current === 'open'
          ? Math.max(1, fromHeight)
          : Math.max(1, currentHeightRef.current || fromHeight);
      heightAnim.setValue(liveHeight);
      if (phaseRef.current === 'open') {
        revealAnim.setValue(1);
      }
      const duration = computeRevealDurationMs(liveHeight, 'collapse');
      commitPhase('collapsing');

      const hJob = Animated.timing(heightAnim, {
        toValue: 0,
        duration,
        easing: CHAT_EASING.exit,
        useNativeDriver: false,
      });
      // 对标 dsh-Go ExpandReveal：收起时前 65% 先把内容淡藏，再平稳收拢高度
      const rJob = Animated.timing(revealAnim, {
        toValue: 0,
        duration: Math.max(110, Math.round(duration * 0.65)),
        easing: CHAT_EASING.exit,
        useNativeDriver: true,
      });
      heightJobRef.current = hJob;
      revealJobRef.current = rJob;

      rJob.start();
      hJob.start(({ finished }) => {
        if (heightJobRef.current === hJob) heightJobRef.current = null;
        if (finished && phaseRef.current === 'collapsing') {
          currentHeightRef.current = 0;
          commitPhase('closed');
        }
      });
    },
    [commitPhase, heightAnim, revealAnim, stopActive],
  );

  React.useEffect(() => {
    // 挂载首帧若状态未变化，绝不空跑 Animated.timing(chevronAnim)，避免展开长列表时并发几十个无意义动画
    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;

    Animated.timing(chevronAnim, {
      toValue: open ? 1 : 0,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    }).start();

    const prevPhase = phaseRef.current;
    const knownHeight =
      measuredHeightRef.current > 0 ? measuredHeightRef.current : defaultMaxHeight;
    const nextPhase = reduceCollapsibleOpen(prevPhase, open, knownHeight);

    if (nextPhase === 'closed') {
      stopActive();
      heightAnim.setValue(0);
      currentHeightRef.current = 0;
      revealAnim.setValue(0);
      commitPhase('closed');
      return;
    }

    if (nextPhase === 'measuring') {
      stopActive();
      heightAnim.setValue(0);
      currentHeightRef.current = 0;
      revealAnim.setValue(0);
      commitPhase('measuring');
      return;
    }

    if (nextPhase === 'expanding') {
      startExpand(knownHeight);
      return;
    }

    if (nextPhase === 'collapsing') {
      startCollapse(knownHeight);
    }
  }, [
    chevronAnim,
    commitPhase,
    defaultMaxHeight,
    heightAnim,
    open,
    revealAnim,
    startCollapse,
    startExpand,
    stopActive,
  ]);

  React.useEffect(() => {
    return () => {
      stopActive();
    };
  }, [stopActive]);

  const onBodyLayout = React.useCallback(
    (height: number): void => {
      if (height <= 0) return;
      measuredHeightRef.current = height;
      if (phaseRef.current === 'open') {
        currentHeightRef.current = height;
      } else if (phaseRef.current === 'measuring') {
        heightAnim.setValue(0);
        currentHeightRef.current = 0;
        revealAnim.setValue(0);
        startExpand(height);
      }
    },
    [heightAnim, revealAnim, startExpand],
  );

  const chevronRotate = React.useMemo(
    () =>
      chevronAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ['-90deg', '90deg'],
      }),
    [chevronAnim],
  );

  const innerOpacity = React.useMemo(
    () =>
      revealAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [0.01, 1],
      }),
    [revealAnim],
  );

  const slideY = React.useMemo(
    () =>
      revealAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [-4, 0],
      }),
    [revealAnim],
  );

  const clipped = isCollapsibleClipped(phase);
  const bodyAnimatedStyle = clipped
    ? {
        height: heightAnim,
        overflow: 'hidden' as const,
      }
    : undefined;
  const bodyInnerStyle = clipped
    ? {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        right: 0,
        opacity: innerOpacity,
        transform: [{ translateY: slideY }],
      }
    : undefined;

  return {
    renderBody: isCollapsibleMounted(phase),
    phase,
    chevronRotate,
    bodyAnimatedStyle,
    bodyInnerStyle,
    onBodyLayout,
  };
}

export function CollapsibleReveal({
  motion,
  containerStyle,
  innerStyle,
  children,
}: {
  motion: CollapsibleMotionState;
  containerStyle?: StyleProp<ViewStyle>;
  innerStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.ReactElement | null {
  if (!motion.renderBody) return null;
  const handleLayout = (e: LayoutChangeEvent): void => {
    motion.onBodyLayout(e.nativeEvent.layout.height);
  };
  return (
    <Animated.View style={[containerStyle, motion.bodyAnimatedStyle]}>
      <Animated.View
        collapsable={false}
        style={[innerStyle, motion.bodyInnerStyle]}
        onLayout={handleLayout}
      >
        <CollapsibleStaticChildren>{children}</CollapsibleStaticChildren>
      </Animated.View>
    </Animated.View>
  );
}
