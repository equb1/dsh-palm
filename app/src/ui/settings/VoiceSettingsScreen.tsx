import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

import { offlineAsrAvailable, type OfflineAsrStatus } from '../../lib/audio';
import { classifyVoiceError } from '../../lib/voiceErrors';
import {
  SPEECH_PROVIDER_PRESETS,
  type DeepSeekVoiceId,
  type VoiceReadinessSummary,
} from '../../engine/light/speech';
import { showAppDialog } from '../../lib/uiDialog';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { BrandIcon } from '../components/BrandIcon';
import { useStackPressRetentionOffset } from '../components/ScreenStack';
import { DeepSeekVoicePicker } from '../components/DeepSeekVoicePicker';
import { AnimatedChevron, SmoothCollapse } from '../components/MotionPrimitives';
import { VoiceFeedbackCard } from '../components/VoiceFeedbackCard';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

const THIRD_PARTY_STT_PRESETS = SPEECH_PROVIDER_PRESETS.filter((p) => p.id !== 'deepseek');

/**
 * 独立二级页：语音与朗读。
 *
 * 集中管理全部语音能力，与「模型与 API Key」职责清晰分离：
 *  1. 当前语音能力总览 + 会话朗读音色（女声 / 男声，检测到已配 DeepSeek Key 自动解锁）
 *  2. 本地离线语音识别（SenseVoice，魔搭国内镜像下载 + 断点续传，免 Key 免网）
 *  3. 云端语音转文字 · 自用 API Key（可选，硅基流动免费 SenseVoice / Groq / 自定义兼容）
 */
export function VoiceSettingsScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const styles = useThemedStyles(createStyles);
  const kbScroll = useKeyboardScrollAssist();

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>语音与朗读</Text>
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
          <VoiceOverviewCard
            readiness={state.voiceReadiness}
            hasDeepSeekKey={state.hasDeepSeekKey}
            ttsVoice={state.ttsVoice}
          />
          <OfflineAsrCard status={state.offlineAsrStatus} />
          <VoiceAsrCard
            current={state.speechConfig}
            hasDeepSeekKey={state.hasDeepSeekKey}
            offlineReady={Boolean(state.offlineAsrStatus?.readyForUse)}
          />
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

function VoiceOverviewCard({
  readiness,
  hasDeepSeekKey,
  ttsVoice,
}: {
  readiness: VoiceReadinessSummary;
  hasDeepSeekKey: boolean;
  ttsVoice: DeepSeekVoiceId;
}): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();

  return (
    <View style={styles.voiceCard}>
      <View style={styles.voiceHead}>
        <Text style={styles.voiceTitle}>当前语音能力总览</Text>
        <Pill>
          <Text style={[styles.voiceBadge, hasDeepSeekKey && { color: c.ok }]}>
            {hasDeepSeekKey ? '全模式同步' : '按需配置'}
          </Text>
        </Pill>
      </View>

      <View style={styles.overviewRows}>
        <View style={styles.overviewRow}>
          <View style={[styles.overviewIcon, { backgroundColor: c.blueSoft }]}>
            <BrandIcon name="mic" size={14} color={c.blue} />
          </View>
          <View style={styles.overviewBody}>
            <View style={styles.overviewTop}>
              <Text style={styles.overviewLabel}>语音输入（识别）</Text>
              <Text style={[styles.overviewStatus, { color: c.ok }]}>{readiness.asr.label}</Text>
            </View>
            <Text style={styles.overviewDetail}>{readiness.asr.detail}</Text>
          </View>
        </View>

        <View style={styles.overviewDivider} />

        <View style={styles.overviewRow}>
          <View
            style={[
              styles.overviewIcon,
              { backgroundColor: readiness.tts.ready ? c.blueSoft : c.glassStrong },
            ]}
          >
            <BrandIcon
              name="volume"
              size={14}
              color={readiness.tts.ready ? c.blue : c.textDim}
            />
          </View>
          <View style={styles.overviewBody}>
            <View style={styles.overviewTop}>
              <Text style={styles.overviewLabel}>会话朗读（TTS）</Text>
              <Text
                style={[
                  styles.overviewStatus,
                  { color: readiness.tts.ready ? c.ok : c.textDim },
                ]}
              >
                {readiness.tts.label}
              </Text>
            </View>
            <Text style={styles.overviewDetail}>{readiness.tts.detail}</Text>
            {!readiness.tts.ready ? (
              <Pressable
                accessibilityRole="button"
                pressRetentionOffset={pressRetentionOffset}
                onPress={() => store.openTtsKeySettings()}
                style={({ pressed }) => [styles.overviewLinkBtn, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.overviewLinkText}>前往「模型与 API Key」配置 DeepSeek Key ›</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

      {hasDeepSeekKey ? <DeepSeekVoicePicker value={ttsVoice} embedded /> : null}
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

  const mirrorLabel = status?.mirrorLabel || '国内镜像';
  const stageLabel =
    status?.stage === 'downloading_tokens'
      ? `正在从${mirrorLabel}下载词表文件…`
      : status?.stage === 'verifying'
        ? '下载完成，正在校验文件完整性 (SHA-256)…'
        : `正在从${mirrorLabel}下载模型：${doneMb} MB / ${totalMb} MB (${progress}%)`;

  const badgeText = downloading
    ? status?.stage === 'verifying'
      ? '校验中…'
      : `下载中 ${progress}%`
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

  const confirmDelete = (): void => {
    showAppDialog({
      title: '删除离线语音模型',
      message: '确认删除本地 SenseVoice 模型文件以释放约 228 MB 空间？',
      actions: [
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void store.deleteOfflineAsrModel();
          },
        },
        { text: '取消', style: 'cancel' },
      ],
    });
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
        基于 sherpa-onnx + SenseVoiceSmall (int8) 在端侧离线识别中英文语音；免 API Key、无需网络，按住说话直接转写。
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
          <Text style={styles.presetHint}>{stageLabel}</Text>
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

      {status?.error ? (
        <VoiceFeedbackCard
          feedback={classifyVoiceError(status.error, 'offline-download')}
          onAction={() => void store.downloadOfflineAsrModel()}
        />
      ) : null}
    </View>
  );
}

function VoiceAsrCard({
  current,
  hasDeepSeekKey,
  offlineReady,
}: {
  current: { baseURL: string; model: string; hasApiKey: boolean } | null;
  hasDeepSeekKey: boolean;
  offlineReady: boolean;
}): React.ReactElement {
  const { palette: c } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();
  const [baseURL, setBaseURL] = React.useState(
    current?.baseURL ?? THIRD_PARTY_STT_PRESETS[0]!.baseURL,
  );
  const [model, setModel] = React.useState(current?.model ?? THIRD_PARTY_STT_PRESETS[0]!.model);
  const [apiKey, setApiKey] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [expanded, setExpanded] = React.useState(Boolean(current?.hasApiKey));

  React.useEffect(() => {
    if (current) {
      setBaseURL(current.baseURL);
      setModel(current.model);
    }
  }, [current]);

  const activePreset = THIRD_PARTY_STT_PRESETS.find(
    (p) => p.baseURL.toLowerCase() === baseURL.trim().replace(/\/+$/, '').toLowerCase(),
  );

  const badgeLabel = current?.hasApiKey
    ? '已启用自用 Key'
    : hasDeepSeekKey
      ? '已复用 DeepSeek Key'
      : offlineReady
        ? '已用离线识别'
        : '可选配置';
  const badgeActive = Boolean(current?.hasApiKey || hasDeepSeekKey || offlineReady);

  const onSave = async (): Promise<void> => {
    setErr(null);
    setStatus(null);
    setSaving(true);
    try {
      await store.saveSpeechConfig({ baseURL, apiKey, model });
      setApiKey('');
      setStatus('已保存云端语音 Key · 下次点麦克风直接录音转写（不影响当前对话模型）');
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
    setStatus('已清除独立语音 Key · 将自动回退至 DeepSeek Key / 离线模型 / 系统语音');
  };

  return (
    <View style={styles.voiceCard}>
      <Pressable
        style={styles.voiceHead}
        accessibilityRole="button"
        pressRetentionOffset={pressRetentionOffset}
        onPress={() => setExpanded((v) => !v)}
      >
        <Text style={styles.voiceTitle}>第三方云端语音转文字（可选）</Text>
        <View style={styles.headRight}>
          <Pill>
            <Text style={[styles.voiceBadge, badgeActive && { color: c.ok }]}>
              {badgeLabel}
            </Text>
          </Pill>
          <AnimatedChevron
            open={expanded}
            size={14}
            color={c.textFaint}
            closedDeg="-90deg"
            openDeg="0deg"
          />
        </View>
      </Pressable>
      <Text style={styles.voiceSub}>
        默认免 Key（支持上方离线 SenseVoice 或系统语音），已有 DeepSeek API Key 时也会自动复用。如需改用硅基流动免费 SenseVoice / Groq Whisper 等第三方转写，可展开配置。
      </Text>

      <SmoothCollapse open={expanded} defaultMaxHeight={420}>
        <View style={{ gap: 10 }}>
          <View style={styles.presetRow}>
            {THIRD_PARTY_STT_PRESETS.map((preset) => {
              const picked = activePreset?.id === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  accessibilityRole="button"
                  pressRetentionOffset={pressRetentionOffset}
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

          {err ? (
            <VoiceFeedbackCard
              feedback={classifyVoiceError(err, 'asr')}
              onDismiss={() => setErr(null)}
            />
          ) : null}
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
                label="清除"
                kind="ghost"
                onPress={() => void onClear()}
                disabled={saving}
              />
            ) : null}
          </View>
        </View>
      </SmoothCollapse>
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
    headRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    chevron: {
      color: c.textFaint,
      fontSize: 12,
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
    overviewRows: {
      gap: 10,
    },
    overviewRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
    },
    overviewIcon: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    overviewBody: {
      flex: 1,
      gap: 2,
    },
    overviewTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    overviewLabel: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    overviewStatus: {
      fontSize: 12,
      fontWeight: '600',
    },
    overviewDetail: {
      color: c.textDim,
      fontSize: 12,
      lineHeight: 17,
    },
    overviewDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: c.border,
    },
    overviewLinkBtn: {
      alignSelf: 'flex-start',
      marginTop: 4,
      paddingVertical: 2,
    },
    overviewLinkText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
    },
  });
