import React from 'react';
import { Animated, Pressable, StyleSheet, Text } from 'react-native';

import { motion, radius, typography, useTheme, useThemedStyles, type Theme } from './theme';
import { BrandIcon } from './components/BrandIcon';

export type EngineKind = 'light' | 'remote';

export interface EngineBadgeProps {
  kind: EngineKind | null;
  label?: string;
  onPress?: () => void;
}

const DEFAULT_LABEL: Record<EngineKind, string> = { light: '快速模式', remote: '完整模式' };

/**
 * 引擎角标：顶栏显示当前跑在哪套引擎上。
 * 切换模式时执行克制的 260ms 淡入微缩放过渡，消除 0ms 硬跳感。
 */
export function EngineBadge({ kind, label, onPress }: EngineBadgeProps): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const transition = React.useRef(new Animated.Value(1)).current;
  const sig = `${kind ?? ''}:${label ?? ''}`;
  const prevSigRef = React.useRef(sig);

  React.useEffect(() => {
    if (prevSigRef.current === sig) return;
    prevSigRef.current = sig;
    transition.stopAnimation();
    transition.setValue(0);
    const anim = Animated.timing(transition, {
      toValue: 1,
      duration: 260,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [sig, transition]);

  if (!kind) return null;
  const text = label ?? DEFAULT_LABEL[kind];
  const fg = kind === 'light' ? palette.blue : palette.textDim;
  const bg = kind === 'light' ? palette.blueSoft : palette.glass;

  const body = (
    <Animated.View
      style={[
        styles.badge,
        {
          backgroundColor: bg,
          opacity: transition.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
          transform: [
            { scale: transition.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
          ],
        },
      ]}
    >
      <BrandIcon name={kind === 'light' ? 'zap' : 'box'} size={12} color={fg} strokeWidth={1.9} />
      <Text style={[styles.text, { color: fg }]}>{text}</Text>
    </Animated.View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`引擎：${text}`}
      onPress={onPress}
      style={({ pressed }) => [pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
}

const createStyles = (_theme: Theme) =>
  StyleSheet.create({
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      alignSelf: 'flex-start',
    },
    dot: { width: 6, height: 6, borderRadius: 3 },
    text: { ...typography.meta, fontWeight: '600' },
    pressed: { opacity: 0.75 },
  });
