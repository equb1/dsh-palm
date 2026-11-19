import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  AppState,
  Easing,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { useTheme } from '../theme';
import { buildSeamlessWavePaths } from './seasideMath';

/**
 * 动态主题氛围背景层（`seaside` 碧海晴空 V3）：
 * 去除卡通元素与生硬描边，改用类似 Apple Weather / 静谧水彩玻璃质感：
 * - 顶部状态栏至底部沙滩连贯柔和空气感渐变；
 * - 右上角漫反射柔光晨晕与宽幅轻透斜光（无硬边缘太阳贴纸）；
 * - 高空极淡柔雾光带缓移（无卡通云朵/海鸥/星芒）；
 * - 三层低饱和渐变水幕潮汐（无粗白边描线），仅前沿留一道极细微光水膜贴合暖金浅沙；
 * - 全程仅用 GPU 原生驱动，后台自动停帧省电，文字对比度安全留足。
 */
export function ThemeBackdrop(): React.ReactElement | null {
  const { resolved } = useTheme();
  const { width: rawWidth } = useWindowDimensions();
  const viewportW = Math.max(360, Math.ceil(rawWidth || 390));

  const waveBackShift = useRef(new Animated.Value(0)).current;
  const waveMidShift = useRef(new Animated.Value(0)).current;
  const tideSurge = useRef(new Animated.Value(0)).current;
  const sunBreath = useRef(new Animated.Value(0)).current;
  const hazeDrift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (resolved !== 'seaside') return;

    let runningLoop: Animated.CompositeAnimation | null = null;

    const startAnimations = (): void => {
      runningLoop?.stop();
      waveBackShift.setValue(0);
      waveMidShift.setValue(0);
      tideSurge.setValue(0);
      sunBreath.setValue(0);
      hazeDrift.setValue(0);

      const waveBackLoop = Animated.loop(
        Animated.timing(waveBackShift, {
          toValue: 1,
          duration: 14000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const waveMidLoop = Animated.loop(
        Animated.timing(waveMidShift, {
          toValue: 1,
          duration: 10800,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const tideLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(tideSurge, {
            toValue: 1,
            duration: 3600,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(tideSurge, {
            toValue: 0,
            duration: 3800,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const sunLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(sunBreath, {
            toValue: 1,
            duration: 4400,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(sunBreath, {
            toValue: 0,
            duration: 4400,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const hazeLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(hazeDrift, {
            toValue: 1,
            duration: 18000,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(hazeDrift, {
            toValue: 0,
            duration: 18000,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );

      runningLoop = Animated.parallel([
        waveBackLoop,
        waveMidLoop,
        tideLoop,
        sunLoop,
        hazeLoop,
      ]);
      runningLoop.start();
    };

    if (AppState.currentState === 'active') {
      startAnimations();
    }

    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        startAnimations();
      } else {
        runningLoop?.stop();
        runningLoop = null;
      }
    });

    return () => {
      sub.remove();
      runningLoop?.stop();
      runningLoop = null;
    };
  }, [hazeDrift, resolved, sunBreath, tideSurge, waveBackShift, waveMidShift]);

  const waveSpecs = useMemo(() => {
    const back = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 44,
      amplitude: 11,
      svgHeight: 168,
    });
    const mid = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 42,
      amplitude: 13,
      svgHeight: 158,
    });
    const front = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 40,
      amplitude: 10,
      svgHeight: 148,
    });
    return { back, mid, front };
  }, [viewportW]);

  if (resolved !== 'seaside') return null;

  const waveBackX = waveBackShift.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -viewportW],
  });
  const waveMidX = waveMidShift.interpolate({
    inputRange: [0, 1],
    outputRange: [-viewportW, 0],
  });
  const waveBackY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [-3, 3],
  });
  const waveMidY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [4, -5],
  });
  const frontSurgeY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [11, -9],
  });
  const frontSurgeX = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [-Math.round(viewportW * 0.2), -Math.round(viewportW * 0.06)],
  });
  const frontScaleY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1.05],
  });
  const wetSandOpacity = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [0.52, 0.16],
  });

  const sunScale = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.08],
  });
  const sunOpacity = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [0.76, 1],
  });

  const hazeX = hazeDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [-36, 36],
  });
  const hazeOpacity = hazeDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 0.92],
  });

  const totalWaveWidth = viewportW * 2;

  return (
    <View pointerEvents="none" style={styles.container}>
      {/* Layer 0: 连贯晴空水雾 -> 明亮正文阅读带 -> 浅海滩柔沙基底 */}
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="seasideAtmosphere" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#8ED6FA" stopOpacity="0.46" />
            <Stop offset="0.16" stopColor="#CBEFFE" stopOpacity="0.28" />
            <Stop offset="0.34" stopColor="#EDF8FF" stopOpacity="0.12" />
            <Stop offset="0.62" stopColor="#F5FBFF" stopOpacity="0.04" />
            <Stop offset="0.80" stopColor="#CBEFFD" stopOpacity="0.24" />
            <Stop offset="0.93" stopColor="#F6E9D0" stopOpacity="0.42" />
            <Stop offset="1" stopColor="#EAD5AD" stopOpacity="0.58" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#seasideAtmosphere)" />
      </Svg>

      {/* Layer 1: 右上角漫反射晨光光晕（全渐变柔边，无卡通太阳圆环） */}
      <Animated.View
        style={[
          styles.sunWrap,
          { opacity: sunOpacity, transform: [{ scale: sunScale }] },
        ]}
      >
        <Svg width={320} height={320} viewBox="0 0 320 320">
          <Defs>
            <RadialGradient id="coastalSunMist" cx="0.72" cy="0.24" r="0.68">
              <Stop offset="0" stopColor="#FFFBEB" stopOpacity="0.56" />
              <Stop offset="0.32" stopColor="#FEF3C7" stopOpacity="0.30" />
              <Stop offset="0.68" stopColor="#BAE6FD" stopOpacity="0.10" />
              <Stop offset="1" stopColor="#BAE6FD" stopOpacity="0" />
            </RadialGradient>
            <LinearGradient id="coastalSunBeam" x1="1" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FEF9C3" stopOpacity="0.16" />
              <Stop offset="0.6" stopColor="#FFFFFF" stopOpacity="0.05" />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Polygon points="240,38 292,74 115,310 18,265" fill="url(#coastalSunBeam)" />
          <Circle cx="230" cy="76" r="145" fill="url(#coastalSunMist)" />
        </Svg>
      </Animated.View>

      {/* Layer 2: 极淡高空柔雾光带（自然大气层感，无插画轮廓） */}
      <Animated.View
        style={[
          styles.hazeRibbon,
          { opacity: hazeOpacity, transform: [{ translateX: hazeX }] },
        ]}
      >
        <Svg width={viewportW + 80} height={110} viewBox={`0 0 ${viewportW + 80} 110`}>
          <Defs>
            <RadialGradient id="mistOvalA" cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.34" />
              <Stop offset="0.6" stopColor="#F0F9FF" stopOpacity="0.14" />
              <Stop offset="1" stopColor="#F0F9FF" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Ellipse
            cx={(viewportW + 80) * 0.42}
            cy={46}
            rx={(viewportW + 80) * 0.38}
            ry={32}
            fill="url(#mistOvalA)"
          />
          <Ellipse
            cx={(viewportW + 80) * 0.68}
            cy={74}
            rx={(viewportW + 80) * 0.28}
            ry={24}
            fill="url(#mistOvalA)"
          />
        </Svg>
      </Animated.View>

      {/* Layer 3: 低饱和渐变水幕潮汐 + 细微水膜反光 + 柔沙质感 */}
      <View style={styles.shore}>
        {/* 远海渐变薄纱浪 */}
        <Animated.View
          style={[
            styles.waveBack,
            {
              width: totalWaveWidth,
              transform: [{ translateX: waveBackX }, { translateY: waveBackY }],
            },
          ]}
        >
          <Svg
            width={totalWaveWidth}
            height={waveSpecs.back.svgHeight}
            viewBox={`0 0 ${totalWaveWidth} ${waveSpecs.back.svgHeight}`}
          >
            <Defs>
              <LinearGradient id="backVeilGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#0284C7" stopOpacity="0.15" />
                <Stop offset="0.65" stopColor="#38BDF8" stopOpacity="0.06" />
                <Stop offset="1" stopColor="#E0F2FE" stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.back.fillPath} fill="url(#backVeilGrad)" />
          </Svg>
        </Animated.View>

        {/* 中层浅滩水幕 */}
        <Animated.View
          style={[
            styles.waveMid,
            {
              width: totalWaveWidth,
              transform: [{ translateX: waveMidX }, { translateY: waveMidY }],
            },
          ]}
        >
          <Svg
            width={totalWaveWidth}
            height={waveSpecs.mid.svgHeight}
            viewBox={`0 0 ${totalWaveWidth} ${waveSpecs.mid.svgHeight}`}
          >
            <Defs>
              <LinearGradient id="midVeilGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#0EA5E9" stopOpacity="0.16" />
                <Stop offset="0.68" stopColor="#22D3EE" stopOpacity="0.07" />
                <Stop offset="1" stopColor="#F0F9FF" stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.mid.fillPath} fill="url(#midVeilGrad)" />
            <Path
              d={waveSpecs.mid.crestPath}
              stroke="#FFFFFF"
              strokeOpacity="0.28"
              strokeWidth="1"
              fill="none"
            />
          </Svg>
        </Animated.View>

        {/* 近岸漫滩水纱 + 极轻微光水膜 */}
        <Animated.View
          style={[
            styles.waveFront,
            {
              width: totalWaveWidth,
              transform: [
                { translateX: frontSurgeX },
                { translateY: frontSurgeY },
                { scaleY: frontScaleY },
              ],
            },
          ]}
        >
          <Svg
            width={totalWaveWidth}
            height={waveSpecs.front.svgHeight}
            viewBox={`0 0 ${totalWaveWidth} ${waveSpecs.front.svgHeight}`}
          >
            <Defs>
              <LinearGradient id="frontVeilGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#38BDF8" stopOpacity="0.20" />
                <Stop offset="0.55" stopColor="#7DD3FC" stopOpacity="0.08" />
                <Stop offset="1" stopColor="#F6E9D0" stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.front.fillPath} fill="url(#frontVeilGrad)" />
            <Path
              d={waveSpecs.front.crestPath}
              stroke="#FFFFFF"
              strokeOpacity="0.46"
              strokeWidth="1.2"
              fill="none"
            />
          </Svg>
        </Animated.View>

        {/* 退潮湿润琥珀反光 */}
        <Animated.View style={[styles.wetSandBar, { opacity: wetSandOpacity }]}>
          <Svg width={viewportW} height={172} viewBox="0 0 400 172" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="wetSandVeil" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#D6B884" stopOpacity="0.24" />
                <Stop offset="1" stopColor="#D6B884" stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Path
              d="M0 32 Q 130 16 260 28 T 400 22 L 400 84 L 0 84 Z"
              fill="url(#wetSandVeil)"
            />
          </Svg>
        </Animated.View>

        {/* 柔和浅金香槟沙滩过渡（无颗粒点缀） */}
        <Svg style={styles.sandBar} viewBox="0 0 400 160" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="seasideSandV3" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#F7ECD6" stopOpacity="0.44" />
              <Stop offset="0.55" stopColor="#F2DFBE" stopOpacity="0.62" />
              <Stop offset="1" stopColor="#E9D2A8" stopOpacity="0.78" />
            </LinearGradient>
          </Defs>
          <Path
            d="M0 44 Q 140 26 280 38 T 400 32 L 400 160 L 0 160 Z"
            fill="url(#seasideSandV3)"
          />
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
  sunWrap: {
    position: 'absolute',
    top: -40,
    right: -46,
  },
  hazeRibbon: {
    position: 'absolute',
    top: 46,
    left: -40,
  },
  shore: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 256,
    overflow: 'hidden',
  },
  waveBack: {
    position: 'absolute',
    bottom: 88,
    left: 0,
  },
  waveMid: {
    position: 'absolute',
    bottom: 68,
    left: 0,
  },
  waveFront: {
    position: 'absolute',
    bottom: 48,
    left: 0,
  },
  wetSandBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 172,
  },
  sandBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 160,
  },
});
