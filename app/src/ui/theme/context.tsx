import React, { createContext, useContext, useMemo, useRef } from 'react';
import { useColorScheme } from 'react-native';

import {
  deriveSemantic,
  isDarkResolvedTheme,
  lightColors,
  lightSemantic,
  PALETTES,
  type Palette,
  type ResolvedTheme,
  type Semantic,
  type ThemeMode,
} from './palette';

export interface Theme {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  isDark: boolean;
  palette: Palette;
  semantic: Semantic;
}

const DEFAULT_THEME: Theme = {
  mode: 'system',
  resolved: 'light',
  isDark: false,
  palette: lightColors,
  semantic: lightSemantic,
};

const ThemeContext = createContext<Theme>(DEFAULT_THEME);

/** 应用顶层外观源：system 随系统深浅色切换；seaside 等预设使用专属配色与背景氛围。 */
export function ThemeProvider({
  mode,
  children,
}: {
  mode: ThemeMode;
  children: React.ReactNode;
}): React.ReactElement {
  const system = useColorScheme();
  const value = useMemo<Theme>(() => {
    const resolved: ResolvedTheme =
      mode === 'system' ? (system === 'dark' ? 'dark' : 'light') : mode;
    const palette = PALETTES[resolved] ?? lightColors;
    return {
      mode,
      resolved,
      isDark: isDarkResolvedTheme(resolved),
      palette,
      semantic: deriveSemantic(palette),
    };
  }, [mode, system]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** 按当前 palette 缓存 StyleSheet；切主题时只重算一次 */
export function useThemedStyles<T>(factory: (theme: Theme) => T): T {
  const theme = useTheme();
  const cacheRef = useRef<{ resolved: ResolvedTheme; factory: (t: Theme) => T; styles: T } | null>(null);
  if (
    !cacheRef.current ||
    cacheRef.current.resolved !== theme.resolved ||
    cacheRef.current.factory !== factory
  ) {
    cacheRef.current = {
      resolved: theme.resolved,
      factory,
      styles: factory(theme),
    };
  }
  return cacheRef.current.styles;
}
