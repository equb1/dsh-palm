import { Easing, Platform, StatusBar } from 'react-native';

import {
  darkSemantic,
  deriveSemantic,
  deepyColors,
  emeraldColors,
  isDarkResolvedTheme,
  isThemeMode,
  lightColors,
  lightSemantic,
  PALETTES,
  seasideColors,
  THEME_LABELS,
  THEME_MODE_ORDER,
  violetColors,
  darkColors,
  type Palette,
  type ResolvedTheme,
  type Semantic,
  type SyntaxPalette,
  type ThemeMode,
  type VoiceHoldPalette,
} from './presets';

export {
  darkColors,
  darkSemantic,
  deepyColors,
  deriveSemantic,
  emeraldColors,
  isDarkResolvedTheme,
  isThemeMode,
  lightColors,
  lightSemantic,
  PALETTES,
  seasideColors,
  THEME_LABELS,
  THEME_MODE_ORDER,
  violetColors,
};
export type { Palette, ResolvedTheme, Semantic, SyntaxPalette, ThemeMode, VoiceHoldPalette };

export const font = {
  family: Platform.select({
    ios: 'System',
    android: 'sans-serif',
    default: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  }),
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: '"SF Mono", "JetBrains Mono", "Fira Code", Consolas, Menlo, monospace',
  }),
} as const;

export const radius = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28, pill: 999 } as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;

export const typography = {
  hero: { fontSize: 24, lineHeight: 32, fontWeight: '600' },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '500' },
  heading: { fontSize: 16, lineHeight: 28, fontWeight: '500' },
  subheading: { fontSize: 14, lineHeight: 22, fontWeight: '500' },
  body: { fontSize: 14, lineHeight: 22, fontWeight: '400' },
  bodySmall: { fontSize: 13, lineHeight: 20, fontWeight: '400' },
  caption: { fontSize: 12, lineHeight: 18, fontWeight: '400' },
  meta: { fontSize: 11, lineHeight: 16, fontWeight: '400' },
  micro: { fontSize: 10, lineHeight: 14, fontWeight: '400' },
  mono: { fontSize: 11, lineHeight: 16, fontFamily: font.mono },
} as const;

export const motion = {
  duration: {
    micro: 160,
    fast: 180,
    exit: 180,
    sheetExit: 240,
    base: 260,
    slow: 340,
    breathing: 520,
  },
  easing: {
    fluid: Easing.bezier(0.22, 1, 0.36, 1),
    standard: Easing.bezier(0.2, 0, 0, 1),
    decelerate: Easing.bezier(0.05, 0.7, 0.1, 1),
    accelerate: Easing.bezier(0.3, 0, 0.8, 1),
    exit: Easing.bezier(0.32, 0, 0.2, 1),
    emphasis: Easing.inOut(Easing.sin),
  },
  press: {
    scale: 0.97,
    inMs: 110,
    outMs: 160,
  },
  spring: {
    /** 120Hz 舒展页面推拉：柔和初速 + 丝滑长阻尼尾韵，无急刹紧绷感 */
    page: {
      stiffness: 260,
      damping: 32,
      mass: 1.0,
      overshootClamping: true,
      restDisplacementThreshold: 0.001,
      restSpeedThreshold: 0.001,
    },
    /** 底部面板与侧栏抽屉：从容轻盈滑出 */
    sheet: {
      stiffness: 290,
      damping: 31,
      mass: 0.95,
      overshootClamping: true,
      restDisplacementThreshold: 0.001,
      restSpeedThreshold: 0.001,
    },
    /** 浮窗与轻交互控件：跟手利落、无廉价弹跳 */
    snappy: {
      stiffness: 350,
      damping: 30,
      mass: 0.85,
      overshootClamping: true,
      restDisplacementThreshold: 0.001,
      restSpeedThreshold: 0.001,
    },
  },
} as const;

export const topInset = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 0;

export function riskTone(
  risk: 'low' | 'medium' | 'high',
  c: Palette = lightColors,
): { color: string; bg: string; label: string } {
  if (risk === 'high') return { color: c.danger, bg: c.dangerSoft, label: '高风险' };
  if (risk === 'medium') return { color: c.warn, bg: c.warnSoft, label: '需确认' };
  return { color: c.ok, bg: c.okSoft, label: '低风险' };
}
