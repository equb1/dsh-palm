import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../theme';

/**
 * 动态主题氛围背景层（`seaside` 碧海晴空）：
 * 放在导航页面底层 + pointerEvents="none"，低饱和浅淡海岸渐变、阳光光晕与双层柔波浪沙岸；
 * 绝不盖在消息文字或卡片上方，不影响正文可读性。
 */
export function ThemeBackdrop(): React.ReactElement | null {
  const { resolved } = useTheme();
  const waveShift = useRef(new Animated.Value(0)).current;
  const sunBreath = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (resolved !== 'seaside') return;
    waveShift.setValue(0);
    sunBreath.setValue(0);

    const waveLoop = Animated.loop(
      Animated.timing(waveShift, {
        toValue: 1,
        duration: 14000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    const sunLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(sunBreath, {
          toValue: 1,
          duration: 4200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(sunBreath, {
          toValue: 0,
          duration: 4200,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    waveLoop.start();
    sunLoop.start();
    return () => {
      waveLoop.stop();
      sunLoop.stop();
    };
  }, [resolved, sunBreath, waveShift]);

  if (resolved !== 'seaside') return null;

  const waveBackX = waveShift.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -180],
  });
  const waveFrontX = waveShift.interpolate({
    inputRange: [0, 1],
    outputRange: [-180, 0],
  });
  const sunScale = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.07],
  });

  return (
    <View pointerEvents="none" style={styles.container}>
      {/* 顶部晴空浅蓝薄雾 */}
      <Svg style={styles.sky} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="seasideSky" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#BAE6FD" stopOpacity="0.45" />
            <Stop offset="0.55" stopColor="#E0F2FE" stopOpacity="0.18" />
            <Stop offset="1" stopColor="#F3FAFE" stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#seasideSky)" />
      </Svg>

      {/* 右上角柔和日光光晕 */}
      <Animated.View style={[styles.sunWrap, { transform: [{ scale: sunScale }] }]}>
        <Svg width={220} height={220} viewBox="0 0 220 220">
          <Defs>
            <LinearGradient id="sunGlow" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#FDE68A" stopOpacity="0.42" />
              <Stop offset="1" stopColor="#BAE6FD" stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Circle cx="150" cy="70" r="88" fill="url(#sunGlow)" />
          <Circle cx="158" cy="64" r="34" fill="#FEF3C7" fillOpacity="0.34" />
        </Svg>
      </Animated.View>

      {/* 底部浪花 + 暖金沙滩（远浪 / 近浪错位慢漂，沙滩贴最底） */}
      <View style={styles.shore}>
        <Animated.View style={[styles.waveStrip, { transform: [{ translateX: waveBackX }] }]}>
          <Svg width={720} height={130} viewBox="0 0 720 130" preserveAspectRatio="none">
            <Path
              d="M0 44 Q 90 20 180 44 T 360 44 T 540 44 T 720 44 L 720 130 L 0 130 Z"
              fill="#7DD3FC"
              fillOpacity="0.16"
            />
          </Svg>
        </Animated.View>

        <Animated.View style={[styles.waveStripFront, { transform: [{ translateX: waveFrontX }] }]}>
          <Svg width={720} height={110} viewBox="0 0 720 110" preserveAspectRatio="none">
            <Path
              d="M0 42 Q 90 62 180 42 T 360 42 T 540 42 T 720 42 L 720 110 L 0 110 Z"
              fill="#38BDF8"
              fillOpacity="0.13"
            />
          </Svg>
        </Animated.View>

        <Svg style={styles.sandBar} viewBox="0 0 400 72" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="seasideSand" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#F5DEB3" stopOpacity="0.22" />
              <Stop offset="1" stopColor="#EAD0A0" stopOpacity="0.34" />
            </LinearGradient>
          </Defs>
          <Path d="M0 24 Q 140 6 280 22 T 400 18 L 400 72 L 0 72 Z" fill="url(#seasideSand)" />
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'hidden',
  },
  sky: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '46%',
  },
  sunWrap: {
    position: 'absolute',
    top: -12,
    right: -28,
  },
  shore: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 136,
    overflow: 'hidden',
  },
  waveStrip: {
    position: 'absolute',
    left: 0,
    bottom: 8,
  },
  waveStripFront: {
    position: 'absolute',
    left: 0,
    bottom: 0,
  },
  sandBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 68,
  },
});
