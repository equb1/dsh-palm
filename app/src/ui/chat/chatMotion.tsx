import React from 'react';
import {
  Animated,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { motion, useTheme } from '../theme';
import { CHAT_MOTION_DURATION, computeCardEntranceDurationMs } from './chatMotionLogic';

export const CHAT_EASING = {
  enter: motion.easing.fluid,
  exit: motion.easing.standard,
  pulse: motion.easing.emphasis,
} as const;

/**
 * 统一有机呼吸圆点（同心微涟漪）：
 * 供思考中、运行中工具、底部流式心跳与顶栏引擎切换共用同一套节奏，全 GPU 驱动。
 */
export const LivePulseDot = React.memo(function LivePulseDot({
  color,
  size = 6,
  ripple = true,
  style,
}: {
  color?: string;
  size?: number;
  ripple?: boolean;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
  const { palette } = useTheme();
  const resolvedColor = color ?? palette.blue;
  const pulse = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: CHAT_MOTION_DURATION.pulseHalf,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: CHAT_MOTION_DURATION.pulseHalf,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const coreOpacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.52, 1],
  });
  const coreScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.88, 1.08],
  });
  const ringScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 2.05],
  });
  const ringOpacity = pulse.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.34, 0.14, 0],
  });

  const boxSize = Math.max(size * 2, size + 6);
  return (
    <View
      style={[
        styles.pulseWrap,
        { width: boxSize, height: boxSize },
        style,
      ]}
      pointerEvents="none"
    >
      {ripple ? (
        <Animated.View
          style={{
            position: 'absolute',
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: resolvedColor,
            opacity: ringOpacity,
            transform: [{ scale: ringScale }],
          }}
        />
      ) : null}
      <Animated.View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: resolvedColor,
          opacity: coreOpacity,
          transform: [{ scale: coreScale }],
        }}
      />
    </View>
  );
});

/**
 * Codex / Antigravity 风格克制文字微光律动：
 * 活跃态时以舒缓正弦呼吸明暗，非活跃态平滑收敛到 1.0，零布局抖动。
 */
export const ShimmerLabel = React.memo(function ShimmerLabel({
  children,
  active,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  active: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}): React.ReactElement {
  const opacity = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    if (!active) {
      const settle = Animated.timing(opacity, {
        toValue: 1,
        duration: CHAT_MOTION_DURATION.micro,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      settle.start();
      return () => settle.stop();
    }
    const half = Math.round(CHAT_MOTION_DURATION.shimmerCycle / 2);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.56,
          duration: half,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: half,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, opacity]);

  return (
    <Animated.Text numberOfLines={numberOfLines} style={[style, { opacity }]}>
      {children}
    </Animated.Text>
  );
});

let activeCadenceOwner = 0;
let cadenceSeq = 0;

/**
 * Codex / dsh-Go 节拍思考标签（600ms 首扫 → 1000ms 柔和明暗波 → 每 4000ms 一次）：
 * 其余 3 秒安静驻留不重绘；同屏仅最新活跃的思考行执行扫光，克制不抢正文注意力。
 */
export const ThinkingCadenceLabel = React.memo(function ThinkingCadenceLabel({
  children,
  active,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  active: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}): React.ReactElement {
  const ownerIdRef = React.useRef<number>(0);
  if (ownerIdRef.current === 0) {
    cadenceSeq += 1;
    ownerIdRef.current = cadenceSeq;
  }
  const opacity = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    const id = ownerIdRef.current;
    if (!active) {
      if (activeCadenceOwner === id) activeCadenceOwner = 0;
      opacity.stopAnimation();
      Animated.timing(opacity, {
        toValue: 1,
        duration: CHAT_MOTION_DURATION.micro,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      }).start();
      return;
    }

    let cancelled = false;
    let intervalTimer: ReturnType<typeof setInterval> | null = null;
    let sweepAnim: Animated.CompositeAnimation | null = null;

    const playSweep = (): void => {
      if (cancelled) return;
      if (activeCadenceOwner === 0) activeCadenceOwner = id;
      if (activeCadenceOwner !== id) return;
      sweepAnim?.stop();
      opacity.setValue(1);
      sweepAnim = Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.48,
          duration: 500,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 500,
          easing: CHAT_EASING.pulse,
          useNativeDriver: true,
        }),
      ]);
      sweepAnim.start();
    };

    const leadTimer = setTimeout(() => {
      if (cancelled) return;
      activeCadenceOwner = id;
      playSweep();
      intervalTimer = setInterval(playSweep, 4000);
    }, 600);

    return () => {
      cancelled = true;
      clearTimeout(leadTimer);
      if (intervalTimer) clearInterval(intervalTimer);
      sweepAnim?.stop();
      opacity.setValue(1);
      if (activeCadenceOwner === id) activeCadenceOwner = 0;
    };
  }, [active, opacity]);

  return (
    <Animated.Text numberOfLines={numberOfLines} style={[style, { opacity }]}>
      {children}
    </Animated.Text>
  );
});

/**
 * 流式步骤行轻柔入场（ThinkingRow / ToolRow 共用）：
 * 仅对实时流式新追加的步骤行播放 180ms GPU 淡入 + 5px 轻柔上浮，支持 30ms 错峰接棒；
 * 历史记录与进入会话时已存在的步骤零动画直出，彻底消除思考→工具之间的生硬跳切。
 */
export const StreamStepEntrance = React.memo(function StreamStepEntrance({
  animate,
  delayMs = 0,
  children,
}: {
  animate: boolean;
  delayMs?: number;
  children: React.ReactElement;
}): React.ReactElement {
  const shouldPlay = React.useRef(Boolean(animate)).current;
  const delayRef = React.useRef(Math.max(0, delayMs)).current;
  const progress = React.useRef(new Animated.Value(shouldPlay ? 0 : 1)).current;

  React.useEffect(() => {
    if (!shouldPlay) return;
    const anim = Animated.timing(progress, {
      toValue: 1,
      delay: delayRef,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [delayRef, progress, shouldPlay]);

  if (!shouldPlay) return children;

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [5, 0],
  });

  return (
    <Animated.View style={{ opacity: progress, transform: [{ translateY }] }}>
      {children}
    </Animated.View>
  );
});

/**
 * 动作卡统一平滑入场（ApprovalCardSlot / PlanCard / CapabilityCard 共用）：
 * 参考 dsh-Go StreamFadeIn：实时新卡先离流测量真实高度，再将外层高度从 0 平滑撑开到全高，
 * 同时错峰 35ms 叠加 GPU 淡入 + 10px 轻柔上浮 + 微缩放（0.988 -> 1），
 * 让贴底跟随时上方内容自然上移而不是第 0 帧整列硬跳；历史记录零动画直出。
 * 保持外层/内层节点拓扑稳定，收尾切回自然流时不卸载子树（不丢失表单/审批状态）。
 */
export const CardEntrance = React.memo(function CardEntrance({
  animate,
  onEntranceStart,
  children,
}: {
  animate: boolean;
  onEntranceStart?: () => void;
  children: React.ReactElement;
}): React.ReactElement {
  const shouldPlay = React.useRef(Boolean(animate)).current;
  const [phase, setPhase] = React.useState<'measuring' | 'entering' | 'idle'>(
    shouldPlay ? 'measuring' : 'idle',
  );
  const heightAnim = React.useRef(new Animated.Value(0)).current;
  const revealAnim = React.useRef(new Animated.Value(shouldPlay ? 0 : 1)).current;
  const startedRef = React.useRef(!shouldPlay);
  const activeAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const onEntranceStartRef = React.useRef(onEntranceStart);
  onEntranceStartRef.current = onEntranceStart;

  React.useEffect(() => {
    if (!shouldPlay) return;
    const guard = setTimeout(() => {
      if (startedRef.current) return;
      startedRef.current = true;
      revealAnim.setValue(1);
      setPhase('idle');
    }, 420);
    return () => {
      clearTimeout(guard);
      activeAnimRef.current?.stop();
    };
  }, [revealAnim, shouldPlay]);

  const handleMeasureLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const h = e.nativeEvent.layout.height;
      if (startedRef.current || h <= 0) return;
      startedRef.current = true;
      const duration = computeCardEntranceDurationMs(h);
      onEntranceStartRef.current?.();
      setPhase('entering');

      const anim = Animated.parallel([
        Animated.timing(heightAnim, {
          toValue: h,
          duration,
          easing: CHAT_EASING.enter,
          useNativeDriver: false,
        }),
        Animated.sequence([
          Animated.delay(35),
          Animated.timing(revealAnim, {
            toValue: 1,
            duration: Math.max(180, duration - 35),
            easing: CHAT_EASING.enter,
            useNativeDriver: true,
          }),
        ]),
      ]);
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (activeAnimRef.current === anim) activeAnimRef.current = null;
        if (finished) {
          revealAnim.setValue(1);
          setPhase('idle');
        }
      });
    },
    [heightAnim, revealAnim],
  );

  if (!shouldPlay) return children;

  const translateY = revealAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [10, 0],
  });
  const scale = revealAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.988, 1],
  });

  const isClipped = phase !== 'idle';
  return (
    <Animated.View
      style={
        isClipped
          ? { height: heightAnim, overflow: 'hidden' }
          : undefined
      }
    >
      <Animated.View
        onLayout={phase === 'measuring' ? handleMeasureLayout : undefined}
        style={[
          isClipped && styles.animatingInner,
          phase === 'measuring' && styles.measuringHidden,
          phase === 'entering' && {
            opacity: revealAnim,
            transform: [{ translateY }, { scale }],
          },
        ]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
});

/**
 * 顶栏/底栏横幅平滑滑展容器（引擎切换进度条、只读横幅、计划模式条、报错卡）：
 * 出现时平滑撑开高度 + GPU 淡入下沉，消失时平滑收拢再卸载，避免把 FlatList 猛推 56px。
 */
export function AnimatedBannerSlot({
  visible,
  direction = 'top',
  children,
}: {
  visible: boolean;
  direction?: 'top' | 'bottom';
  children: React.ReactNode;
}): React.ReactElement | null {
  const [mounted, setMounted] = React.useState(visible);
  const [animating, setAnimating] = React.useState(false);
  const measuredHeightRef = React.useRef(0);
  const currentHeightRef = React.useRef(0);
  const heightAnim = React.useRef(new Animated.Value(0)).current;
  const revealAnim = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const waitingMeasureRef = React.useRef(false);
  const prevVisibleRef = React.useRef(visible);

  React.useEffect(() => {
    const id = heightAnim.addListener(({ value }) => {
      currentHeightRef.current = value;
    });
    return () => heightAnim.removeListener(id);
  }, [heightAnim]);

  const runEnter = React.useCallback(
    (targetHeight: number): void => {
      const safe = Math.max(1, targetHeight);
      waitingMeasureRef.current = false;
      setAnimating(true);
      Animated.timing(heightAnim, {
        toValue: safe,
        duration: CHAT_MOTION_DURATION.banner,
        easing: CHAT_EASING.enter,
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished && prevVisibleRef.current) {
          setAnimating(false);
        }
      });
      Animated.timing(revealAnim, {
        toValue: 1,
        duration: CHAT_MOTION_DURATION.banner,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      }).start();
    },
    [heightAnim, revealAnim],
  );

  const runExit = React.useCallback((): void => {
    const startH = currentHeightRef.current > 0 ? currentHeightRef.current : measuredHeightRef.current;
    if (startH <= 0) {
      setAnimating(false);
      setMounted(false);
      return;
    }
    heightAnim.setValue(startH);
    setAnimating(true);
    Animated.timing(heightAnim, {
      toValue: 0,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.exit,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished && !prevVisibleRef.current) {
        setAnimating(false);
        setMounted(false);
      }
    });
    Animated.timing(revealAnim, {
      toValue: 0,
      duration: Math.round(CHAT_MOTION_DURATION.ticker * 0.85),
      easing: CHAT_EASING.exit,
      useNativeDriver: true,
    }).start();
  }, [heightAnim, revealAnim]);

  React.useEffect(() => {
    if (prevVisibleRef.current === visible) return;
    prevVisibleRef.current = visible;

    if (visible) {
      if (measuredHeightRef.current > 0 && mounted) {
        runEnter(measuredHeightRef.current);
      } else {
        waitingMeasureRef.current = true;
        heightAnim.setValue(0);
        revealAnim.setValue(0);
        setAnimating(true);
        setMounted(true);
      }
    } else {
      waitingMeasureRef.current = false;
      runExit();
    }
  }, [heightAnim, mounted, revealAnim, runEnter, runExit, visible]);

  const handleLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const h = e.nativeEvent.layout.height;
      if (h <= 0) return;
      measuredHeightRef.current = h;
      if (waitingMeasureRef.current && prevVisibleRef.current) {
        heightAnim.setValue(0);
        revealAnim.setValue(0);
        runEnter(h);
      } else if (!animating && prevVisibleRef.current) {
        currentHeightRef.current = h;
      }
    },
    [animating, heightAnim, revealAnim, runEnter],
  );

  if (!mounted) return null;

  const translateY = revealAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [direction === 'top' ? -6 : 6, 0],
  });

  const isMeasuring = waitingMeasureRef.current;

  return (
    <Animated.View
      style={
        animating
          ? {
              height: heightAnim,
              overflow: 'hidden',
            }
          : undefined
      }
    >
      <Animated.View
        onLayout={handleLayout}
        style={[
          isMeasuring && styles.measuringInner,
          animating && !isMeasuring && styles.animatingInner,
          {
            opacity: revealAnim,
            transform: [{ translateY }],
          },
        ]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pulseWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  measuringInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  measuringHidden: {
    opacity: 0,
  },
  animatingInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
});
