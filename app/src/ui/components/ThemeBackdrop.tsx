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
  LinearGradient,
  Path,
  Polygon,
  Rect,
  Stop,
} from 'react-native-svg';

import { useTheme } from '../theme';
import { buildSeamlessWavePaths, buildSeaSparklePoints } from './seasideMath';

/**
 * 动态主题氛围背景层（`seaside` 碧海晴空 V2）：
 * - 全屏晴空浅雾到浅金沙滩渐变（中段留出柔和明亮护眼阅读区）；
 * - 顶部错速流云 + 右上角日光暖晕与斜向微光 + 远天极简海鸥；
 * - 中下海平线波光星芒碎闪；
 * - 抬升至底栏以上仍可见的三重潮汐海浪 + 白色海沫拍岸 + 湿润暖金沙滩；
 * - 全部仅用 `react-native-svg` 预烘焙路径 + RN `Animated` GPU transform，零 JS 阻塞且兼容 OTA 热更；
 * - 监听 AppState，切入后台自动停止动画省电。
 */
export function ThemeBackdrop(): React.ReactElement | null {
  const { resolved } = useTheme();
  const { width: rawWidth } = useWindowDimensions();
  const viewportW = Math.max(360, Math.ceil(rawWidth || 390));

  const waveBackShift = useRef(new Animated.Value(0)).current;
  const waveMidShift = useRef(new Animated.Value(0)).current;
  const tideSurge = useRef(new Animated.Value(0)).current;
  const sunBreath = useRef(new Animated.Value(0)).current;
  const cloudFarShift = useRef(new Animated.Value(0)).current;
  const cloudNearShift = useRef(new Animated.Value(0)).current;
  const glintA = useRef(new Animated.Value(0)).current;
  const glintB = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (resolved !== 'seaside') return;

    let runningLoop: Animated.CompositeAnimation | null = null;

    const startAnimations = (): void => {
      runningLoop?.stop();
      waveBackShift.setValue(0);
      waveMidShift.setValue(0);
      tideSurge.setValue(0);
      sunBreath.setValue(0);
      cloudFarShift.setValue(0);
      cloudNearShift.setValue(0);
      glintA.setValue(0);
      glintB.setValue(0);

      const waveBackLoop = Animated.loop(
        Animated.timing(waveBackShift, {
          toValue: 1,
          duration: 10500,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const waveMidLoop = Animated.loop(
        Animated.timing(waveMidShift, {
          toValue: 1,
          duration: 8400,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const tideLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(tideSurge, {
            toValue: 1,
            duration: 2600,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(tideSurge, {
            toValue: 0,
            duration: 2800,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const sunLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(sunBreath, {
            toValue: 1,
            duration: 3600,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(sunBreath, {
            toValue: 0,
            duration: 3600,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const cloudFarLoop = Animated.loop(
        Animated.timing(cloudFarShift, {
          toValue: 1,
          duration: 34000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const cloudNearLoop = Animated.loop(
        Animated.timing(cloudNearShift, {
          toValue: 1,
          duration: 25000,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      const glintALoop = Animated.loop(
        Animated.sequence([
          Animated.timing(glintA, {
            toValue: 1,
            duration: 1300,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(glintA, {
            toValue: 0,
            duration: 1400,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );
      const glintBLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(glintB, {
            toValue: 1,
            duration: 1650,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(glintB, {
            toValue: 0,
            duration: 1750,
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
        cloudFarLoop,
        cloudNearLoop,
        glintALoop,
        glintBLoop,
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
  }, [
    cloudFarShift,
    cloudNearShift,
    glintA,
    glintB,
    resolved,
    sunBreath,
    tideSurge,
    waveBackShift,
    waveMidShift,
  ]);

  const waveSpecs = useMemo(() => {
    const back = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 44,
      amplitude: 16,
      svgHeight: 168,
    });
    const mid = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 42,
      amplitude: 19,
      svgHeight: 158,
    });
    const front = buildSeamlessWavePaths({
      periodWidth: viewportW,
      baseY: 38,
      amplitude: 14,
      svgHeight: 146,
    });
    const sparkles = buildSeaSparklePoints(viewportW);
    return { back, mid, front, sparkles };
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
    outputRange: [-3, 4],
  });
  const waveMidY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [5, -6],
  });
  const frontSurgeY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [13, -11],
  });
  const frontSurgeX = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [-Math.round(viewportW * 0.22), -Math.round(viewportW * 0.08)],
  });
  const frontScaleY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1.07],
  });
  const wetSandOpacity = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [0.68, 0.22],
  });

  const sunScale = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.08],
  });
  const sunOpacity = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [0.82, 1],
  });
  const gullBob = sunBreath.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -4],
  });

  const cloudFarX = cloudFarShift.interpolate({
    inputRange: [0, 1],
    outputRange: [-170, viewportW + 40],
  });
  const cloudNearX = cloudNearShift.interpolate({
    inputRange: [0, 1],
    outputRange: [-130, viewportW + 60],
  });
  const cloudNearY = tideSurge.interpolate({
    inputRange: [0, 1],
    outputRange: [-3, 3],
  });

  const glintAOpacity = glintA.interpolate({
    inputRange: [0, 1],
    outputRange: [0.16, 0.92],
  });
  const glintAScale = glintA.interpolate({
    inputRange: [0, 1],
    outputRange: [0.74, 1.16],
  });
  const glintBOpacity = glintB.interpolate({
    inputRange: [0, 1],
    outputRange: [0.86, 0.16],
  });
  const glintBScale = glintB.interpolate({
    inputRange: [0, 1],
    outputRange: [1.14, 0.72],
  });

  const totalWaveWidth = viewportW * 2;
  const backFoamBubbles = [
    Math.round(viewportW * 0.24),
    Math.round(viewportW * 0.62),
    Math.round(viewportW * 1.18),
    Math.round(viewportW * 1.66),
  ];

  return (
    <View pointerEvents="none" style={styles.container}>
      {/* Layer 0: 全屏昼空 -> 护眼中景雾白 -> 浅海滩金沙基底 */}
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="seasideSkyCanvas" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#7ED0FA" stopOpacity="0.62" />
            <Stop offset="0.16" stopColor="#BAE6FD" stopOpacity="0.38" />
            <Stop offset="0.34" stopColor="#EAF7FF" stopOpacity="0.16" />
            <Stop offset="0.62" stopColor="#F3FAFE" stopOpacity="0.06" />
            <Stop offset="0.78" stopColor="#BCE8FC" stopOpacity="0.36" />
            <Stop offset="0.92" stopColor="#F7E3BA" stopOpacity="0.46" />
            <Stop offset="1" stopColor="#EAD098" stopOpacity="0.64" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#seasideSkyCanvas)" />
      </Svg>

      {/* Layer 1: 右上角日光暖晕与晨光斜束 */}
      <Animated.View
        style={[
          styles.sunWrap,
          { opacity: sunOpacity, transform: [{ scale: sunScale }] },
        ]}
      >
        <Svg width={270} height={270} viewBox="0 0 270 270">
          <Defs>
            <LinearGradient id="sunGlowV2" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#FEF08A" stopOpacity="0.54" />
              <Stop offset="0.55" stopColor="#FDE68A" stopOpacity="0.22" />
              <Stop offset="1" stopColor="#BAE6FD" stopOpacity="0" />
            </LinearGradient>
            <LinearGradient id="sunBeam" x1="1" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FEF9C3" stopOpacity="0.24" />
              <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Polygon points="205,66 238,88 110,250 48,225" fill="url(#sunBeam)" />
          <Polygon points="175,78 194,95 52,208 22,188" fill="url(#sunBeam)" />
          <Circle cx="194" cy="76" r="102" fill="url(#sunGlowV2)" />
          <Circle cx="204" cy="68" r="42" fill="#FEF3C7" fillOpacity="0.46" />
          <Circle cx="208" cy="64" r="22" fill="#FFFBEB" fillOpacity="0.74" />
        </Svg>
      </Animated.View>

      {/* Layer 2: 错速漂移晴空白云 + 远天海鸥 */}
      <Animated.View
        style={[styles.cloudFar, { transform: [{ translateX: cloudFarX }] }]}
      >
        <Svg width={156} height={54} viewBox="0 0 156 54">
          <Path
            d="M22 44 C10 44 4 36 8 27 C12 20 22 18 29 22 C35 10 51 5 66 11 C75 4 93 6 101 17 C112 15 126 22 128 32 C139 33 145 40 138 44 Z"
            fill="#FFFFFF"
            fillOpacity="0.78"
          />
          <Path
            d="M24 44 L136 44 C132 47 28 47 24 44 Z"
            fill="#BAE6FD"
            fillOpacity="0.38"
          />
        </Svg>
      </Animated.View>

      <Animated.View
        style={[
          styles.cloudNear,
          { transform: [{ translateX: cloudNearX }, { translateY: cloudNearY }] },
        ]}
      >
        <Svg width={118} height={42} viewBox="0 0 118 42">
          <Path
            d="M16 34 C8 34 4 27 8 21 C12 15 21 15 26 18 C32 8 46 6 58 12 C67 7 82 11 86 21 C96 20 105 26 102 34 Z"
            fill="#FFFFFF"
            fillOpacity="0.64"
          />
        </Svg>
      </Animated.View>

      <Animated.View
        style={[styles.gullsWrap, { transform: [{ translateY: gullBob }] }]}
      >
        <Svg width={78} height={36} viewBox="0 0 78 36">
          <Path
            d="M6 16 Q13 8 20 15 Q27 8 34 16"
            stroke="#0369A1"
            strokeOpacity="0.28"
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
          />
          <Path
            d="M42 25 Q47 19 52 24 Q57 19 62 25"
            stroke="#0369A1"
            strokeOpacity="0.22"
            strokeWidth="1.4"
            strokeLinecap="round"
            fill="none"
          />
        </Svg>
      </Animated.View>

      {/* Layer 3: 中下海天一线微光与错相海面碎闪 */}
      <View style={styles.horizonGlow}>
        <Svg width={viewportW} height={34} viewBox={`0 0 ${viewportW} 34`} preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="horizonShimmer" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#7DD3FC" stopOpacity="0" />
              <Stop offset="0.5" stopColor="#FFFFFF" stopOpacity="0.42" />
              <Stop offset="1" stopColor="#7DD3FC" stopOpacity="0.16" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width={viewportW} height="34" fill="url(#horizonShimmer)" />
        </Svg>
      </View>

      {waveSpecs.sparkles.map((sp, idx) => {
        const isGroupA = sp.group === 'a';
        const op = isGroupA ? glintAOpacity : glintBOpacity;
        const sc = isGroupA ? glintAScale : glintBScale;
        const box = sp.size * 2;
        return (
          <Animated.View
            key={idx}
            style={{
              position: 'absolute',
              left: sp.x - sp.size,
              bottom: sp.bottomOffset,
              opacity: op,
              transform: [{ scale: sc }],
            }}
          >
            <Svg width={box} height={box} viewBox="0 0 16 16">
              <Path
                d="M8 0 L9.8 6.2 L16 8 L9.8 9.8 L8 16 L6.2 9.8 L0 8 L6.2 6.2 Z"
                fill="#FFFFFF"
                fillOpacity="0.90"
              />
            </Svg>
          </Animated.View>
        );
      })}

      {/* Layer 4: 抬升后的三重海浪 + 白色泡沫浪脊 + 湿润暖金沙滩（在底栏上方依然鲜明可见） */}
      <View style={styles.shore}>
        {/* 远海深青浪 */}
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
              <LinearGradient id="backWaveGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#0284C7" stopOpacity="0.26" />
                <Stop offset="1" stopColor="#0EA5E9" stopOpacity="0.14" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.back.fillPath} fill="url(#backWaveGrad)" />
            <Path
              d={waveSpecs.back.crestPath}
              stroke="#E0F2FE"
              strokeOpacity="0.45"
              strokeWidth="1.5"
              fill="none"
            />
          </Svg>
        </Animated.View>

        {/* 中段翡翠浅浪 */}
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
              <LinearGradient id="midWaveGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#06B6D4" stopOpacity="0.28" />
                <Stop offset="1" stopColor="#38BDF8" stopOpacity="0.16" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.mid.fillPath} fill="url(#midWaveGrad)" />
            <Path
              d={waveSpecs.mid.crestPath}
              stroke="#ECFEFF"
              strokeOpacity="0.58"
              strokeWidth="1.8"
              fill="none"
            />
          </Svg>
        </Animated.View>

        {/* 前排拍岸浪 + 清晰白色泡沫线与小泡沫点 */}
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
              <LinearGradient id="frontWaveGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#38BDF8" stopOpacity="0.34" />
                <Stop offset="1" stopColor="#7DD3FC" stopOpacity="0.10" />
              </LinearGradient>
            </Defs>
            <Path d={waveSpecs.front.fillPath} fill="url(#frontWaveGrad)" />
            <Path
              d={waveSpecs.front.crestPath}
              stroke="#FFFFFF"
              strokeOpacity="0.92"
              strokeWidth="3.2"
              strokeLinecap="round"
              fill="none"
            />
            <Path
              d={waveSpecs.front.crestPath}
              transform="translate(0, 7)"
              stroke="#E0F7FF"
              strokeOpacity="0.60"
              strokeWidth="1.6"
              strokeDasharray="10 8"
              fill="none"
            />
            {backFoamBubbles.map((bx, idx) => (
              <Circle
                key={idx}
                cx={bx}
                cy={idx % 2 === 0 ? 31 : 48}
                r={idx % 2 === 0 ? 3.2 : 2.3}
                fill="#FFFFFF"
                fillOpacity="0.72"
              />
            ))}
          </Svg>
        </Animated.View>

        {/* 退潮湿润琥珀反光沙带 */}
        <Animated.View style={[styles.wetSandBar, { opacity: wetSandOpacity }]}>
          <Svg width={viewportW} height={172} viewBox="0 0 400 172" preserveAspectRatio="none">
            <Path
              d="M0 32 Q 130 12 260 28 T 400 22 L 400 84 L 0 84 Z"
              fill="#D4AF6A"
              fillOpacity="0.34"
            />
          </Svg>
        </Animated.View>

        {/* 底部暖金干沙与细微沙砾点缀 */}
        <Svg style={styles.sandBar} viewBox="0 0 400 160" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="seasideSandV2" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#F8E7C4" stopOpacity="0.52" />
              <Stop offset="0.55" stopColor="#F2D9A7" stopOpacity="0.70" />
              <Stop offset="1" stopColor="#E6C687" stopOpacity="0.82" />
            </LinearGradient>
          </Defs>
          <Path
            d="M0 44 Q 140 20 280 38 T 400 32 L 400 160 L 0 160 Z"
            fill="url(#seasideSandV2)"
          />
          <Circle cx="48" cy="78" r="1.4" fill="#B88E4A" fillOpacity="0.22" />
          <Circle cx="122" cy="94" r="1.6" fill="#B88E4A" fillOpacity="0.20" />
          <Circle cx="215" cy="70" r="1.2" fill="#B88E4A" fillOpacity="0.24" />
          <Circle cx="294" cy="102" r="1.5" fill="#B88E4A" fillOpacity="0.18" />
          <Circle cx="348" cy="64" r="1.4" fill="#B88E4A" fillOpacity="0.22" />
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
    top: -18,
    right: -34,
  },
  cloudFar: {
    position: 'absolute',
    top: 54,
    left: 0,
  },
  cloudNear: {
    position: 'absolute',
    top: 108,
    left: 0,
  },
  gullsWrap: {
    position: 'absolute',
    top: 84,
    left: '16%',
  },
  horizonGlow: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 232,
  },
  shore: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 268,
    overflow: 'hidden',
  },
  waveBack: {
    position: 'absolute',
    bottom: 92,
    left: 0,
  },
  waveMid: {
    position: 'absolute',
    bottom: 72,
    left: 0,
  },
  waveFront: {
    position: 'absolute',
    bottom: 52,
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
