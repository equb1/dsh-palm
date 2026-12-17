import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  formatCompactNumber,
  formatDurationCompact,
  formatHitRate,
  formatSpeed,
} from '../../lib/usageMetrics';
import type { SessionMetrics } from '../../protocol';
import { AnimatedModal } from '../components/AnimatedModal';
import { BrandIcon } from '../components/BrandIcon';
import { font, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

interface MetricTile {
  label: string;
  value: string;
  sub?: string;
}

export function SessionMetricsModal({
  visible,
  onClose,
  metrics,
  sessionTitle,
  modelLabel,
}: {
  visible: boolean;
  onClose: () => void;
  metrics: SessionMetrics;
  sessionTitle?: string;
  modelLabel?: string | null;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const u = metrics.tokenUsage;
  const speed = formatSpeed(metrics.tokensPerSec);
  const hitRate = formatHitRate(metrics.cacheHitRate);
  const ttft = formatDurationCompact(metrics.ttftMs);
  const llmTime = formatDurationCompact(metrics.llmMs);
  const toolTime = formatDurationCompact(metrics.toolMs);

  const totalInput =
    u &&
    (u.inputTokens !== undefined ||
      u.cacheReadTokens !== undefined ||
      u.cacheWriteTokens !== undefined)
      ? (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
      : undefined;
  const totalTokens =
    u?.totalTokens ??
    (totalInput !== undefined || u?.outputTokens !== undefined
      ? (totalInput ?? 0) + (u?.outputTokens ?? 0)
      : undefined);

  const cp = metrics.contextPressure;
  const pct =
    cp?.usageRatio !== undefined
      ? Math.round(Math.max(0, Math.min(1, cp.usageRatio)) * 100)
      : cp?.contextTokens !== undefined && cp?.maxContextTokens
        ? Math.round(Math.max(0, Math.min(1, cp.contextTokens / cp.maxContextTokens)) * 100)
        : undefined;

  const tiles: MetricTile[] = [
    {
      label: '生成速度',
      value: speed || '—',
      sub:
        metrics.decodeTokens && metrics.decodeMs
          ? `${formatCompactNumber(metrics.decodeTokens)} tok / ${formatDurationCompact(metrics.decodeMs)}`
          : undefined,
    },
    {
      label: '缓存命中率',
      value: hitRate || '—',
      sub:
        u?.cacheReadTokens !== undefined
          ? `命中 ${formatCompactNumber(u.cacheReadTokens)}${u.cacheWriteTokens ? ` · 写 ${formatCompactNumber(u.cacheWriteTokens)}` : ''}`
          : '当前渠道未返回缓存明细',
    },
    {
      label: '首字延迟 (TTFT)',
      value: ttft || '—',
      sub: metrics.ttftSteps ? `统计 ${metrics.ttftSteps} 步均值` : undefined,
    },
    {
      label: 'Token 总计',
      value: totalTokens !== undefined ? formatCompactNumber(totalTokens) : '—',
      sub:
        u !== undefined
          ? `入 ${formatCompactNumber(totalInput)} · 出 ${formatCompactNumber(u.outputTokens)}`
          : undefined,
    },
  ];

  return (
    <AnimatedModal
      visible={visible}
      variant="dialog"
      onRequestClose={onClose}
      contentStyle={{ justifyContent: 'center', alignItems: 'center', padding: space.lg }}
    >
      <View style={styles.sheet}>
          <View style={styles.head}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.title}>会话性能与用量</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {[sessionTitle, modelLabel].filter(Boolean).join(' · ') || '当前会话'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭用量统计"
              onPress={onClose}
              hitSlop={8}
              style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.65 }]}
            >
              <BrandIcon name="close" size={16} color={palette.textDim} />
            </Pressable>
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            <View style={styles.grid}>
              {tiles.map((tile) => (
                <View key={tile.label} style={styles.tile}>
                  <Text style={styles.tileLabel}>{tile.label}</Text>
                  <Text style={styles.tileValue}>{tile.value}</Text>
                  {tile.sub ? <Text style={styles.tileSub}>{tile.sub}</Text> : null}
                </View>
              ))}
            </View>

            {pct !== undefined ? (
              <View style={styles.sectionCard}>
                <View style={styles.rowBetween}>
                  <Text style={styles.sectionTitle}>上下文窗口占用</Text>
                  <Text style={styles.sectionMono}>
                    {formatCompactNumber(cp?.contextTokens)} / {formatCompactNumber(cp?.maxContextTokens)} ({pct}%)
                  </Text>
                </View>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        width: `${Math.max(2, Math.min(100, pct))}%`,
                        backgroundColor:
                          pct >= 85 ? palette.danger : pct >= 65 ? palette.warn : palette.blue,
                      },
                    ]}
                  />
                </View>
              </View>
            ) : null}

            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>明细统计</Text>
              <View style={styles.detailList}>
                {metrics.turns !== undefined ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>轮次 / 步骤</Text>
                    <Text style={styles.detailVal}>
                      {metrics.turns} 轮 · {metrics.steps ?? 0} 步
                    </Text>
                  </View>
                ) : null}
                {llmTime ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>模型推理耗时</Text>
                    <Text style={styles.detailVal}>{llmTime}</Text>
                  </View>
                ) : null}
                {toolTime ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>工具执行耗时</Text>
                    <Text style={styles.detailVal}>{toolTime}</Text>
                  </View>
                ) : null}
                {u?.inputTokens !== undefined ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>未命中缓存输入</Text>
                    <Text style={styles.detailVal}>{formatCompactNumber(u.inputTokens)} tok</Text>
                  </View>
                ) : null}
                {u?.cacheReadTokens !== undefined ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>缓存命中读取</Text>
                    <Text style={styles.detailVal}>{formatCompactNumber(u.cacheReadTokens)} tok</Text>
                  </View>
                ) : null}
                {u?.cacheWriteTokens !== undefined && u.cacheWriteTokens > 0 ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>缓存写入</Text>
                    <Text style={styles.detailVal}>{formatCompactNumber(u.cacheWriteTokens)} tok</Text>
                  </View>
                ) : null}
                {u?.reasoningTokens !== undefined && u.reasoningTokens > 0 ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>思考推理输出</Text>
                    <Text style={styles.detailVal}>{formatCompactNumber(u.reasoningTokens)} tok</Text>
                  </View>
                ) : null}
                {u?.outputTokens !== undefined ? (
                  <View style={styles.rowBetween}>
                    <Text style={styles.detailKey}>生成输出总计</Text>
                    <Text style={styles.detailVal}>{formatCompactNumber(u.outputTokens)} tok</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </ScrollView>
      </View>
    </AnimatedModal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      paddingHorizontal: space.lg,
    },
    sheet: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: space.lg,
      maxHeight: '78%',
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      marginBottom: space.md,
    },
    title: {
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
    },
    subtitle: {
      color: c.textDim,
      fontSize: 12,
      marginTop: 2,
    },
    closeBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.glass,
    },
    body: {
      flexGrow: 0,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: space.sm,
      marginBottom: space.md,
    },
    tile: {
      width: '48%',
      backgroundColor: c.glass,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: 3,
    },
    tileLabel: {
      color: c.textFaint,
      fontSize: 11,
      fontWeight: '500',
    },
    tileValue: {
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
      fontFamily: font.mono,
    },
    tileSub: {
      color: c.textDim,
      fontSize: 10.5,
    },
    sectionCard: {
      backgroundColor: c.glass,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      marginBottom: space.sm,
      gap: 8,
    },
    sectionTitle: {
      color: c.text,
      fontSize: 12.5,
      fontWeight: '600',
    },
    sectionMono: {
      color: c.textDim,
      fontSize: 11,
      fontFamily: font.mono,
    },
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    barTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: c.border,
      overflow: 'hidden',
    },
    barFill: {
      height: '100%',
      borderRadius: 3,
    },
    detailList: {
      gap: 6,
    },
    detailKey: {
      color: c.textDim,
      fontSize: 12,
    },
    detailVal: {
      color: c.text,
      fontSize: 12,
      fontFamily: font.mono,
    },
  });
