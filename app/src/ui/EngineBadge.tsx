import React from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';

import { motion, radius, typography, useTheme, useThemedStyles, type Theme } from './theme';
import { BrandIcon } from './components/BrandIcon';
import { CHAT_EASING, LivePulseDot, ShimmerLabel } from './chat/chatMotion';
import { CHAT_MOTION_DURATION } from './chat/chatMotionLogic';

export type EngineKind = 'light' | 'remote';

export interface EngineBadgeProps {
  kind: EngineKind | null;
  label?: string;
  switching?: boolean;
  onPress?: () => void;
}

const DEFAULT_LABEL: Record<EngineKind, string> = { light: '本机', remote: '本地运行环境' };

/**
 * 引擎角标：顶栏显示当前跑在哪套引擎上。
 * 状态/文案切换时播 180ms GPU 交叉淡入微滑，启动过渡态展示同心呼吸点与微光文案。
 */
export function EngineBadge({
  kind,
  label,
  switching = false,
  onPress,
}: EngineBadgeProps): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const text = kind ? (label ?? DEFAULT_LABEL[kind]) : '';
  const stateKey = `${kind ?? 'none'}:${switching ? '1' : '0'}:${text}`;

  const prevKeyRef = React.useRef(stateKey);
  const swapAnim = React.useRef(new Animated.Value(1)).current;
  const pressScale = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    if (prevKeyRef.current === stateKey) return;
    prevKeyRef.current = stateKey;
    swapAnim.setValue(0);
    const anim = Animated.timing(swapAnim, {
      toValue: 1,
      duration: CHAT_MOTION_DURATION.ticker,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [stateKey, swapAnim]);

  const handlePressIn = React.useCallback((): void => {
    Animated.timing(pressScale, {
      toValue: motion.press.scale,
      duration: motion.press.inMs,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    }).start();
  }, [pressScale]);

  const handlePressOut = React.useCallback((): void => {
    Animated.timing(pressScale, {
      toValue: 1,
      duration: motion.press.outMs,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    }).start();
  }, [pressScale]);

  if (!kind) return null;
  const fg = switching || kind === 'light' ? palette.blue : palette.textDim;
  const bg = switching || kind === 'light' ? palette.blueSoft : palette.glass;

  const swapOpacity = swapAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 1],
  });
  const swapY = swapAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [4, 0],
  });
  const swapScale = swapAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1],
  });

  const body = (
    <Animated.View
      style={[
        styles.badge,
        { backgroundColor: bg, transform: [{ scale: pressScale }] },
      ]}
    >
      <Animated.View
        style={[
          styles.inner,
          {
            opacity: swapOpacity,
            transform: [{ translateY: swapY }, { scale: swapScale }],
          },
        ]}
      >
        {switching ? (
          <LivePulseDot size={5} color={fg} />
        ) : (
          <BrandIcon name={kind === 'light' ? 'zap' : 'box'} size={12} color={fg} strokeWidth={1.9} />
        )}
        {switching ? (
          <ShimmerLabel active style={[styles.text, { color: fg }]}>
            {text}
          </ShimmerLabel>
        ) : (
          <Text style={[styles.text, { color: fg }]}>{text}</Text>
        )}
      </Animated.View>
    </Animated.View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`运行环境：${text}`}
      onPress={onPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
    >
      {body}
    </Pressable>
  );
}

const createStyles = (_theme: Theme) =>
  StyleSheet.create({
    badge: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      alignSelf: 'flex-start',
      overflow: 'hidden',
    },
    inner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    dot: { width: 6, height: 6, borderRadius: 3 },
    text: { ...typography.meta, fontWeight: '600' },
  });
