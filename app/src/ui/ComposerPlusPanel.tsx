import React from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { AttachmentKind } from '../lib/attachments/types';
import { COMMANDS, type CommandDef, type CommandId } from '../lib/commands';
import type { PersonalSkill } from '../lib/skillsCore';
import { hapticTap } from '../lib/haptics';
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

function skillTileIcon(skill: PersonalSkill): BrandIconName {
  if (skill.mode === 'local' || skill.script?.trim()) return 'terminal';
  if (skill.category === 'research') return 'search';
  if (skill.category === 'workflow') return 'layers';
  if (skill.category === 'life') return 'sparkles';
  return 'fileText';
}

export function ComposerPlusPanel({
  attaching,
  scope = 'chat',
  planModeActive = false,
  localRuntimeActive = false,
  canExecuteCommands = true,
  maxHeight,
  skills = [],
  activeSkillSlug = null,
  onPickAttachment,
  onSelectCommand,
  onSelectSkill,
  onManageSkills,
  onClose,
}: {
  attaching?: boolean;
  scope?: 'home' | 'chat';
  planModeActive?: boolean;
  localRuntimeActive?: boolean;
  canExecuteCommands?: boolean;
  /** 键盘弹出时由 Composer 传入可用上限，保证底部输入框不被挤出可视区 */
  maxHeight?: number;
  skills?: PersonalSkill[];
  activeSkillSlug?: string | null;
  onPickAttachment: (kind: AttachmentKind) => void;
  onSelectCommand: (command: CommandDef) => void;
  onSelectSkill?: (skill: PersonalSkill) => void;
  onManageSkills?: () => void;
  onClose?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const entrance = React.useRef(new Animated.Value(0)).current;
  const [subView, setSubView] = React.useState<'main' | 'skills'>('main');
  const [skillSearchOpen, setSkillSearchOpen] = React.useState(false);
  const [skillQuery, setSkillQuery] = React.useState('');

  React.useEffect(() => {
    Animated.timing(entrance, {
      toValue: 1,
      duration: 170,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    }).start();
  }, [entrance]);

  const visibleCommands = COMMANDS.filter((c) => !c.disabled);
  const q = skillQuery.trim().toLowerCase();
  const filteredSkills = q
    ? skills.filter((s) =>
        `${s.title} ${s.slug} ${s.description} ${(s.keywords ?? []).join(' ')}`
          .toLowerCase()
          .includes(q),
      )
    : skills;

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
      {subView === 'skills' ? (
        <View style={styles.skillSubWrap}>
          <View style={styles.skillSubHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回更多面板"
              onPress={() => {
                hapticTap();
                setSubView('main');
                setSkillSearchOpen(false);
                setSkillQuery('');
              }}
              style={({ pressed }) => [styles.skillHeaderBack, pressed && styles.pressed]}
            >
              <BrandIcon name="back" size={18} color={palette.text} />
              <Text style={styles.skillHeaderTitle}>技能</Text>
            </Pressable>
            <View style={styles.skillHeaderRight}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="搜索技能"
                onPress={() => {
                  hapticTap();
                  setSkillSearchOpen((v) => !v);
                }}
                style={({ pressed }) => [styles.skillIconBtn, pressed && styles.pressed]}
              >
                <BrandIcon name="search" size={17} color={palette.textDim} />
              </Pressable>
              {onClose ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭技能面板"
                  onPress={onClose}
                  style={({ pressed }) => [styles.skillIconBtn, pressed && styles.pressed]}
                >
                  <BrandIcon name="close" size={17} color={palette.textDim} />
                </Pressable>
              ) : null}
            </View>
          </View>

          {skillSearchOpen ? (
            <TextInput
              style={styles.skillSearchInput}
              value={skillQuery}
              onChangeText={setSkillQuery}
              placeholder="搜索已添加的技能…"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
            />
          ) : null}

          <ScrollView
            bounces={false}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={styles.skillList}
            contentContainerStyle={styles.skillListContent}
          >
            {filteredSkills.length === 0 ? (
              <Text style={styles.skillEmpty}>没有匹配的技能，可点击下方「管理技能」添加或新建。</Text>
            ) : (
              filteredSkills.map((sk) => {
                const selected = activeSkillSlug === sk.slug;
                return (
                  <Pressable
                    key={sk.slug}
                    accessibilityRole="button"
                    accessibilityLabel={`选择技能 ${sk.title}`}
                    onPress={() => {
                      hapticTap();
                      onSelectSkill?.(sk);
                    }}
                    style={({ pressed }) => [
                      styles.skillRowCard,
                      selected && styles.skillRowCardActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.skillIconTile}>
                      <BrandIcon
                        name={skillTileIcon(sk)}
                        size={19}
                        color={palette.blue}
                        strokeWidth={1.9}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <View style={styles.skillTitleRow}>
                        <Text style={styles.skillRowTitle} numberOfLines={1}>
                          {sk.title}
                        </Text>
                        {sk.mode === 'local' ? (
                          <View style={styles.pyBadge}>
                            <Text style={styles.pyBadgeText}>Python</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.skillRowDesc} numberOfLines={1}>
                        {sk.description}
                      </Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          {onManageSkills ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="管理技能"
              onPress={() => {
                hapticTap();
                onManageSkills();
              }}
              style={({ pressed }) => [styles.manageSkillsBtn, pressed && styles.pressed]}
            >
              <Text style={styles.manageSkillsBtnText}>管理技能</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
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

          {onSelectSkill ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开技能列表"
              onPress={() => {
                hapticTap();
                setSubView('skills');
              }}
              style={({ pressed }) => [styles.skillEntryBanner, pressed && styles.pressed]}
            >
              <View style={styles.skillIconTileSm}>
                <BrandIcon name="sparkles" size={17} color={palette.blue} strokeWidth={1.9} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.skillEntryTitle}>技能</Text>
                <Text style={styles.skillEntrySub} numberOfLines={1}>
                  {skills.length > 0
                    ? `已准备 ${skills.length} 个技能 · 点击选用或管理技能`
                    : '管理并选用个人技能与场景模板'}
                </Text>
              </View>
              <Text style={styles.skillEntryChevron}>›</Text>
            </Pressable>
          ) : null}

          {canExecuteCommands ? (
            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>快捷命令</Text>
                <Text style={styles.sectionMeta}>输入 / 也可快速呼出</Text>
              </View>
              <View style={styles.cmdGrid}>
                {visibleCommands
                  .filter((cmd) => !(onSelectSkill && cmd.id === 'skill'))
                  .map((cmd) => {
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
      )}
    </Animated.View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    panel: {
      marginTop: 8,
      backgroundColor: c.bgElevated,
      borderRadius: radius.xl,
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
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    attachIconBox: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attachLabel: {
      color: c.text,
      fontSize: 12,
      fontWeight: '500',
    },
    skillEntryBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderRadius: radius.lg,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    skillIconTileSm: {
      width: 36,
      height: 36,
      borderRadius: radius.md,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    skillEntryTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
    skillEntrySub: { color: c.textDim, fontSize: 11.5, marginTop: 1 },
    skillEntryChevron: { color: c.textFaint, fontSize: 20, fontWeight: '400', paddingHorizontal: 2 },
    skillSubWrap: {
      gap: 10,
    },
    skillSubHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    skillHeaderBack: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 2,
    },
    skillHeaderTitle: {
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
    },
    skillHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    skillIconBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.glass,
    },
    skillSearchInput: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 12,
      paddingVertical: 8,
      color: c.text,
      fontSize: 13,
    },
    skillList: {
      maxHeight: 240,
    },
    skillListContent: {
      gap: 8,
    },
    skillEmpty: {
      color: c.textFaint,
      fontSize: 12.5,
      textAlign: 'center',
      paddingVertical: 18,
    },
    skillRowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderRadius: radius.lg,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    skillRowCardActive: {
      borderColor: c.blue,
      backgroundColor: c.blueSoft,
    },
    skillIconTile: {
      width: 40,
      height: 40,
      borderRadius: radius.md,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    skillTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    skillRowTitle: {
      color: c.text,
      fontSize: 14.5,
      fontWeight: '600',
      flexShrink: 1,
    },
    skillRowDesc: {
      color: c.textDim,
      fontSize: 12,
    },
    pyBadge: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: c.goldSoft,
    },
    pyBadgeText: {
      color: c.gold,
      fontSize: 10,
      fontWeight: '700',
    },
    manageSkillsBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 12,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      marginTop: 2,
    },
    manageSkillsBtnText: {
      color: c.text,
      fontSize: 14.5,
      fontWeight: '600',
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
      paddingHorizontal: 11,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    cmdCardActive: {
      borderColor: c.blue,
      backgroundColor: c.blueSoft,
    },
    cmdBody: {
      flex: 1,
      minWidth: 0,
    },
    cmdTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    cmdTitleActive: {
      color: c.blue,
    },
    cmdSlug: {
      color: c.textFaint,
      fontSize: 11,
    },
    disabled: {
      opacity: 0.42,
    },
    pressed: {
      opacity: 0.72,
    },
  });
