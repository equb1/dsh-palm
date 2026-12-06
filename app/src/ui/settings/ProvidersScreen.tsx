import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { deepSeekVoiceLabel } from '../../engine/light/speech';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { useStackPressRetentionOffset } from '../components/ScreenStack';
import { ProvidersCard } from '../ProvidersCard';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

const DEEPSEEK_KEY_REF = 'DEEPSEEK_API_KEY';

/**
 * U4 二级页：模型与 API Key（合并原「API Key（备选）」与「模型提供商」）。
 *
 * 上方统一配置 DeepSeek 官方 API Key（一次保存，快速/完整模式与官方朗读全同步）；
 * 下方管理第三方 / 自定义模型提供商（双引擎双向同步）。
 * 语音输入、朗读音色与离线模型已独立至「设置 → 语音与朗读」。
 */
export function ProvidersScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const styles = useThemedStyles(createStyles);
  const kbScroll = useKeyboardScrollAssist();

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>模型与 API Key</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid
        style={styles.body}
        scrollRef={kbScroll.scrollRef}
        scrollOffsetY={kbScroll.scrollOffsetY}
      >
        <ScrollView
          ref={kbScroll.scrollRef}
          onScroll={kbScroll.onScroll}
          scrollEventThrottle={8}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          <DeepSeekKeyCard />
          <ProvidersCard />
          {Boolean(state.error) ? (
            <Pressable onPress={() => store.clearError()}>
              <Text style={styles.error}>{state.error}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

function DeepSeekKeyCard(): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [key, setKey] = React.useState('');
  const [saved, setSaved] = React.useState(false);

  const status = state.credentials[DEEPSEEK_KEY_REF];
  const configured = status?.configured === true || state.hasDeepSeekKey;
  const [showKey, setShowKey] = React.useState(!configured);
  const pressRetentionOffset = useStackPressRetentionOffset();

  const save = async (value: string): Promise<void> => {
    const ok = await store.saveCredential(DEEPSEEK_KEY_REF, value);
    if (ok) {
      setKey('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  return (
    <View style={styles.card}>
      <Pressable
        style={styles.rowTop}
        accessibilityRole="button"
        accessibilityLabel="展开或收起 DeepSeek API Key"
        pressRetentionOffset={pressRetentionOffset}
        onPress={() => setShowKey((v) => !v)}
      >
        <Text style={styles.cardTitle}>DeepSeek API Key</Text>
        <View style={styles.rowRight}>
          <Pill>
            <Text style={[styles.status, configured && { color: palette.ok }]}>
              {configured ? '已配置' : '未配置'}
            </Text>
          </Pill>
          <Text style={styles.chevron}>{showKey ? '▾' : '▸'}</Text>
        </View>
      </Pressable>

      {showKey ? (
        <>
          <Text style={styles.hint}>
            只需配置一次 DeepSeek sk-... Key：自动同步至对话、本地运行环境与官方朗读，无需重复配置。
          </Text>
          <TextInput
            style={styles.input}
            value={key}
            onChangeText={setKey}
            placeholder={configured ? '已配置 · 粘贴新 Key 可覆盖' : 'sk-…'}
            placeholderTextColor={palette.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            accessibilityLabel="DeepSeek API Key"
          />
          <View style={styles.actions}>
            <Btn
              label={saved ? '已保存' : configured ? '更换' : '保存'}
              onPress={() => void save(key)}
              disabled={key.trim().length === 0}
              style={{ flex: 1 }}
            />
            <Btn
              label="清除"
              kind="ghost"
              onPress={() => void save('')}
              disabled={!configured}
              style={{ flex: 1 }}
            />
          </View>
        </>
      ) : (
        <>
          <Text style={styles.hint}>
            {configured
              ? state.hasDeepSeekKey
                ? '已配置且全应用自动同步（对话 / 本地运行环境 / 官方朗读共用同一把 Key）。'
                : '当前仅宿主侧存有旧版 Key；点下方「更换 API Key」重新保存一次即可在对话与朗读中自动复用。'
              : '未登录官方账号时，可直接填标准 DeepSeek API Key 用于对话与朗读。'}
          </Text>
          <View style={styles.actions}>
            <Btn
              label={configured ? '更换 API Key' : '填写 API Key'}
              onPress={() => setShowKey(true)}
              style={{ flex: 1 }}
            />
          </View>
        </>
      )}

      {state.hasDeepSeekKey ? (
        <Pressable
          accessibilityRole="button"
          pressRetentionOffset={pressRetentionOffset}
          onPress={() => store.openVoiceApiSettings()}
          style={({ pressed }) => [styles.voiceJumpRow, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.voiceJumpText}>
            已解锁官方朗读（当前：{deepSeekVoiceLabel(state.ttsVoice)}）· 前往「语音与朗读」切换音色 ›
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
    body: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    scroll: { padding: space.lg, gap: 12, paddingBottom: space.xxl },
    error: { color: c.danger, fontSize: 12, paddingHorizontal: space.xs },
    card: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: space.sm,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    rowRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    chevron: { color: c.textFaint, fontSize: 12 },
    cardTitle: { color: c.text, fontSize: 14, fontWeight: '700' },
    status: { color: c.textFaint, fontSize: 11, fontWeight: '600' },
    hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    input: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: c.text,
      fontSize: 13,
    },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: 4 },
    voiceJumpRow: {
      paddingTop: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    voiceJumpText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
      lineHeight: 17,
    },
  });
