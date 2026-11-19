import React from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { CommandDef, CommandId } from '../lib/commands';
import { motion, radius, space, useThemedStyles, type Theme } from './theme';

/**
 * Composer 上方的 `/` 命令面板。对齐 DSH/WorkBuddy 的形态：
 * 左侧命令，右侧一句说明；支持首页/会话态标注与当前状态徽标。
 */
export function CommandPalette({
  visible,
  commands,
  onSelect,
  onClose,
  scope = 'chat',
  activeIds,
  maxListHeight,
}: {
  visible: boolean;
  commands: CommandDef[];
  onSelect: (command: CommandDef) => void;
  onClose: () => void;
  scope?: 'home' | 'chat';
  activeIds?: Partial<Record<CommandId, boolean>>;
  maxListHeight?: number;
}): React.ReactElement | null {
  const styles = useThemedStyles(createStyles);
  const entrance = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (!visible) {
      entrance.setValue(0);
      return;
    }
    entrance.setValue(0);
    Animated.timing(entrance, {
      toValue: 1,
      duration: 155,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    }).start();
  }, [visible, entrance]);

  if (!visible) return null;
  return (
    <Animated.View
      style={[
        styles.wrap,
        {
          opacity: entrance,
          transform: [
            {
              translateY: entrance.interpolate({
                inputRange: [0, 1],
                outputRange: [8, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={styles.head}>
        <Text style={styles.title}>{scope === 'home' ? '快捷命令（开新会话可用）' : '命令'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭命令面板" onPress={onClose}>
          <Text style={styles.close}>收起</Text>
        </Pressable>
      </View>
      <ScrollView
        style={[
          styles.list,
          maxListHeight && maxListHeight > 0 ? { maxHeight: Math.min(280, maxListHeight) } : undefined,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {commands.length === 0 ? (
          <Text style={styles.empty}>没有匹配的命令。输入 / 查看全部。</Text>
        ) : (
          commands.map((command) => {
            const homeBlocked = scope === 'home' && !command.homeSupported && !command.disabled;
            const disabled = Boolean(command.disabled || homeBlocked);
            const active = Boolean(activeIds?.[command.id]);
            return (
              <Pressable
                key={command.id}
                accessibilityRole="button"
                accessibilityLabel={`/${command.name} ${command.title}`}
                disabled={disabled}
                onPress={() => onSelect(command)}
                style={({ pressed }) => [
                  styles.row,
                  disabled && styles.rowDisabled,
                  pressed && !disabled && styles.rowPressed,
                ]}
              >
                <View style={styles.rowMain}>
                  <Text style={styles.command}>/{command.name}</Text>
                  <View style={styles.textBlock}>
                    <View style={styles.titleRow}>
                      <Text style={styles.rowTitle}>{command.title}</Text>
                      {active ? (
                        <View style={styles.activeBadge}>
                          <Text style={styles.activeBadgeText}>已开启</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.rowDesc} numberOfLines={2}>
                      {command.disabled && command.hint
                        ? command.hint
                        : homeBlocked
                          ? '需先进入已有会话后使用'
                          : command.description}
                    </Text>
                  </View>
                </View>
                <Text style={styles.enter}>
                  {command.disabled ? '稍后' : homeBlocked ? '仅会话' : '执行'}
                </Text>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </Animated.View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    wrap: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      marginBottom: 6,
      overflow: 'hidden',
      flexShrink: 1,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    title: { color: c.text, fontSize: 12, fontWeight: '600' },
    close: { color: c.textDim, fontSize: 11.5 },
    list: { maxHeight: 280 },
    empty: { color: c.textFaint, fontSize: 12, padding: 12 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingHorizontal: space.md,
      paddingVertical: 9,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    rowDisabled: { opacity: 0.45 },
    rowPressed: { backgroundColor: c.glassStrong },
    rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
    command: { color: c.blue, fontSize: 12.5, fontWeight: '700', fontFamily: 'monospace' },
    textBlock: { flex: 1, gap: 1 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowTitle: { color: c.text, fontSize: 13, fontWeight: '600' },
    activeBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    activeBadgeText: { color: c.blue, fontSize: 10, fontWeight: '600' },
    rowDesc: { color: c.textFaint, fontSize: 11, lineHeight: 15 },
    enter: { color: c.textFaint, fontSize: 11 },
  });
