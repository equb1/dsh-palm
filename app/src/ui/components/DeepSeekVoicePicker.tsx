import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  DEEPSEEK_TTS_VOICES,
  type DeepSeekVoiceId,
} from '../../engine/light/speech';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { store } from '../useStore';
import { BrandIcon } from './BrandIcon';
import { useStackPressRetentionOffset } from './ScreenStack';

/**
 * DeepSeek 官方朗读音色二级选项（配置好 DeepSeek API Key 后自动浮现）：
 *  - 女声（stella · 清澈自然）
 *  - 男声（tide · 沉稳清晰）
 * 点击即时保存并在所有会话生效。
 */
export function DeepSeekVoicePicker({
  value,
  embedded = false,
}: {
  value: DeepSeekVoiceId;
  embedded?: boolean;
}): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();

  const onSelect = (id: DeepSeekVoiceId): void => {
    if (id === value) return;
    void store.setTtsVoice(id);
  };

  return (
    <View style={embedded ? styles.embeddedRoot : styles.card}>
      <View style={styles.head}>
        <View style={styles.headLeft}>
          <BrandIcon name="volume" size={14} color={c.blue} />
          <Text style={styles.title}>朗读音色</Text>
        </View>
        <Text style={styles.subBadge}>即时生效</Text>
      </View>
      <Text style={styles.hint}>
        流式语音合成 · 边下边播，同一条回复再次点击可本地秒播。
      </Text>
      <View style={styles.grid}>
        {DEEPSEEK_TTS_VOICES.map((voice) => {
          const active = value === voice.id;
          return (
            <Pressable
              key={voice.id}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={voice.label}
              pressRetentionOffset={pressRetentionOffset}
              onPress={() => onSelect(voice.id)}
              style={({ pressed }) => [
                styles.option,
                active && styles.optionActive,
                pressed && { opacity: 0.78 },
              ]}
            >
              <View style={styles.optionTop}>
                <Text style={[styles.optionLabel, active && styles.optionLabelActive]}>
                  {voice.label}
                </Text>
                <View style={{ flex: 1 }} />
                {active ? (
                  <View style={styles.checkCircle}>
                    <BrandIcon name="check" size={11} color="#ffffff" />
                  </View>
                ) : (
                  <View style={styles.uncheckCircle} />
                )}
              </View>
              <Text style={styles.optionTagline}>{voice.tagline}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: 8,
    },
    embeddedRoot: {
      marginTop: 4,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      gap: 8,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    headLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    title: {
      color: c.text,
      fontSize: 13.5,
      fontWeight: '700',
    },
    subBadge: {
      color: c.textFaint,
      fontSize: 11,
    },
    hint: {
      color: c.textDim,
      fontSize: 12,
      lineHeight: 17,
    },
    grid: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 2,
    },
    option: {
      flex: 1,
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      paddingHorizontal: 11,
      paddingVertical: 10,
      gap: 5,
    },
    optionActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    optionTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    optionLabel: {
      color: c.text,
      fontSize: 14,
      fontWeight: '700',
    },
    optionLabelActive: {
      color: c.blue,
    },
    genderPill: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.pill,
      backgroundColor: c.bgElevated,
    },
    genderPillActive: {
      backgroundColor: c.glassStrong,
    },
    genderText: {
      color: c.textDim,
      fontSize: 10.5,
      fontWeight: '600',
    },
    genderTextActive: {
      color: c.blue,
    },
    optionTagline: {
      color: c.textDim,
      fontSize: 11.5,
      lineHeight: 15,
    },
    checkCircle: {
      width: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: c.blue,
      alignItems: 'center',
      justifyContent: 'center',
    },
    uncheckCircle: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
    },
  });
