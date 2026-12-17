import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { BrandIcon } from './BrandIcon';
import { FadeSlidePresence } from './MotionPrimitives';
import { store, useStore } from '../useStore';
import { radius, space, typography, useTheme, useThemedStyles, type Theme } from '../theme';

/**
 * 截屏感知轻浮条：检测到系统截屏后贴在输入框上方，一键附上当前截屏提问或打开相册挑选。
 */
export function ScreenshotPromptBanner(): React.ReactElement | null {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const shot = state.recentScreenshot;

  return (
    <FadeSlidePresence visible={Boolean(shot)} direction="up" distance={8}>
      {shot ? (
      <View style={styles.banner}>
      {shot.uri ? (
        <Image source={{ uri: shot.uri }} style={styles.thumb} resizeMode="cover" />
      ) : (
        <View style={styles.iconBox}>
          <BrandIcon name="image" size={16} color={palette.blue} strokeWidth={2} />
        </View>
      )}
      <View style={styles.meta}>
        <Text numberOfLines={1} style={styles.title}>
          {shot.name ? `刚截了图：${shot.name}` : '检测到刚刚截了一张屏'}
        </Text>
        <Text numberOfLines={1} style={styles.hint}>
          {shot.uri ? '点击右侧直接附加到本次提问' : '点击可快速从相册选中刚刚的截屏'}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={shot.uri ? '附上截屏' : '选截屏图'}
        onPress={() => void store.attachRecentScreenshot()}
        style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
      >
        <Text style={styles.actionText}>{shot.uri ? '附上截屏' : '选截屏图'}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="忽略截屏提示"
        hitSlop={8}
        onPress={() => store.dismissScreenshotPrompt()}
        style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
      >
        <BrandIcon name="close" size={14} color={palette.textFaint} strokeWidth={2.2} />
      </Pressable>
    </View>
      ) : null}
    </FadeSlidePresence>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: space.lg,
      marginBottom: 6,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: radius.lg,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      shadowColor: c.shadow,
      shadowOpacity: 0.08,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
      elevation: 3,
    },
    thumb: {
      width: 34,
      height: 34,
      borderRadius: 8,
      backgroundColor: c.glassStrong,
    },
    iconBox: {
      width: 34,
      height: 34,
      borderRadius: 8,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    meta: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      ...typography.caption,
      fontWeight: '600',
      color: c.text,
    },
    hint: {
      ...typography.micro,
      color: c.textDim,
      marginTop: 1,
    },
    actionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    actionText: {
      ...typography.caption,
      fontWeight: '600',
      color: c.blue,
    },
    closeBtn: {
      padding: 4,
    },
    pressed: { opacity: 0.72 },
  });
