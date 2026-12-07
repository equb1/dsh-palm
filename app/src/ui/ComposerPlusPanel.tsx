import React from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { AttachmentKind } from '../lib/attachments/types';
import { COMMANDS, type CommandDef, type CommandId } from '../lib/commands';
import { BrandIcon, type BrandIconName } from './components/BrandIcon';
import { motion, radius, space, useTheme, useThemedStyles, type Theme } from './theme';

const ATTACHMENT_ITEMS: Array<{
  kind: AttachmentKind;
  label: string;
  icon: BrandIconName;
  tint: 'blue' | 'ok' | 'warn' | 'dim';
}> = [
  { kind: 'image', label: '图片', icon: 'image', tint: 'blue' },
  { kind: 'file', label: '文件', icon: 'folder', tint: 'ok' },
  { kind: 'video', label: '视频', icon: 'video', tint: 'warn' },
  { kind: 'audio', label: '音频', icon: 'audio', tint: 'dim' },
];

const COMMAND_ICONS: Record<CommandId, BrandIconName> = {
  plan: 'layers',
  local: 'box',
  compact: 'refresh',
  model: 'sparkles',
  permission: 'shield',
  export: 'share',
  skill: 'grid',
};

export function ComposerPlusPanel({
  attaching,
  scope = 'chat',
  planModeActive = false,
  localRuntimeActive = false,
  canExecuteCommands = true,
  maxHeight,
  onPickAttachment,
  onSelectCommand,
}: {
  attaching?: boolean;
  scope?: 'home' | 'chat';
  planModeActive?: boolean;
  localRuntimeActive?: boolean;
  canExecuteCommands?: boolean;
  /** 键盘弹出时由 Composer 传入可用上限，保证底部输入框不被挤出可视区 */
  maxHeight?: number;
  onPickAttachment: (kind: AttachmentKind) => void;
  onSelectCommand: (command: CommandDef) => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const entrance = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    Animated.timing(entrance, {
      toValue: 1,
      duration: 170,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    }).start();
  }, [entrance]);

  const visibleCommands = COMMANDS.filter((c) => !c.disabled);

  return (
    <Animated.View
      style={[
        styles.panel,
        maxHeight && maxHeight > 0 ? { maxHeight } : undefined,
        {
          opacity: entrance,
          transform: [
            {
              translateY: entrance.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
          ],
        },
      ]}
    >
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.panelContent}
      >
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>添加附件</Text>
          {attaching ? <Text style={styles.sectionMeta}>正在读取…</Text> : null}
        </View>
        <View style={styles.attachGrid}>
          {ATTACHMENT_ITEMS.map((item) => {
            const bg =
              item.tint === 'blue'
                ? palette.blueSoft
                : item.tint === 'ok'
                  ? palette.okSoft
                  : item.tint === 'warn'
                    ? palette.warnSoft
                    : palette.glassStrong;
            const fg =
              item.tint === 'blue'
                ? palette.blue
                : item.tint === 'ok'
                  ? palette.ok
                  : item.tint === 'warn'
                    ? palette.warn
                    : palette.textDim;
            return (
              <Pressable
                key={item.kind}
                accessibilityRole="button"
                accessibilityLabel={`添加${item.label}`}
                disabled={attaching}
                onPress={() => onPickAttachment(item.kind)}
                style={({ pressed }) => [
                  styles.attachCell,
                  attaching && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.attachIconBox, { backgroundColor: bg }]}>
                  <BrandIcon name={item.icon} size={20} color={fg} strokeWidth={1.8} />
                </View>
                <Text style={styles.attachLabel}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {canExecuteCommands ? (
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>快捷命令</Text>
            <Text style={styles.sectionMeta}>输入 / 也可快速呼出</Text>
          </View>
          <View style={styles.cmdGrid}>
            {visibleCommands.map((cmd) => {
              const homeBlocked = scope === 'home' && !cmd.homeSupported;
              const active =
                (cmd.id === 'plan' && planModeActive) ||
                (cmd.id === 'local' && localRuntimeActive);
              return (
                <Pressable
                  key={cmd.id}
                  accessibilityRole="button"
                  accessibilityLabel={`/${cmd.name} ${cmd.title}`}
                  disabled={homeBlocked}
                  onPress={() => onSelectCommand(cmd)}
                  style={({ pressed }) => [
                    styles.cmdCard,
                    active && styles.cmdCardActive,
                    homeBlocked && styles.disabled,
                    pressed && !homeBlocked && styles.pressed,
                  ]}
                >
                  <BrandIcon
                    name={COMMAND_ICONS[cmd.id]}
                    size={16}
                    color={active ? palette.blue : palette.textDim}
                    strokeWidth={1.8}
                  />
                  <View style={styles.cmdBody}>
                    <Text
                      style={[styles.cmdTitle, active && styles.cmdTitleActive]}
                      numberOfLines={1}
                    >
                      {cmd.title}
                    </Text>
                    <Text style={styles.cmdSlug} numberOfLines={1}>
                      {active ? '已开启' : homeBlocked ? '仅会话可用' : `/${cmd.name}`}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      </ScrollView>
    </Animated.View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    panel: {
      marginTop: 8,
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: space.md,
      flexShrink: 1,
    },
    panelContent: {
      gap: 12,
    },
    section: {
      gap: 8,
    },
    sectionHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      color: c.textDim,
      fontSize: 11.5,
      fontWeight: '600',
    },
    sectionMeta: {
      color: c.textFaint,
      fontSize: 11,
    },
    attachGrid: {
      flexDirection: 'row',
      gap: 8,
    },
    attachCell: {
      flex: 1,
      alignItems: 'center',
      gap: 6,
      paddingVertical: 6,
      borderRadius: radius.md,
    },
    attachIconBox: {
      width: 44,
      height: 44,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attachLabel: {
      color: c.text,
      fontSize: 12,
      fontWeight: '500',
    },
    cmdGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    cmdCard: {
      width: '48.5%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      paddingHorizontal: 10,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    cmdCardActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    cmdBody: {
      flex: 1,
      gap: 1,
    },
    cmdTitle: {
      color: c.text,
      fontSize: 12.5,
      fontWeight: '600',
    },
    cmdTitleActive: {
      color: c.blue,
    },
    cmdSlug: {
      color: c.textFaint,
      fontSize: 10.5,
      fontFamily: 'monospace',
    },
    disabled: {
      opacity: 0.42,
    },
    pressed: {
      opacity: 0.72,
    },
  });
