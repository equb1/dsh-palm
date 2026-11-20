import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Easing, StyleSheet, View } from 'react-native';
import Svg, { Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../theme';
import { seasideShaderAvailable, SeasideShaderView } from './SeasideShaderView';

/**
 * 动态主题氛围背景层（`seaside` 碧海晴空 V4 · 液态海岸光影）：
 *
 * 摒弃传统 2D 正弦波浪剪影，采用现代旗舰手机动态壁纸方案（类 iOS 18 Animated Mesh /
 * HyperOS 液态光影 + 浅海焦散）：
 * - Android 13+（API 33+）：单 Pass 原生 GPU AGSL RuntimeShader 渲染多极有机流体网格 +
 *   浅海折射日光焦散（Water Caustics）+ OLED 防断层微颗粒抖动；
 * - Android 12 / Web 降级：无波浪线条的多层有机径向流光渐变 + 原生驱动慢呼吸漂移；
 * - 中央正文阅读区保持高亮度通透瓷白雾感，保证正文与卡片的高对比度；
 * - 应用退至后台时自动停帧，零后台耗电。
 */
export function ThemeBackdrop(): React.ReactElement | null {
  const { resolved } = useTheme();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  const auroraDrift = useRef(new Animated.Value(0)).current;
  const lagoonBreath = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (resolved !== 'seaside') return;
    setAppActive(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active');
    });
    return () => sub.remove();
  }, [resolved]);

  useEffect(() => {
    if (resolved !== 'seaside' || seasideShaderAvailable) return;
    if (!appActive) return;

    auroraDrift.setValue(0);
    lagoonBreath.setValue(0);

    const loop = Animated.parallel([
      Animated.loop(
        Animated.sequence([
          Animated.timing(auroraDrift, {
            toValue: 1,
            duration: 9500,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(auroraDrift, {
            toValue: 0,
            duration: 9500,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      ),
      Animated.loop(
        Animated.sequence([
          Animated.timing(lagoonBreath, {
            toValue: 1,
            duration: 7200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(lagoonBreath, {
            toValue: 0,
            duration: 7200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      ),
    ]);
    loop.start();
    return () => loop.stop();
  }, [appActive, auroraDrift, lagoonBreath, resolved]);

  if (resolved !== 'seaside') return null;

  if (seasideShaderAvailable) {
    return (
      <View pointerEvents="none" style={styles.container}>
        <SeasideShaderView paused={!appActive} style={StyleSheet.absoluteFill} />
      </View>
    );
  }

  // API < 33 / Web 优雅降级：无卡通波浪线的有机多极流体网格光影
  const skyShiftX = auroraDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [-18, 22],
  });
  const skyScale = auroraDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.07],
  });
  const lagoonShiftX = lagoonBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [18, -22],
  });
  const lagoonShiftY = lagoonBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [8, -10],
  });
  const lagoonOpacity = lagoonBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [0.82, 1],
  });

  return (
    <View pointerEvents="none" style={styles.container}>
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="coastalBaseV4" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#B8E4FD" stopOpacity="0.62" />
            <Stop offset="0.24" stopColor="#EFF9FF" stopOpacity="0.32" />
            <Stop offset="0.64" stopColor="#F6FBFF" stopOpacity="0.08" />
            <Stop offset="0.86" stopColor="#C8EEFC" stopOpacity="0.34" />
            <Stop offset="1" stopColor="#EFE1C6" stopOpacity="0.62" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#coastalBaseV4)" />
      </Svg>

      {/* 顶部天青 + 右上晨曦漫反射流体光团 */}
      <Animated.View
        style={[
          styles.meshTop,
          { transform: [{ translateX: skyShiftX }, { scale: skyScale }] },
        ]}
      >
        <Svg width="100%" height="100%" viewBox="0 0 400 320" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="topSkyOrb" cx="0.22" cy="0.18" r="0.62">
              <Stop offset="0" stopColor="#7DD3FC" stopOpacity="0.44" />
              <Stop offset="0.6" stopColor="#BAE6FD" stopOpacity="0.16" />
              <Stop offset="1" stopColor="#BAE6FD" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="topSunOrb" cx="0.82" cy="0.2" r="0.56">
              <Stop offset="0" stopColor="#FFF7DB" stopOpacity="0.62" />
              <Stop offset="0.5" stopColor="#FEF3C7" stopOpacity="0.24" />
              <Stop offset="1" stopColor="#FEF3C7" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Ellipse cx="96" cy="64" rx="220" ry="150" fill="url(#topSkyOrb)" />
          <Ellipse cx="328" cy="70" rx="190" ry="140" fill="url(#topSunOrb)" />
        </Svg>
      </Animated.View>

      {/* 底部斜向浅海碧蓝 + 暖金香槟浅沙融色光团（无生硬波浪轮廓） */}
      <Animated.View
        style={[
          styles.meshBottom,
          {
            opacity: lagoonOpacity,
            transform: [{ translateX: lagoonShiftX }, { translateY: lagoonShiftY }],
          },
        ]}
      >
        <Svg width="100%" height="100%" viewBox="0 0 400 340" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="lagoonOrb" cx="0.32" cy="0.56" r="0.62">
              <Stop offset="0" stopColor="#56C8EE" stopOpacity="0.46" />
              <Stop offset="0.52" stopColor="#8EE2F7" stopOpacity="0.22" />
              <Stop offset="1" stopColor="#E0F7FE" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="sandOrb" cx="0.74" cy="0.86" r="0.62">
              <Stop offset="0" stopColor="#ECD9B7" stopOpacity="0.68" />
              <Stop offset="0.58" stopColor="#F5EAD6" stopOpacity="0.32" />
              <Stop offset="1" stopColor="#F5EAD6" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Ellipse cx="136" cy="196" rx="240" ry="138" fill="url(#lagoonOrb)" />
          <Ellipse cx="296" cy="286" rx="240" ry="132" fill="url(#sandOrb)" />
        </Svg>
      </Animated.View>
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
  meshTop: {
    position: 'absolute',
    top: -32,
    left: -32,
    right: -32,
    height: 320,
  },
  meshBottom: {
    position: 'absolute',
    left: -36,
    right: -36,
    bottom: -24,
    height: 340,
  },
});
