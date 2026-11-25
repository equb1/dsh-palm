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
  bodyInnerStyle: ViewStyle | undefined;
  onBodyLayout: (height: number) => void;
}

const CLIPPED_INNER_STYLE: ViewStyle = {
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0,
};

/**
 * 裁剪高度顺滑折叠动效：
 * - closed -> measuring -> expanding -> open -> collapsing -> closed
 * - measuring 与 expanding/collapsing 阶段使用外层 overflow:hidden + 内层 absolute，
 *   消除首帧透明度闪白与高度硬切跳动；进入 open 稳态后放开流式高度。
 */
export function useCollapsibleMotion(
  open: boolean,
  defaultMaxHeight: number,
): CollapsibleMotionState {
  const [phase, setPhase] = React.useState<CollapsiblePhase>(() => initialCollapsiblePhase(open));
  const phaseRef = React.useRef<CollapsiblePhase>(phase);
  const measuredHeightRef = React.useRef<number>(open ? Math.max(1, defaultMaxHeight) : 0);
  const heightAnim = React.useRef(new Animated.Value(open ? Math.max(1, defaultMaxHeight) : 0)).current;
  const opacityAnim = React.useRef(new Animated.Value(open ? 1 : 0.86)).current;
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
      const easing = Easing.bezier(0.22, 1, 0.36, 1);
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
          duration: Math.max(150, duration - 20),
          easing,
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
      const easing = Easing.bezier(0.22, 1, 0.36, 1);
      commitPhase('collapsing');
      const anim = Animated.parallel([
        Animated.timing(heightAnim, {
          toValue: 0,
          duration,
          easing,
          useNativeDriver: false,
        }),
        Animated.timing(opacityAnim, {
          toValue: 0.86,
          duration,
          easing,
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
      duration: 210,
      easing: Easing.bezier(0.22, 1, 0.36, 1),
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
      opacityAnim.setValue(0.86);
      commitPhase('closed');
      return;
    }

    if (nextPhase === 'measuring') {
      stopActive();
      heightAnim.setValue(0);
      opacityAnim.setValue(0.86);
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
        opacityAnim.setValue(0.86);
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

  const clipped = isCollapsibleClipped(phase);
  const bodyAnimatedStyle = clipped
    ? {
        height: heightAnim,
        opacity: opacityAnim,
        overflow: 'hidden' as const,
      }
    : undefined;

  return {
    renderBody: isCollapsibleMounted(phase),
    phase,
    chevronRotate,
    bodyAnimatedStyle,
    bodyInnerStyle: clipped ? CLIPPED_INNER_STYLE : undefined,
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
      <View style={[innerStyle, motion.bodyInnerStyle]} onLayout={handleLayout}>
        {children}
      </View>
    </Animated.View>
  );
}
