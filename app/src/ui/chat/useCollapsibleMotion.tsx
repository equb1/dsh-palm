import React from 'react';
import { Animated, Easing, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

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
  bodyAnimatedStyle: { height: Animated.Value; opacity: Animated.Value; overflow: 'hidden' } | undefined;
  bodyInnerStyle:
    | {
        position: 'absolute';
        top: number;
        left: number;
        right: number;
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
 * 裁剪高度顺滑折叠动效：
 * - closed -> measuring -> expanding -> open -> collapsing -> closed
 * - measuring 与 expanding/collapsing 阶段使用外层 overflow:hidden + 内层 absolute + GPU 硬件图层缓存，
 *   配合轻微纵向下探位移动画与零子组件重渲染，消除工具调用/思考展开的卡顿与尾帧跳变。
 */
export function useCollapsibleMotion(
  open: boolean,
  defaultMaxHeight: number,
): CollapsibleMotionState {
  const [phase, setPhase] = React.useState<CollapsiblePhase>(() => initialCollapsiblePhase(open));
  const phaseRef = React.useRef<CollapsiblePhase>(phase);
  const measuredHeightRef = React.useRef<number>(open ? Math.max(1, defaultMaxHeight) : 0);
  const heightAnim = React.useRef(new Animated.Value(open ? Math.max(1, defaultMaxHeight) : 0)).current;
  const opacityAnim = React.useRef(new Animated.Value(open ? 1 : 0.2)).current;
  const chevronAnim = React.useRef(new Animated.Value(open ? 1 : 0)).current;
  const activeAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const prevOpenRef = React.useRef(open);

  const commitPhase = React.useCallback((next: CollapsiblePhase): void => {
    phaseRef.current = next;
    setPhase((prev) => (prev === next ? prev : next));
  }, []);

  const stopActive = React.useCallback((): void => {
    if (activeAnimRef.current) {
      activeAnimRef.current.stop();
      activeAnimRef.current = null;
    }
  }, []);

  const startExpand = React.useCallback(
    (targetHeight: number): void => {
      stopActive();
      const safeHeight = Math.max(1, targetHeight);
      const duration = computeRevealDurationMs(safeHeight, 'expand');
      const easing = Easing.bezier(0.22, 0.72, 0.25, 1);
      commitPhase('expanding');
      const anim = Animated.parallel([
        Animated.timing(heightAnim, {
          toValue: safeHeight,
          duration,
          easing,
          useNativeDriver: false,
        }),
        Animated.timing(opacityAnim, {
          toValue: 1,
          duration: Math.max(140, Math.round(duration * 0.85)),
          easing: Easing.out(Easing.quad),
          useNativeDriver: false,
        }),
      ]);
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (activeAnimRef.current === anim) activeAnimRef.current = null;
        if (finished && phaseRef.current === 'expanding') {
          commitPhase('open');
        }
      });
    },
    [commitPhase, heightAnim, opacityAnim, stopActive],
  );

  const startCollapse = React.useCallback(
    (fromHeight: number): void => {
      stopActive();
      const safeHeight = Math.max(1, fromHeight);
      if (phaseRef.current === 'open') {
        heightAnim.setValue(safeHeight);
        opacityAnim.setValue(1);
      }
      const duration = computeRevealDurationMs(safeHeight, 'collapse');
      const easing = Easing.bezier(0.28, 0.1, 0.25, 1);
      commitPhase('collapsing');
      const anim = Animated.parallel([
        Animated.timing(heightAnim, {
          toValue: 0,
          duration,
          easing,
          useNativeDriver: false,
        }),
        Animated.timing(opacityAnim, {
          toValue: 0.2,
          duration: Math.max(130, Math.round(duration * 0.9)),
          easing: Easing.in(Easing.quad),
          useNativeDriver: false,
        }),
      ]);
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (activeAnimRef.current === anim) activeAnimRef.current = null;
        if (finished && phaseRef.current === 'collapsing') {
          commitPhase('closed');
        }
      });
    },
    [commitPhase, heightAnim, opacityAnim, stopActive],
  );

  React.useEffect(() => {
    Animated.timing(chevronAnim, {
      toValue: open ? 1 : 0,
      duration: 200,
      easing: Easing.bezier(0.22, 0.72, 0.25, 1),
      useNativeDriver: true,
    }).start();

    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;

    const prevPhase = phaseRef.current;
    const knownHeight =
      measuredHeightRef.current > 0 ? measuredHeightRef.current : defaultMaxHeight;
    const nextPhase = reduceCollapsibleOpen(prevPhase, open, knownHeight);

    if (nextPhase === 'closed') {
      stopActive();
      heightAnim.setValue(0);
      opacityAnim.setValue(0.2);
      commitPhase('closed');
      return;
    }

    if (nextPhase === 'measuring') {
      stopActive();
      heightAnim.setValue(0);
      opacityAnim.setValue(0.2);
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
    opacityAnim,
    open,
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
      if (phaseRef.current === 'measuring') {
        heightAnim.setValue(0);
        opacityAnim.setValue(0.2);
        startExpand(height);
      }
    },
    [heightAnim, opacityAnim, startExpand],
  );

  const chevronRotate = React.useMemo(
    () =>
      chevronAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ['-90deg', '90deg'],
      }),
    [chevronAnim],
  );

  const slideY = React.useMemo(
    () =>
      opacityAnim.interpolate({
        inputRange: [0.2, 1],
        outputRange: [-6, 0],
      }),
    [opacityAnim],
  );

  const clipped = isCollapsibleClipped(phase);
  const bodyAnimatedStyle = clipped
    ? {
        height: heightAnim,
        opacity: opacityAnim,
        overflow: 'hidden' as const,
      }
    : undefined;
  const bodyInnerStyle = clipped
    ? {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        right: 0,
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
  const clipped = isCollapsibleClipped(motion.phase);
  const handleLayout = (e: LayoutChangeEvent): void => {
    motion.onBodyLayout(e.nativeEvent.layout.height);
  };
  return (
    <Animated.View style={[containerStyle, motion.bodyAnimatedStyle]}>
      <Animated.View
        collapsable={false}
        renderToHardwareTextureAndroid={clipped}
        style={[innerStyle, motion.bodyInnerStyle]}
        onLayout={handleLayout}
      >
        <CollapsibleStaticChildren>{children}</CollapsibleStaticChildren>
      </Animated.View>
    </Animated.View>
  );
}
