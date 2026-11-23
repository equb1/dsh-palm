export type ThemeMode = 'system' | 'light' | 'dark' | 'deepy' | 'violet' | 'emerald' | 'seaside';
export type ResolvedTheme = 'light' | 'dark' | 'deepy' | 'violet' | 'emerald' | 'seaside';

export const THEME_MODE_ORDER: readonly ThemeMode[] = [
  'system',
  'light',
  'dark',
  'seaside',
  'deepy',
  'violet',
  'emerald',
] as const;

export const THEME_LABELS: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '晴白极简',
  dark: '极夜墨黑',
  seaside: '碧海晴空',
  deepy: '深海曜蓝',
  violet: '星暮绯紫',
  emerald: '松烟浅翠',
};

export interface SyntaxPalette {
  comment: string;
  string: string;
  keyword: string;
  literal: string;
  number: string;
  function: string;
  operator: string;
  property: string;
  tag: string;
}

export interface VoiceHoldPalette {
  /** 按住说话激活时的底部输入栏底色 */
  boxBg: string;
  /** 按住说话激活时的底部输入栏描边 */
  boxBorder: string;
  /** 实时音波浮层面板背景 */
  panelBg: string;
  /** 实时音波浮层面板描边 */
  panelBorder: string;
  /** 正常录音态音波条颜色 */
  waveBar: string;
  /** 正常录音态「松开发送，上滑取消」文案色 */
  hint: string;
  /** 上滑进入取消区时的底部输入栏底色 */
  cancelBoxBg: string;
  /** 上滑进入取消区时的底部输入栏描边 */
  cancelBoxBorder: string;
  /** 上滑进入取消区时的浮层面板背景 */
  cancelPanelBg: string;
  /** 上滑进入取消区时的浮层面板描边 */
  cancelPanelBorder: string;
  /** 上滑进入取消区时的音波条颜色 */
  cancelWaveBar: string;
  /** 上滑进入取消区时的提示文案色 */
  cancelHint: string;
}

export interface Palette {
  bg: string;
  bgElevated: string;
  glass: string;
  glassStrong: string;
  glassPressed: string;
  bubble: string;
  border: string;
  borderStrong: string;

  text: string;
  textDim: string;
  textFaint: string;

  blue: string;
  blueHover: string;
  blueSoft: string;
  gold: string;
  goldSoft: string;

  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;

  infoBorder: string;
  warnBorder: string;
  dangerBorder: string;
  dangerBorderSoft: string;
  dangerBorderMedium: string;
  successBorder: string;

  backdrop: string;
  shadow: string;
  pressedOverlay: string;
  skeleton: string;
  headerOverlay: string;
  headerSolid: string;

  codeBlock: string;
  codeInline: string;
  codeText: string;
  onAccent: string;
  onDanger: string;
  webOuter: string;
  emblemBorder: string;
  violet: string;
  violetSoft: string;
  terminalBg: string;
  terminalText: string;

  syntax: SyntaxPalette;
  voiceHold: VoiceHoldPalette;
}

export const lightColors: Palette = {
  bg: '#FFFFFF',
  bgElevated: '#F8FAFC',
  glass: '#FFFFFF',
  glassStrong: '#F1F5F9',
  glassPressed: '#E2E8F0',
  bubble: '#EAF2FF',
  border: 'rgba(15,23,42,0.08)',
  borderStrong: 'rgba(15,23,42,0.14)',

  text: '#0F172A',
  textDim: '#475569',
  textFaint: '#64748B',

  blue: '#2563EB',
  blueHover: '#3B82F6',
  blueSoft: '#E6F0FF',
  gold: '#0F172A',
  goldSoft: '#F1F5F9',

  ok: '#16A34A',
  okSoft: 'rgba(22,163,74,0.12)',
  warn: '#D97706',
  warnSoft: 'rgba(217,119,6,0.12)',
  danger: '#DC2626',
  dangerSoft: 'rgba(220,38,38,0.09)',

  infoBorder: 'rgba(37,99,235,0.24)',
  warnBorder: 'rgba(217,119,6,0.28)',
  dangerBorder: 'rgba(220,38,38,0.28)',
  dangerBorderSoft: 'rgba(220,38,38,0.18)',
  dangerBorderMedium: 'rgba(220,38,38,0.24)',
  successBorder: 'rgba(22,163,74,0.26)',

  backdrop: 'rgba(15,23,42,0.28)',
  shadow: '#000000',
  pressedOverlay: 'rgba(15,23,42,0.06)',
  skeleton: 'rgba(15,23,42,0.06)',
  headerOverlay: 'rgba(255,255,255,0.88)',
  headerSolid: 'rgba(255,255,255,0.97)',

  codeBlock: '#F8FAFC',
  codeInline: '#F1F5F9',
  codeText: '#1E293B',
  onAccent: '#FFFFFF',
  onDanger: '#FFFFFF',
  webOuter: '#050608',
  emblemBorder: 'rgba(217,119,6,0.38)',
  violet: '#7C3AED',
  violetSoft: 'rgba(124,58,237,0.10)',
  terminalBg: '#0F172A',
  terminalText: '#F8FAFC',

  syntax: {
    comment: '#64748B',
    string: '#0A7D32',
    keyword: '#7C3AED',
    literal: '#1D4ED8',
    number: '#1D4ED8',
    function: '#1D4ED8',
    operator: '#2563EB',
    property: '#475569',
    tag: '#116329',
  },
  voiceHold: {
    boxBg: '#2563EB',
    boxBorder: '#1D4ED8',
    panelBg: 'rgba(255,255,255,0.96)',
    panelBorder: 'rgba(37,99,235,0.22)',
    waveBar: '#2563EB',
    hint: '#334155',
    cancelBoxBg: '#DC2626',
    cancelBoxBorder: '#B91C1C',
    cancelPanelBg: 'rgba(254,242,242,0.96)',
    cancelPanelBorder: 'rgba(220,38,38,0.32)',
    cancelWaveBar: '#DC2626',
    cancelHint: '#B91C1C',
  },
};

export const seasideColors: Palette = {
  ...lightColors,
  bg: '#F3FAFE',
  bgElevated: '#EBF6FC',
  glass: 'rgba(255,255,255,0.90)',
  glassStrong: '#E2F1FA',
  glassPressed: '#D4E9F7',
  bubble: 'rgba(220,241,253,0.92)',
  border: 'rgba(12,74,110,0.12)',
  borderStrong: 'rgba(12,74,110,0.20)',

  text: '#0C2D48',
  textDim: '#345875',
  textFaint: '#5B7C96',

  blue: '#0284C7',
  blueHover: '#0EA5E9',
  blueSoft: 'rgba(2,132,199,0.12)',
  gold: '#B45309',
  goldSoft: '#FEF3C7',

  infoBorder: 'rgba(2,132,199,0.28)',
  backdrop: 'rgba(12,45,72,0.24)',
  skeleton: 'rgba(12,74,110,0.09)',
  headerOverlay: 'rgba(235,247,254,0.88)',
  headerSolid: 'rgba(243,250,254,0.96)',
  codeBlock: '#F4F9FD',
  codeInline: '#E5F2FA',
  codeText: '#0C2D48',
  emblemBorder: 'rgba(245,158,11,0.42)',
  voiceHold: {
    boxBg: '#0284C7',
    boxBorder: '#0369A1',
    panelBg: 'rgba(240,249,255,0.94)',
    panelBorder: 'rgba(2,132,199,0.28)',
    waveBar: '#0EA5E9',
    hint: '#0C4A6E',
    cancelBoxBg: '#E11D48',
    cancelBoxBorder: '#BE123C',
    cancelPanelBg: 'rgba(255,241,242,0.94)',
    cancelPanelBorder: 'rgba(225,29,72,0.30)',
    cancelWaveBar: '#E11D48',
    cancelHint: '#BE123C',
  },
};

export const darkColors: Palette = {
  bg: '#0D1117',
  bgElevated: '#151B23',
  glass: '#151B23',
  glassStrong: '#1F2630',
  glassPressed: '#29323F',
  bubble: '#172840',
  border: 'rgba(255,255,255,0.10)',
  borderStrong: 'rgba(255,255,255,0.16)',

  text: '#E6EDF3',
  textDim: '#A3AEBC',
  textFaint: '#838F9E',

  blue: '#60A5FA',
  blueHover: '#93C5FD',
  blueSoft: 'rgba(96,165,250,0.20)',
  gold: '#E6EDF3',
  goldSoft: '#1F2630',

  ok: '#4ADE80',
  okSoft: 'rgba(74,222,128,0.16)',
  warn: '#FBBF24',
  warnSoft: 'rgba(251,191,36,0.16)',
  danger: '#FB7185',
  dangerSoft: 'rgba(251,113,133,0.16)',

  infoBorder: 'rgba(96,165,250,0.30)',
  warnBorder: 'rgba(251,191,36,0.30)',
  dangerBorder: 'rgba(251,113,133,0.34)',
  dangerBorderSoft: 'rgba(251,113,133,0.26)',
  dangerBorderMedium: 'rgba(251,113,133,0.30)',
  successBorder: 'rgba(74,222,128,0.30)',

  backdrop: 'rgba(0,0,0,0.58)',
  shadow: '#000000',
  pressedOverlay: 'rgba(255,255,255,0.08)',
  skeleton: 'rgba(255,255,255,0.08)',
  headerOverlay: 'rgba(13,17,23,0.88)',
  headerSolid: 'rgba(13,17,23,0.97)',

  codeBlock: '#090D12',
  codeInline: '#1B222C',
  codeText: '#D7E0EA',
  onAccent: '#0D1117',
  onDanger: '#0D1117',
  webOuter: '#000000',
  emblemBorder: 'rgba(216,169,75,0.55)',
  violet: '#A78BFA',
  violetSoft: 'rgba(167,139,250,0.16)',
  terminalBg: '#080B0F',
  terminalText: '#E6EDF3',

  syntax: {
    comment: '#8B949E',
    string: '#7EE787',
    keyword: '#FF7B72',
    literal: '#79C0FF',
    number: '#79C0FF',
    function: '#D2A8FF',
    operator: '#FF7B72',
    property: '#79C0FF',
    tag: '#7EE787',
  },
  voiceHold: {
    boxBg: '#2563EB',
    boxBorder: '#3B82F6',
    panelBg: 'rgba(21,27,35,0.96)',
    panelBorder: 'rgba(96,165,250,0.32)',
    waveBar: '#60A5FA',
    hint: '#CBD5E1',
    cancelBoxBg: '#E11D48',
    cancelBoxBorder: '#FB7185',
    cancelPanelBg: 'rgba(42,18,26,0.96)',
    cancelPanelBorder: 'rgba(251,113,133,0.38)',
    cancelWaveBar: '#FB7185',
    cancelHint: '#FDA4AF',
  },
};

export const deepyColors: Palette = {
  ...darkColors,
  bg: '#071324',
  bgElevated: '#0D1E38',
  glass: '#0D1E38',
  glassStrong: '#142B4D',
  glassPressed: '#1B3763',
  bubble: '#11325A',
  text: '#E6F1FF',
  textDim: '#9BB7D9',
  textFaint: '#7697BD',
  blue: '#38BDF8',
  blueHover: '#7DD3FC',
  blueSoft: 'rgba(56, 189, 248, 0.22)',
  headerOverlay: 'rgba(7, 19, 36, 0.88)',
  headerSolid: 'rgba(7, 19, 36, 0.98)',
  codeBlock: '#050E1C',
  codeInline: '#132746',
  voiceHold: {
    boxBg: '#0284C7',
    boxBorder: '#38BDF8',
    panelBg: 'rgba(13,30,56,0.96)',
    panelBorder: 'rgba(56,189,248,0.34)',
    waveBar: '#38BDF8',
    hint: '#BAE6FD',
    cancelBoxBg: '#E11D48',
    cancelBoxBorder: '#FB7185',
    cancelPanelBg: 'rgba(43,16,32,0.96)',
    cancelPanelBorder: 'rgba(251,113,133,0.38)',
    cancelWaveBar: '#FB7185',
    cancelHint: '#FDA4AF',
  },
};

export const violetColors: Palette = {
  ...darkColors,
  bg: '#120E1D',
  bgElevated: '#1B162B',
  glass: '#1B162B',
  glassStrong: '#26203C',
  glassPressed: '#312A4D',
  bubble: '#2D2150',
  text: '#F2EEFA',
  textDim: '#B5ACCF',
  textFaint: '#8D83AD',
  blue: '#A78BFA',
  blueHover: '#C4B5FD',
  blueSoft: 'rgba(167, 139, 250, 0.22)',
  headerOverlay: 'rgba(18, 14, 29, 0.88)',
  headerSolid: 'rgba(18, 14, 29, 0.98)',
  codeBlock: '#0D0A16',
  codeInline: '#221C36',
  voiceHold: {
    boxBg: '#7C3AED',
    boxBorder: '#A78BFA',
    panelBg: 'rgba(27,22,43,0.96)',
    panelBorder: 'rgba(167,139,250,0.36)',
    waveBar: '#C4B5FD',
    hint: '#DDD6FE',
    cancelBoxBg: '#DB2777',
    cancelBoxBorder: '#F472B6',
    cancelPanelBg: 'rgba(49,17,39,0.96)',
    cancelPanelBorder: 'rgba(244,114,182,0.38)',
    cancelWaveBar: '#F472B6',
    cancelHint: '#F9A8D4',
  },
};

export const emeraldColors: Palette = {
  ...darkColors,
  bg: '#081915',
  bgElevated: '#0F2620',
  glass: '#0F2620',
  glassStrong: '#16362E',
  glassPressed: '#1E463C',
  bubble: '#133C31',
  text: '#E7F6F1',
  textDim: '#96C3B7',
  textFaint: '#709F93',
  blue: '#34D399',
  blueHover: '#6EE7B7',
  blueSoft: 'rgba(52, 211, 153, 0.22)',
  headerOverlay: 'rgba(8, 25, 21, 0.88)',
  headerSolid: 'rgba(8, 25, 21, 0.98)',
  codeBlock: '#06120F',
  codeInline: '#132F28',
  voiceHold: {
    boxBg: '#059669',
    boxBorder: '#34D399',
    panelBg: 'rgba(15,38,32,0.96)',
    panelBorder: 'rgba(52,211,153,0.34)',
    waveBar: '#34D399',
    hint: '#A7F3D0',
    cancelBoxBg: '#DC2626',
    cancelBoxBorder: '#FB7185',
    cancelPanelBg: 'rgba(45,18,22,0.96)',
    cancelPanelBorder: 'rgba(251,113,133,0.38)',
    cancelWaveBar: '#FB7185',
    cancelHint: '#FDA4AF',
  },
};

export const PALETTES: Record<ResolvedTheme, Palette> = {
  light: lightColors,
  seaside: seasideColors,
  dark: darkColors,
  deepy: deepyColors,
  violet: violetColors,
  emerald: emeraldColors,
};

export function isDarkResolvedTheme(resolved: ResolvedTheme): boolean {
  return resolved === 'dark' || resolved === 'deepy' || resolved === 'violet' || resolved === 'emerald';
}

export interface Semantic {
  surface: string;
  sidebar: string;
  sidebarHover: string;
  sidebarActive: string;
  surfaceRaised: string;
  card: string;
  cardStrong: string;
  cardPressed: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  textCaption: string;
  accent: string;
  accentStrong: string;
  accentSoft: string;
  brand: string;
  brandSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  link: string;
  codeBlock: string;
  codeInline: string;
}

export function deriveSemantic(c: Palette): Semantic {
  return {
    surface: c.bg,
    sidebar: c.bgElevated,
    sidebarHover: c.glassStrong,
    sidebarActive: c.glassPressed,
    surfaceRaised: c.bgElevated,
    card: c.glass,
    cardStrong: c.glassStrong,
    cardPressed: c.glassPressed,
    border: c.border,
    borderStrong: c.borderStrong,
    textPrimary: c.text,
    textSecondary: c.textDim,
    textTertiary: c.textFaint,
    textCaption: c.textFaint,
    accent: c.blue,
    accentStrong: c.blueHover,
    accentSoft: c.blueSoft,
    brand: c.gold,
    brandSoft: c.goldSoft,
    success: c.ok,
    successSoft: c.okSoft,
    warning: c.warn,
    warningSoft: c.warnSoft,
    danger: c.danger,
    dangerSoft: c.dangerSoft,
    link: c.blue,
    codeBlock: c.codeBlock,
    codeInline: c.codeInline,
  };
}

export const lightSemantic = deriveSemantic(lightColors);
export const darkSemantic = deriveSemantic(darkColors);

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && THEME_MODE_ORDER.includes(value as ThemeMode);
}

/** 计算 `#RRGGBB` 相对亮度与对比度，供单元测试核验所有预设主题的文字可读性。 */
export function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string): number => {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const lin = (v: number): number => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const l1 = lum(hexA);
  const l2 = lum(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}
