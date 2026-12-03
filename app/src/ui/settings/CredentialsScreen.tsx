import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { DeepSeekVoicePicker } from '../components/DeepSeekVoicePicker';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

const REF = 'DEEPSEEK_API_KEY';

/**
 * U4 二级页：API Key（备选）。
 *
 * 从设置首页的 Key 卡搬来：展开/收起、输入、保存/更换/清除。
 * Key 写给宿主，手机不保存——本机模式下宿主就是这台手机。
 */
export function CredentialsScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const kbScroll = useKeyboardScrollAssist();
  const [key, setKey] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const status = state.credentials[REF];
  const configured = status?.configured === true || state.hasDeepSeekKey;
  const isLight = state.engineKind === 'light';
  /** 未配置时直接展开输入框方便填 Key；已配置时默认收起 */
  const [showKey, setShowKey] = React.useState(!configured);

  const save = async (value: string): Promise<void> => {
    const ok = await store.saveCredential(REF, value);
    if (ok) {
      setKey('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>API Key（备选）</Text>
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
          <View style={styles.card}>
            <Pressable
              style={styles.rowTop}
              accessibilityRole="button"
              accessibilityLabel="展开或收起 API Key"
              onPress={() => setShowKey((v) => !v)}
            >
              <Text style={styles.cardTitle}>DeepSeek API Key（备选）</Text>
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
                  {isLight
                    ? '只需配置一次 DeepSeek sk-... Key：自动加密保存在本机，并在快速模式、完整模式与 DeepSeek 语音朗读/输入间全模式同步。'
                    : '只需配置一次 DeepSeek sk-... Key：写入当前宿主并同步至本机安全存储，切换快速模式与使用语音朗读时无需重复填写。'}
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
                  accessibilityLabel="API Key"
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
                      ? '已配置且已全模式同步（快速模式 / 完整模式 / 语音朗读共用同一把 Key）。'
                      : '当前仅宿主侧已存旧版 Key；如需在快速模式与语音朗读中自动复用，点下方「更换 API Key」重新粘贴保存一次即可。'
                    : '配置标准 DeepSeek API Key 后，可用于对话模型以及官方语音朗读。'}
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
          </View>

          {state.hasDeepSeekKey ? (
            <DeepSeekVoicePicker value={state.ttsVoice} />
          ) : null}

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
    cardTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
    status: { color: c.textFaint, fontSize: 11 },
    hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    input: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: c.text,
      fontSize: 13,
    },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: 4 },
    error: { color: c.danger, fontSize: 12, paddingHorizontal: space.xs },
  });
