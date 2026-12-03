import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BottomSheet, BrandIcon } from '../components';
import { Btn } from '../parts';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { store } from '../useStore';

/**
 * 未配置 DeepSeek API Key 时点击「朗读」弹出的温和引导弹窗。
 * 替代旧版生硬红条，清晰说明“朗读与对话共用同一把 DeepSeek API Key，一次配置全模式通用”，
 * 并提供一键直达设置页入口。
 */
export function TtsSetupModal({ visible }: { visible: boolean }): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);

  const onClose = (): void => {
    store.dismissTtsSetupModal();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} sheetStyle={styles.sheet}>
      <View style={styles.content}>
        <View style={styles.heroRow}>
          <View style={styles.heroIcon}>
            <BrandIcon name="volume" size={22} color={c.blue} />
          </View>
          <View style={styles.heroText}>
            <Text style={styles.title}>配置 DeepSeek API Key 开启朗读</Text>
            <Text style={styles.subtitle}>支持流式秒播 · 海星女声 / 暗潮男声自由切换</Text>
          </View>
        </View>

        <View style={styles.infoBox}>
          <View style={styles.bulletRow}>
            <BrandIcon name="key" size={14} color={c.blue} />
            <Text style={styles.bulletText}>
              <Text style={styles.bulletBold}>无需单独买语音 Key：</Text>
              朗读直接复用你的标准 DeepSeek API Key（sk-...），配置一次后快速模式与完整模式自动同步。
            </Text>
          </View>
          <View style={styles.bulletRow}>
            <BrandIcon name="sparkles" size={14} color={c.blue} />
            <Text style={styles.bulletText}>
              <Text style={styles.bulletBold}>配置后解锁音色选择：</Text>
              保存 DeepSeek Key 后即可在设置中自由切换「海星（女声）」与「暗潮（男声）」。
            </Text>
          </View>
          <View style={styles.bulletRow}>
            <BrandIcon name="info" size={14} color={c.textDim} />
            <Text style={styles.bulletMuted}>
              当前未检测到可用的 DeepSeek API Key（账号 OAuth 登录或其他第三方模型 Key 暂不支持 DeepSeek 官方朗读接口）。
            </Text>
          </View>
        </View>

        <View style={styles.actions}>
          <Btn
            label="前往配置 DeepSeek API Key"
            kind="primary"
            onPress={() => store.openTtsKeySettings()}
          />
          <View style={styles.secondaryRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => store.openVoiceApiSettings()}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.secondaryBtnText}>查看模型与语音设置</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.dismissText}>稍后再说</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </BottomSheet>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    sheet: {
      paddingHorizontal: space.lg,
      paddingTop: space.sm,
      paddingBottom: space.xl,
    },
    content: {
      gap: 14,
    },
    heroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    heroIcon: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    heroText: {
      flex: 1,
      gap: 2,
    },
    title: {
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
    },
    subtitle: {
      color: c.textDim,
      fontSize: 12.5,
    },
    infoBox: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: 10,
    },
    bulletRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 9,
    },
    bulletText: {
      flex: 1,
      color: c.text,
      fontSize: 12.5,
      lineHeight: 18,
    },
    bulletBold: {
      fontWeight: '700',
    },
    bulletMuted: {
      flex: 1,
      color: c.textDim,
      fontSize: 12,
      lineHeight: 17,
    },
    actions: {
      gap: 10,
      marginTop: 2,
    },
    secondaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    secondaryBtn: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
    },
    secondaryBtnText: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    dismissText: {
      color: c.textDim,
      fontSize: 13,
      fontWeight: '500',
    },
  });
