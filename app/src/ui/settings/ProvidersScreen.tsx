import React from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { offlineAsrAvailable, type OfflineAsrStatus } from '../../lib/audio';
import { SPEECH_PROVIDER_PRESETS } from '../../engine/light/speech';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { ProvidersCard } from '../ProvidersCard';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

/**
 * U4 二级页：模型提供商。
 *
 * 上方保留主对话模型提供商卡片；下方提供独立的「语音转文字（自用 API Key）」卡片，
 * 不覆盖主聊天模型（兼容完整模式 / DeepSeek 账号模式 / 连电脑模式）。
 */
export function ProvidersScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const styles = useThemedStyles(createStyles);
  const kbScroll = useKeyboardScrollAssist();

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>模型提供商</Text>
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
          <ProvidersCard />
          <VoiceAsrCard current={state.speechConfig} />
          <OfflineAsrCard status={state.offlineAsrStatus} />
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

function VoiceAsrCard({
  current,
}: {
  current: { baseURL: string; model: string; hasApiKey: boolean } | null;
}): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [baseURL, setBaseURL] = React.useState(
    current?.baseURL ?? SPEECH_PROVIDER_PRESETS[0]!.baseURL,
  );
  const [model, setModel] = React.useState(current?.model ?? SPEECH_PROVIDER_PRESETS[0]!.model);
  const [apiKey, setApiKey] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (current) {
      setBaseURL(current.baseURL);
      setModel(current.model);
    }
  }, [current]);

  const activePreset = SPEECH_PROVIDER_PRESETS.find(
    (p) => p.baseURL.toLowerCase() === baseURL.trim().replace(/\/+$/, '').toLowerCase(),
  );

  const onSave = async (): Promise<void> => {
    setErr(null);
    setStatus(null);
    setSaving(true);
    try {
      await store.saveSpeechConfig({ baseURL, apiKey, model });
      setApiKey('');
      setStatus('已保存自用语音 Key · 下次点麦克风直接录音转写（无需系统弹窗）');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const onClear = async (): Promise<void> => {
    setErr(null);
    setStatus(null);
    await store.clearSpeechConfig();
    setApiKey('');
    setStatus('已清除 · 麦克风将默认唤起系统语音输入弹窗');
  };

  return (
    <View style={styles.voiceCard}>
      <View style={styles.voiceHead}>
        <Text style={styles.voiceTitle}>语音转文字 · 自用 API Key（可选）</Text>
        <Pill>
          <Text style={[styles.voiceBadge, current?.hasApiKey && { color: c.ok }]}>
            {current?.hasApiKey ? '已启用直录' : '默认系统弹窗'}
          </Text>
        </Pill>
      </View>
      <Text style={styles.voiceSub}>
        默认点击麦克风会唤起手机系统语音弹窗（免 Key）。如需应用内免弹窗高精转写，可填入自己的免费或付费语音 API Key（不影响当前对话模型）。
      </Text>

      <View style={styles.presetRow}>
        {SPEECH_PROVIDER_PRESETS.map((preset) => {
          const picked = activePreset?.id === preset.id;
          return (
            <Pressable
              key={preset.id}
              accessibilityRole="button"
              onPress={() => {
                setBaseURL(preset.baseURL);
                setModel(preset.model);
                setErr(null);
                setStatus(null);
              }}
              style={({ pressed }) => [
                styles.presetChip,
                picked && styles.presetChipActive,
                pressed && { opacity: 0.72 },
              ]}
            >
              <Text style={[styles.presetChipText, picked && styles.presetChipTextActive]}>
                {preset.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {activePreset ? <Text style={styles.presetHint}>{activePreset.hint}</Text> : null}

      <Text style={styles.fieldLabel}>Base URL</Text>
      <TextInput
        value={baseURL}
        onChangeText={setBaseURL}
        placeholder="https://api.siliconflow.cn/v1"
        placeholderTextColor={c.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />

      {activePreset?.id !== 'deepseek' ? (
        <>
          <Text style={styles.fieldLabel}>语音模型</Text>
          <TextInput
            value={model}
            onChangeText={setModel}
            placeholder="FunAudioLLM/SenseVoiceSmall"
            placeholderTextColor={c.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />
        </>
      ) : null}

      <Text style={styles.fieldLabel}>
        {current?.hasApiKey ? '更换 API Key（留空即保持现有密钥）' : 'API Key'}
      </Text>
      <TextInput
        value={apiKey}
        onChangeText={setApiKey}
        placeholder={current?.hasApiKey ? '已配置，输入新 Key 可覆盖' : 'sk-...'}
        placeholderTextColor={c.textFaint}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />

      {err ? <Text style={styles.voiceErr}>{err}</Text> : null}
      {status ? <Text style={styles.voiceOk}>{status}</Text> : null}

      <View style={styles.voiceActions}>
        <Btn
          label={saving ? '保存中…' : '保存语音配置'}
          onPress={() => void onSave()}
          disabled={saving}
          style={{ flex: 1 }}
        />
        {current?.hasApiKey ? (
          <Btn
            label="恢复系统弹窗"
            kind="ghost"
            onPress={() => void onClear()}
            disabled={saving}
          />
        ) : null}
      </View>
    </View>
  );
}

function OfflineAsrCard({ status }: { status: OfflineAsrStatus | null }): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);

  React.useEffect(() => {
    void store.refreshOfflineAsrStatus();
  }, []);

  const installed = Boolean(status?.installed);
  const enabled = Boolean(status?.enabled);
  const downloading = Boolean(status?.downloading);
  const progress = Math.max(0, Math.min(100, Math.round(status?.progress ?? 0)));
  const totalMb = ((status?.totalBytes || 239_233_841) / (1024 * 1024)).toFixed(0);
  const doneMb = ((status?.bytesDownloaded || 0) / (1024 * 1024)).toFixed(1);

  const badgeText = downloading
    ? `下载中 ${progress}%`
    : installed && enabled
      ? '已启用'
      : installed
        ? '已下载（未启用）'
        : `未下载 (~${totalMb} MB)`;

  const badgeColor = downloading
    ? c.blue
    : installed && enabled
      ? c.ok
      : c.textFaint;

  const confirmDelete = () => {
    Alert.alert('删除离线语音模型', '确认删除本地 SenseVoice 模型文件以释放约 228 MB 空间？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void store.deleteOfflineAsrModel();
        },
      },
    ]);
  };

  return (
    <View style={styles.voiceCard}>
      <View style={styles.voiceHead}>
        <Text style={styles.voiceTitle}>本地离线语音识别 (SenseVoice)</Text>
        <Pill>
          <Text style={[styles.voiceBadge, { color: badgeColor }]}>{badgeText}</Text>
        </Pill>
      </View>
      <Text style={styles.voiceSub}>
        基于 sherpa-onnx + SenseVoiceSmall (int8) 在端侧离线识别中英文语音；未填云端 ASR Key（例如账号登录模式）且已启用时将优先使用离线模型，无需系统弹窗与网络。
      </Text>

      {!offlineAsrAvailable && !status ? (
        <Text style={styles.presetHint}>
          当前安装包尚未内置 sherpa-onnx 原生模块，重新打包 Android 安装包后即可下载并启用离线模型。
        </Text>
      ) : null}

      {downloading ? (
        <View style={styles.offlineProgressBox}>
          <View style={styles.offlineProgressTrack}>
            <View
              style={[
                styles.offlineProgressFill,
                { width: `${Math.max(3, progress)}%`, backgroundColor: c.blue },
              ]}
            />
          </View>
          <Text style={styles.presetHint}>
            正在下载模型与词表：{doneMb} MB / {totalMb} MB ({progress}%)
          </Text>
          <View style={styles.voiceActions}>
            <Btn
              label="取消下载"
              kind="ghost"
              onPress={() => void store.cancelOfflineAsrDownload()}
            />
          </View>
        </View>
      ) : null}

      {installed && !downloading ? (
        <>
          <View style={styles.offlineToggleRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.fieldLabel}>启用离线语音输入</Text>
              <Text style={styles.presetHint}>
                {status?.loaded ? '模型已预热驻留内存' : '按住说话时按需加载（闲置 5 分钟自动释放）'}
              </Text>
            </View>
            <Switch
              value={enabled}
              onValueChange={(v) => void store.setOfflineAsrEnabled(v)}
              trackColor={{ false: c.glassStrong, true: c.blue }}
              thumbColor={c.bg}
            />
          </View>
          <View style={styles.voiceActions}>
            <Btn label="删除本地模型" kind="danger" onPress={confirmDelete} />
          </View>
        </>
      ) : null}

      {!installed && !downloading && (offlineAsrAvailable || status) ? (
        <View style={styles.voiceActions}>
          <Btn
            label={`下载 SenseVoice 离线模型 (~${totalMb} MB)`}
            kind="primary"
            onPress={() => void store.downloadOfflineAsrModel()}
          />
        </View>
      ) : null}

      {status?.error ? <Text style={styles.voiceErr}>{status.error}</Text> : null}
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
    voiceCard: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.lg,
      gap: 10,
    },
    voiceHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    voiceTitle: {
      flex: 1,
      color: c.text,
      fontSize: 15,
      fontWeight: '700',
    },
    voiceBadge: {
      fontSize: 11,
      fontWeight: '600',
      color: c.textDim,
    },
    voiceSub: {
      color: c.textDim,
      fontSize: 12.5,
      lineHeight: 18,
    },
    presetRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 7,
      marginTop: 2,
    },
    presetChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    presetChipActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.infoBorder,
    },
    presetChipText: {
      color: c.textDim,
      fontSize: 12,
      fontWeight: '500',
    },
    presetChipTextActive: {
      color: c.blue,
      fontWeight: '600',
    },
    presetHint: {
      color: c.textFaint,
      fontSize: 11.5,
      lineHeight: 16,
    },
    fieldLabel: {
      color: c.textDim,
      fontSize: 12,
      fontWeight: '600',
      marginTop: 2,
    },
    input: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 9,
      color: c.text,
      fontSize: 13,
    },
    voiceErr: {
      color: c.danger,
      fontSize: 12,
    },
    voiceOk: {
      color: c.ok,
      fontSize: 12,
    },
    voiceActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 4,
    },
    offlineProgressBox: {
      gap: 6,
    },
    offlineProgressTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: c.glassStrong,
      overflow: 'hidden',
    },
    offlineProgressFill: {
      height: '100%',
      borderRadius: 3,
    },
    offlineToggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingTop: 2,
    },
  });
