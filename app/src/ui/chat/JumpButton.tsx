import React from 'react';
import { Animated, Easing, Pressable, StyleSheet } from 'react-native';

import { BrandIcon } from '../components/BrandIcon';
import { motion, radius, useTheme, useThemedStyles, type Theme } from '../theme';

/** 回到底部：从容柔和淡入淡出；生成中仅右上角蓝点做舒缓呼吸，不再焦躁上下晃动。 */
export function JumpButton({
  visible,
  running,
  onPress,
}: {
  visible: boolean;
  running: boolean;
  onPress: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const dotBreath = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: visible ? 260 : 220,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [visible, progress]);

  React.useEffect(() => {
    if (!visible || !running) {
      dotBreath.stopAnimation();
      dotBreath.setValue(1);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(dotBreath, {
          toValue: 0.35,
          duration: 1500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(dotBreath, {
          toValue: 1,
          duration: 1500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [visible, running, dotBreath]);

  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.wrap,
        {
          opacity: progress,
          transform: [
            { translateY },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) },
          ],
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="回到底部"
        onPress={onPress}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <BrandIcon name="arrowDown" size={18} color={palette.textDim} strokeWidth={2} />
        {running ? <Animated.View style={[styles.liveDot, { opacity: dotBreath }]} /> : null}
      </Pressable>
    </Animated.View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    wrap: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: c.headerSolid,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      shadowColor: c.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 4,
    },
    button: {
      flex: 1,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: { opacity: 0.7 },
    liveDot: {
      position: 'absolute',
      top: 7,
      right: 7,
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: c.blue,
    },
  });
