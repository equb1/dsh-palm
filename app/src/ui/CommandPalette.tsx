import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { CommandDef, CommandId } from '../lib/commands';
import type { McpServerConfig } from '../lib/mcpCore';
import type { PersonalSkill } from '../lib/skillsCore';
import { FadeSlidePresence } from './components/MotionPrimitives';
import { radius, space, useThemedStyles, type Theme } from './theme';

/**
 * Composer 上方的 `/` 命令+技能 与 `@` MCP 提及面板：
 * - 使用 `FadeSlidePresence` 保证进退场均有平滑动画，告别 0ms 瞬灭；
 * - `/` 态同时补全内置命令与全部已启用个人技能；
 * - `@` 态补全已安装 MCP 连接器并支持一键提及。
 */
export function CommandPalette({
  visible,
  mode = 'command',
  commands,
  skills = [],
  mentionServers = [],
  onSelect,
  onSelectSkill,
  onSelectMentionServer,
  onClose,
  scope = 'chat',
  activeIds,
  maxListHeight,
}: {
  visible: boolean;
  mode?: 'command' | 'mention';
  commands: CommandDef[];
  skills?: PersonalSkill[];
  mentionServers?: McpServerConfig[];
  onSelect: (command: CommandDef) => void;
  onSelectSkill?: (skill: PersonalSkill) => void;
  onSelectMentionServer?: (server: McpServerConfig) => void;
  onClose: () => void;
  scope?: 'home' | 'chat';
  activeIds?: Partial<Record<CommandId, boolean>>;
  maxListHeight?: number;
}): React.ReactElement | null {
  const styles = useThemedStyles(createStyles);

  const isMention = mode === 'mention';
  const hasAnyItem = isMention
    ? mentionServers.length > 0
    : commands.length > 0 || skills.length > 0;

  return (
    <FadeSlidePresence visible={visible} direction="up" distance={8} style={styles.wrap}>
      <View style={styles.head}>
        <Text style={styles.title}>
          {isMention
            ? '提及 MCP 连接器（@）'
            : scope === 'home'
              ? '快捷命令与技能'
              : '命令与技能'}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭面板" onPress={onClose}>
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
        {!hasAnyItem ? (
          <Text style={styles.empty}>
            {isMention
              ? '暂无匹配的 MCP 连接器，可在输入框上方 MCP 胶囊或「设置 → 连接器」接入。'
              : '没有匹配的命令或技能。输入 / 查看全部。'}
          </Text>
        ) : isMention ? (
          mentionServers.map((srv) => (
            <Pressable
              key={`mention-${srv.id}`}
              accessibilityRole="button"
              accessibilityLabel={`@${srv.name}`}
              onPress={() => onSelectMentionServer?.(srv)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            >
              <View style={styles.rowMain}>
                <Text style={styles.command}>@{srv.name}</Text>
                <View style={styles.textBlock}>
                  <View style={styles.titleRow}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {srv.tools.length > 0 ? `${srv.tools.length} 个工具` : '尚未同步工具'}
                    </Text>
                    <View
                      style={[
                        styles.activeBadge,
                        !srv.enabled && styles.inactiveBadge,
                      ]}
                    >
                      <Text
                        style={[
                          styles.activeBadgeText,
                          !srv.enabled && styles.inactiveBadgeText,
                        ]}
                      >
                        {srv.enabled ? '已启用' : '点选启用'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.rowDesc} numberOfLines={1}>
                    {srv.url}
                  </Text>
                </View>
              </View>
              <Text style={styles.enter}>提及</Text>
            </Pressable>
          ))
        ) : (
          <>
            {commands.map((command) => {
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
            })}
            {skills.length > 0 ? (
              <>
                <View style={styles.sectionDivider}>
                  <Text style={styles.sectionLabel}>个人技能</Text>
                </View>
                {skills.map((skill) => (
                  <Pressable
                    key={`cmd-skill-${skill.slug}`}
                    accessibilityRole="button"
                    accessibilityLabel={`挂载技能 ${skill.title}`}
                    onPress={() => onSelectSkill?.(skill)}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  >
                    <View style={styles.rowMain}>
                      <Text style={styles.command} numberOfLines={1}>
                        /{skill.slug}
                      </Text>
                      <View style={styles.textBlock}>
                        <View style={styles.titleRow}>
                          <Text style={styles.rowTitle} numberOfLines={1}>
                            {skill.title}
                          </Text>
                          <View style={styles.activeBadge}>
                            <Text style={styles.activeBadgeText}>技能</Text>
                          </View>
                        </View>
                        <Text style={styles.rowDesc} numberOfLines={1}>
                          {skill.description}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.enter}>挂载</Text>
                  </Pressable>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </FadeSlidePresence>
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
    sectionDivider: {
      paddingHorizontal: space.md,
      paddingVertical: 5,
      backgroundColor: c.glass,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    sectionLabel: { color: c.textFaint, fontSize: 10.5, fontWeight: '600' },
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
    command: { color: c.blue, fontSize: 12.5, fontWeight: '700', fontFamily: 'monospace', maxWidth: 120 },
    textBlock: { flex: 1, gap: 1 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowTitle: { color: c.text, fontSize: 13, fontWeight: '600', flexShrink: 1 },
    activeBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    activeBadgeText: { color: c.blue, fontSize: 10, fontWeight: '600' },
    inactiveBadge: {
      backgroundColor: c.glass,
    },
    inactiveBadgeText: { color: c.textFaint },
    rowDesc: { color: c.textFaint, fontSize: 11, lineHeight: 15 },
    enter: { color: c.textFaint, fontSize: 11 },
  });
