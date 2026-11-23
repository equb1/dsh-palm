import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { onAudioAmplitude } from '../../lib/audio';
import { computeWaveformBarHeights, normalizeAmplitude } from '../../lib/voiceHold';
import { radius, useTheme, useThemedStyles, type Theme } from '../theme';

const BAR_COUNT = 26;

/**
 * 按住说话实时音波面板：
 * - 监听原生 PCM 音量事件（dshPalmAudioAmplitude），用平滑低通滤波 + 中心对称点阵音波实时跃动；
 * - 正常录音态与上滑取消态均严格跟随当前主题的 `palette.voiceHold` 专属色盘；
 * - 若系统语音识别有实时 partial 文本，在上方轻柔预览。
 */
export function VoiceHoldWaveform({
  active,
  cancelZone,
  partialText,
}: {
  active: boolean;
  cancelZone: boolean;
  partialText?: string;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const targetAmpRef = React.useRef(0);
  const smoothAmpRef = React.useRef(0);
  const phaseRef = React.useRef(0);
  const [heights, setHeights] = React.useState<number[]>(() =>
    computeWaveformBarHeights(0, 0, BAR_COUNT),
  );

  React.useEffect(() => {
    if (!active) {
      targetAmpRef.current = 0;
      smoothAmpRef.current = 0;
      return;
    }
    const unsub = onAudioAmplitude((level) => {
      targetAmpRef.current = normalizeAmplitude(level);
    });
    let frameId: number | null = null;
    let lastTs = Date.now();
    let lastPaint = 0;
    const tick = (): void => {
      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTs) / 1000));
      lastTs = now;
      // 快速抬起、柔滑回落，保证音波灵动不抖动
      const target = targetAmpRef.current;
      const cur = smoothAmpRef.current;
      const alpha = target > cur ? 0.36 : 0.18;
      smoothAmpRef.current = cur + (target - cur) * alpha;
      phaseRef.current += dt * (2.6 + smoothAmpRef.current * 4.2);

      // 约 30-40fps 更新点阵高度足够顺滑且几乎零 JS 压力
      if (now - lastPaint >= 28) {
        lastPaint = now;
        setHeights(computeWaveformBarHeights(smoothAmpRef.current, phaseRef.current, BAR_COUNT));
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => {
      unsub();
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [active]);

  if (!active) return null;

  const barColor = cancelZone ? palette.voiceHold.cancelWaveBar : palette.voiceHold.waveBar;

  return (
    <View style={[styles.panel, cancelZone && styles.panelCancel]} pointerEvents="none">
      {partialText && partialText.trim().length > 0 ? (
        <Text style={styles.partialText} numberOfLines={2}>
          {partialText.trim()}
        </Text>
      ) : null}
      <View style={styles.barsRow}>
        {heights.map((h, idx) => (
          <View
            key={idx}
            style={[
              styles.bar,
              {
                height: h,
                backgroundColor: barColor,
              },
            ]}
          />
        ))}
      </View>
      <Text style={[styles.hint, cancelZone && styles.hintCancel]}>
        {cancelZone ? '松开取消录音' : '松开发送，上滑取消'}
      </Text>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    panel: {
      alignItems: 'center',
      paddingTop: 14,
      paddingBottom: 10,
      paddingHorizontal: 12,
      marginBottom: 8,
      borderRadius: radius.xl,
      backgroundColor: c.voiceHold.panelBg,
      borderWidth: 1,
      borderColor: c.voiceHold.panelBorder,
      gap: 10,
    },
    panelCancel: {
      backgroundColor: c.voiceHold.cancelPanelBg,
      borderColor: c.voiceHold.cancelPanelBorder,
    },
    partialText: {
      color: c.text,
      fontSize: 13.5,
      lineHeight: 19,
      textAlign: 'center',
      paddingHorizontal: 8,
    },
    barsRow: {
      height: 30,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4.5,
    },
    bar: {
      width: 4,
      borderRadius: 2,
      minHeight: 4,
    },
    hint: {
      color: c.voiceHold.hint,
      fontSize: 13,
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    hintCancel: {
      color: c.voiceHold.cancelHint,
      fontWeight: '600',
    },
  });
