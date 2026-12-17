import React from 'react';
import {
  Animated,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { CollapsibleReveal, useCollapsibleMotion } from '../chat/useCollapsibleMotion';
import { motion } from '../theme';
import { BrandIcon, type BrandIconName } from './BrandIcon';

/**
 * 轻量浮层 / 提示条进退场保活容器：
 * - 入场采用 `motion.spring.snappy`（opacity + 轻微位移 + 可选缩放）；
 * - 退场采用 `motion.duration.exit` + `motion.easing.exit`，并保留最后一份渲染内容直到动画完成再卸载；
 * - 彻底消灭 Toast、CommandPalette、提示横幅、行菜单等 0ms 瞬灭问题。
 */
export function FadeSlidePresence({
  visible,
  direction = 'up',
  distance = 10,
  scaleFrom = 1,
  style,
  pointerEvents,
  children,
}: {
  visible: boolean;
  /** 进场移动方向：'up' 从下往上浮入，'down' 从上往下滑入，'none' 纯淡入 */
  direction?: 'up' | 'down' | 'none';
  distance?: number;
  scaleFrom?: number;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
  children: React.ReactNode;
}): React.ReactElement | null {
  const [mounted, setMounted] = React.useState(visible);
  const mountedRef = React.useRef(mounted);
  mountedRef.current = mounted;
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const cachedRef = React.useRef<React.ReactNode>(children);

  if (visible && children != null) {
    cachedRef.current = children;
  }

  React.useEffect(() => {
    if (visible) {
      setMounted(true);
      animRef.current?.stop();
      progress.setValue(0);
      const frame = requestAnimationFrame(() => {
        animRef.current = Animated.spring(progress, {
          toValue: 1,
          ...motion.spring.snappy,
          restDisplacementThreshold: 0.004,
          restSpeedThreshold: 0.05,
          useNativeDriver: true,
        });
        animRef.current.start();
      });
      return () => {
        cancelAnimationFrame(frame);
        animRef.current?.stop();
      };
    }
    if (!mountedRef.current) return;
    animRef.current?.stop();
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      animRef.current = null;
      setMounted(false);
    };
    animRef.current = Animated.timing(progress, {
      toValue: 0,
      duration: motion.duration.exit,
      easing: motion.easing.exit,
      useNativeDriver: true,
    });
    animRef.current.start(({ finished }) => {
      if (finished) finish();
    });
    const watchdog = setTimeout(finish, motion.duration.exit + 80);
    return () => {
      clearTimeout(watchdog);
      animRef.current?.stop();
    };
  }, [visible, progress]);

  if (!mounted) return null;

  const startY = direction === 'up' ? distance : direction === 'down' ? -distance : 0;
  const transforms: Array<Record<string, unknown>> = [];
  if (startY !== 0) {
    transforms.push({
      translateY: progress.interpolate({
        inputRange: [0, 1],
        outputRange: [startY, 0],
      }),
    });
  }
  if (scaleFrom !== 1) {
    transforms.push({
      scale: progress.interpolate({
        inputRange: [0, 1],
        outputRange: [scaleFrom, 1],
      }),
    });
  }

  return (
    <Animated.View
      pointerEvents={visible ? pointerEvents : 'none'}
      style={[
        style,
        {
          opacity: progress,
          ...(transforms.length > 0
            ? { transform: transforms as unknown as ViewStyle['transform'] }
            : null),
        },
      ]}
    >
      {visible ? children : cachedRef.current}
    </Animated.View>
  );
}

/**
 * Tab / 二级子视图轻量切换过渡：
 * 当 `tabKey` 变化时以 160ms `motion.easing.fluid` 淡入 + 轻微横向/纵向位移，告别 0ms 硬切。
 */
export function AnimatedTabContent({
  tabKey,
  axis = 'x',
  offset = 10,
  style,
  children,
}: {
  tabKey: string | number;
  axis?: 'x' | 'y';
  offset?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.ReactElement {
  const anim = React.useRef(new Animated.Value(1)).current;
  const prevKeyRef = React.useRef(tabKey);

  React.useEffect(() => {
    if (prevKeyRef.current === tabKey) return;
    prevKeyRef.current = tabKey;
    anim.stopAnimation();
    anim.setValue(0);
    const job = Animated.timing(anim, {
      toValue: 1,
      duration: motion.duration.fast,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    job.start();
    return () => job.stop();
  }, [tabKey, anim]);

  const transform =
    axis === 'x'
      ? [
          {
            translateX: anim.interpolate({
              inputRange: [0, 1],
              outputRange: [offset, 0],
            }),
          },
        ]
      : [
          {
            translateY: anim.interpolate({
              inputRange: [0, 1],
              outputRange: [offset, 0],
            }),
          },
        ];

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: anim.interpolate({
            inputRange: [0, 1],
            outputRange: [0.18, 1],
          }),
          transform,
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/**
 * 统一零卡顿折叠展开容器（复用经聊天页验证的 `CollapsibleReveal` 状态机）。
 */
export function SmoothCollapse({
  open,
  defaultMaxHeight = 320,
  style,
  children,
}: {
  open: boolean;
  defaultMaxHeight?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.ReactElement | null {
  const m = useCollapsibleMotion(open, defaultMaxHeight);
  return (
    <CollapsibleReveal motion={m} containerStyle={style}>
      {children}
    </CollapsibleReveal>
  );
}

/**
 * 统一平滑旋转指示箭头（默认从向右/向下平滑旋转到展开态）。
 */
export function AnimatedChevron({
  open,
  icon = 'chevronDown',
  size = 15,
  color,
  closedDeg = '0deg',
  openDeg = '180deg',
}: {
  open: boolean;
  icon?: BrandIconName;
  size?: number;
  color: string;
  closedDeg?: string;
  openDeg?: string;
}): React.ReactElement {
  const anim = React.useRef(new Animated.Value(open ? 1 : 0)).current;

  React.useEffect(() => {
    const job = Animated.timing(anim, {
      toValue: open ? 1 : 0,
      duration: motion.duration.micro,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    job.start();
    return () => job.stop();
  }, [open, anim]);

  const rotate = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [closedDeg, openDeg],
  });

  return (
    <View style={{ alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={{ transform: [{ rotate }] }}>
        <BrandIcon name={icon} size={size} color={color} />
      </Animated.View>
    </View>
  );
}
