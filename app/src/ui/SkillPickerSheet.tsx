import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { skillCapabilityBadges, type PersonalSkill } from '../lib/skillsCore';
import { useStore } from './useStore';
import { BottomSheet } from './components/BottomSheet';
import { Btn } from './parts';
import { radius, space, typography, useTheme, useThemedStyles, type Theme } from './theme';

export interface SkillPickerSheetProps {
  visible: boolean;
  skills: PersonalSkill[];
  /** 是否处于会话页（支持一键将当前对话沉淀为技能） */
  canDistillCurrent?: boolean;
  onClose: () => void;
  onRunSkill: (skill: PersonalSkill, extraInput: string) => void;
  onDistillCurrent?: () => void;
  onManageSkills: () => void;
}

export function SkillPickerSheet({
  visible,
  skills,
  canDistillCurrent = false,
  onClose,
  onRunSkill,
  onDistillCurrent,
  onManageSkills,
}: SkillPickerSheetProps): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [query, setQuery] = React.useState('');
  const [extraInput, setExtraInput] = React.useState('');

  React.useEffect(() => {
    if (!visible) {
      setQuery('');
      setExtraInput('');
    }
  }, [visible]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? skills.filter((s) =>
        `${s.title} ${s.slug} ${s.description} ${(s.keywords ?? []).join(' ')}`
          .toLowerCase()
          .includes(q),
      )
    : skills;

  return (
    <BottomSheet visible={visible} onClose={onClose} sheetStyle={styles.sheet}>
      <View style={styles.head}>
        <Text style={styles.title}>个人技能 (/skill)</Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeBtn}>
          <Text style={styles.closeText}>完成</Text>
        </Pressable>
      </View>

      <View style={styles.searchWrap}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索技能名称或关键词…"
          placeholderTextColor={palette.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextInput
          style={styles.input}
          value={extraInput}
          onChangeText={setExtraInput}
          placeholder="可选：补充本次要处理的内容或要求（点下方技能即执行）"
          placeholderTextColor={palette.textFaint}
        />
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      >
        {filtered.length === 0 ? (
          <Text style={styles.empty}>没有匹配的技能；可以点下方新建或沉淀当前对话。</Text>
        ) : (
          filtered.map((skill) => (
            <Pressable
              key={skill.slug}
              accessibilityRole="button"
              onPress={() => {
                onClose();
                onRunSkill(skill, extraInput.trim());
              }}
              style={({ pressed }) => [styles.row, pressed && { opacity: 0.72 }]}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <View style={styles.rowTitleLine}>
                  <Text style={styles.rowTitle}>{skill.title}</Text>
                  {skillCapabilityBadges(skill, state.mcpServers)
                    .filter((b) => b.label !== '纯提示词')
                    .slice(0, 2)
                    .map((b, idx) => (
                      <View
                        key={`${skill.slug}-b-${idx}`}
                        style={[
                          styles.tagLocal,
                          b.tone === 'gold' && { backgroundColor: palette.goldSoft },
                        ]}
                      >
                        <Text
                          style={[
                            styles.tagLocalText,
                            b.tone === 'gold' && { color: palette.gold },
                          ]}
                        >
                          {b.label}
                        </Text>
                      </View>
                    ))}
                </View>
                <Text style={styles.rowDesc} numberOfLines={2}>
                  {skill.description}
                </Text>
              </View>
              <Text style={styles.runText}>执行 ›</Text>
            </Pressable>
          ))
        )}
      </ScrollView>

      <View style={styles.footer}>
        {canDistillCurrent && onDistillCurrent ? (
          <Btn
            label="沉淀当前对话为技能"
            kind="ghost"
            onPress={() => {
              onClose();
              onDistillCurrent();
            }}
            style={{ flex: 1 }}
          />
        ) : null}
        <Btn
          label="新建 / 管理技能"
          kind="primary"
          onPress={() => {
            onClose();
            onManageSkills();
          }}
          style={{ flex: 1 }}
        />
      </View>
    </BottomSheet>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    sheet: {
      backgroundColor: c.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      maxHeight: '78%',
      paddingBottom: 14,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 18,
      paddingTop: 16,
      paddingBottom: 8,
    },
    title: { ...typography.heading, color: c.text },
    closeBtn: { paddingHorizontal: 8, paddingVertical: 4 },
    closeText: { color: c.blue, fontSize: 14, fontWeight: '600' },
    searchWrap: { paddingHorizontal: 16, paddingBottom: 8, gap: 6 },
    input: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 12,
      paddingVertical: 8,
      color: c.text,
      fontSize: 13,
    },
    list: { maxHeight: 360 },
    listContent: { paddingHorizontal: 14, paddingBottom: 8, gap: 6 },
    empty: { color: c.textFaint, fontSize: 13, padding: 12, textAlign: 'center' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    rowDesc: { fontSize: 12, color: c.textDim, lineHeight: 17 },
    tagLocal: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: c.blueSoft,
    },
    tagLocalText: { fontSize: 10, fontWeight: '600', color: c.blue },
    runText: { fontSize: 12.5, fontWeight: '600', color: c.blue },
    footer: {
      flexDirection: 'row',
      gap: space.sm,
      paddingHorizontal: 16,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
  });
