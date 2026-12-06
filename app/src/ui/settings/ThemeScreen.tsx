import React from 'react';
import {
  Clipboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { store, useStore } from '../useStore';
import { IconButton } from '../parts';
import { BrandIcon, type BrandIconName } from '../components';
import { useStackPressRetentionOffset } from '../components/ScreenStack';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  PALETTES,
  THEME_LABELS,
  type ThemeMode,
} from '../theme/palette';

interface ThemeOptionMeta {
  id: ThemeMode;
  title: string;
  hint: string;
  icon: BrandIconName;
  swatches: [string, string, string];
  badge?: string;
}

const OPTIONS: ThemeOptionMeta[] = [
  {
    id: 'system',
    title: THEME_LABELS.system,
    hint: '跟随系统深浅色自动切换',
    icon: 'moon',
    swatches: ['#FFFFFF', '#2563EB', '#0D1117'],
  },
  {
    id: 'seaside',
    title: `${THEME_LABELS.seaside} · 海岸动态`,
    hint: '晴空淡蓝、轻柔海浪与暖沙海岸线，低饱和不遮字',
    icon: 'globe',
    swatches: ['#F3FAFE', '#0284C7', '#EAD0A0'],
    badge: '动态',
  },
  {
    id: 'light',
    title: `${THEME_LABELS.light} · 素雅浅色`,
    hint: '清晰高对比素白纸感，长时间阅读清爽不累眼',
    icon: 'sparkles',
    swatches: ['#FFFFFF', '#2563EB', '#EAF2FF'],
  },
  {
    id: 'dark',
    title: `${THEME_LABELS.dark} · 护眼暗夜`,
    hint: '柔和深炭黑底色，夜间与低光环境专注读写',
    icon: 'moon',
    swatches: ['#0D1117', '#60A5FA', '#172840'],
  },
  {
    id: 'deepy',
    title: `${THEME_LABELS.deepy} · Deepy`,
    hint: '深潜海蓝配天青高亮，灵感源自 DSH 品牌主色',
    icon: 'orbit',
    swatches: ['#071324', '#38BDF8', '#11325A'],
  },
  {
    id: 'violet',
    title: `${THEME_LABELS.violet} · 暗夜紫`,
    hint: '暮色丝绒底搭配柔光鸢尾紫强调色',
    icon: 'layers',
    swatches: ['#120E1D', '#A78BFA', '#2D2150'],
  },
  {
    id: 'emerald',
    title: `${THEME_LABELS.emerald} · 自然青`,
    hint: '松烟青黛配温润薄荷绿，沉稳冷静不刺眼',
    icon: 'zap',
    swatches: ['#081915', '#34D399', '#133C31'],
  },
];

export function ThemeScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();
  const [copied, setCopied] = React.useState(false);

  const resolvedPreviewBg =
    state.themeMode === 'system' ? PALETTES.light.bg : PALETTES[state.themeMode].bg;

  const themeJson = JSON.stringify(
    {
      theme: state.themeMode,
      bg: theme.palette.bg,
      bubble: theme.palette.bubble,
      blue: theme.palette.blue,
      text: theme.palette.text,
      previewSurface: resolvedPreviewBg,
    },
    null,
    2,
  );

  const handleCopyJson = () => {
    Clipboard.setString(themeJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>主题与外观</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.sectionLabel}>精选色盘与动态氛围</Text>
          <View style={styles.listCard}>
            {OPTIONS.map((option, index) => {
              const selected = state.themeMode === option.id;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={option.title}
                  pressRetentionOffset={pressRetentionOffset}
                  onPress={() => store.setThemeMode(option.id)}
                  style={({ pressed }) => [
                    styles.optionRow,
                    index < OPTIONS.length - 1 && styles.optionDivider,
                    selected && styles.optionRowActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.swatchStack}>
                    <View
                      style={[
                        styles.swatchMain,
                        { backgroundColor: option.swatches[0], borderColor: theme.palette.borderStrong },
                      ]}
                    >
                      <BrandIcon name={option.icon} size={15} color={option.swatches[1]} strokeWidth={2} />
                    </View>
                    <View style={[styles.swatchDot, { backgroundColor: option.swatches[1] }]} />
                    <View style={[styles.swatchDotSecondary, { backgroundColor: option.swatches[2] }]} />
                  </View>

                  <View style={styles.optionMeta}>
                    <View style={styles.optionTitleRow}>
                      <Text style={styles.optionTitle}>{option.title}</Text>
                      {option.badge ? (
                        <View style={styles.badge}>
                          <Text style={styles.badgeText}>{option.badge}</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.optionHint}>{option.hint}</Text>
                  </View>

                  <View style={styles.checkSlot}>
                    {selected ? (
                      <BrandIcon name="check" size={18} color={theme.palette.blue} strokeWidth={2.4} />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>当前主题 Token</Text>
              <Pressable
                pressRetentionOffset={pressRetentionOffset}
                onPress={handleCopyJson}
                style={styles.copyBtn}
              >
                <Text style={styles.copyBtnText}>{copied ? '已复制' : '复制配置'}</Text>
              </Pressable>
            </View>
            <Text style={styles.cardHint}>
              色板已对正文与次级文字做 WCAG 对比度校准；碧海晴空主题会在导航底层呈低透明动态海浪与暖沙。
            </Text>
            <View style={styles.jsonBox}>
              <TextInput
                value={themeJson}
                editable={false}
                multiline
                style={styles.jsonText}
              />
            </View>
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = ({ palette: c, resolved }: Theme) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: resolved === 'seaside' ? 'transparent' : c.bg,
      paddingTop: topInset,
    },
    body: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    scroll: { padding: space.lg, gap: 14, paddingBottom: space.xxl },
    sectionLabel: {
      color: c.textFaint,
      fontSize: 12,
      fontWeight: '600',
      paddingHorizontal: 4,
    },
    listCard: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
    },
    optionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: space.md,
      paddingVertical: 13,
      gap: 12,
    },
    optionDivider: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    optionRowActive: {
      backgroundColor: c.blueSoft,
    },
    swatchStack: {
      width: 44,
      height: 36,
      position: 'relative',
      justifyContent: 'center',
    },
    swatchMain: {
      width: 32,
      height: 32,
      borderRadius: 10,
      borderWidth: StyleSheet.hairlineWidth,
      alignItems: 'center',
      justifyContent: 'center',
    },
    swatchDot: {
      position: 'absolute',
      right: 2,
      top: 4,
      width: 12,
      height: 12,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: c.bg,
    },
    swatchDotSecondary: {
      position: 'absolute',
      right: 2,
      bottom: 4,
      width: 12,
      height: 12,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: c.bg,
    },
    optionMeta: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    optionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    optionTitle: {
      color: c.text,
      fontSize: 14.5,
      fontWeight: '600',
    },
    optionHint: {
      color: c.textDim,
      fontSize: 12,
      lineHeight: 17,
    },
    badge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    badgeText: {
      color: c.blue,
      fontSize: 10.5,
      fontWeight: '600',
    },
    checkSlot: {
      width: 24,
      alignItems: 'flex-end',
    },
    pressed: { opacity: 0.72 },
    card: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: 8,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    cardTitle: {
      color: c.text,
      fontSize: 13.5,
      fontWeight: '600',
    },
    copyBtn: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    copyBtnText: {
      color: c.blue,
      fontSize: 11,
      fontWeight: '600',
    },
    cardHint: {
      color: c.textDim,
      fontSize: 12,
      lineHeight: 18,
    },
    jsonBox: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.sm,
      padding: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    jsonText: {
      fontFamily: 'monospace',
      fontSize: 11,
      color: c.textFaint,
      lineHeight: 16,
    },
  });
