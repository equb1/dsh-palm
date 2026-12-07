import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  draftSkillFromNaturalLanguage,
  sanitizeSkillSlug,
  type PersonalSkill,
  type SkillRuntimeMode,
} from '../../lib/skillsCore';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

export function SkillsScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [nlPrompt, setNlPrompt] = React.useState('');
  const [nlPython, setNlPython] = React.useState(false);
  const [editor, setEditor] = React.useState<{
    slug: string;
    title: string;
    description: string;
    instructions: string;
    mode: SkillRuntimeMode;
    script: string;
    pinnedHome: boolean;
  } | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    void store.refreshPersonalSkills();
    const pending = store.consumePendingSkillDraft();
    if (pending) {
      openEditorWithSkill(pending);
      setNotice('已从当前对话沉淀出技能草稿，核对或微调后点「保存技能」即可在 /skill 复用。');
    }
  }, []);

  const openEditorWithSkill = (skill: PersonalSkill): void => {
    setEditor({
      slug: skill.slug,
      title: skill.title,
      description: skill.description,
      instructions: skill.instructions,
      mode: skill.mode,
      script: skill.script ?? '',
      pinnedHome: Boolean(skill.pinnedHome),
    });
  };

  const handleGenerateDraft = (): void => {
    const clean = nlPrompt.trim();
    if (!clean) return;
    const draft = draftSkillFromNaturalLanguage(clean, { includePythonScript: nlPython });
    openEditorWithSkill(draft);
    setNlPrompt('');
    setNotice('已根据你的描述生成技能草稿，核对或微调后点「保存技能」即可在 /skill 使用。');
  };

  const handleDistillCurrent = (): void => {
    const distilled = store.distillSkillFromCurrentSession();
    if (!distilled) {
      setNotice('当前没有可沉淀的活跃会话；请先完成一段满意的对话再沉淀。');
      return;
    }
    openEditorWithSkill(distilled);
    setNotice('已从当前对话提炼出可复用技能草稿，请检查步骤与脚本后保存。');
  };

  const handleSaveEditor = async (): Promise<void> => {
    if (!editor) return;
    const title = editor.title.trim();
    const instructions = editor.instructions.trim();
    if (!title || !instructions) {
      setNotice('技能标题和执行规范不能为空。');
      return;
    }
    const slug = sanitizeSkillSlug(editor.slug || title);
    const script = editor.script.trim() || undefined;
    await store.savePersonalSkill({
      slug,
      title,
      description: editor.description.trim() || title,
      instructions,
      mode: script ? 'local' : editor.mode,
      ...(script ? { script } : {}),
      pinnedHome: editor.pinnedHome,
      updatedAt: Date.now(),
    });
    setEditor(null);
    setNotice(`✅ 已保存技能「${title}」（/workspace/skills/${slug}/SKILL.md），可通过 /skill 随时调用。`);
  };

  const handleRunNow = async (skill: PersonalSkill): Promise<void> => {
    store.closeSettings();
    await store.runSkill(skill, '');
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>个人技能库 (/skill)</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {notice ? (
            <View style={styles.noticeBox}>
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          {editor ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>编辑技能草稿</Text>
              <Text style={styles.label}>技能名称</Text>
              <TextInput
                style={styles.input}
                value={editor.title}
                onChangeText={(t) => setEditor((e) => (e ? { ...e, title: t } : e))}
                placeholder="例如：月度报销整理"
                placeholderTextColor={palette.textFaint}
              />
              <Text style={styles.label}>一句话简介</Text>
              <TextInput
                style={styles.input}
                value={editor.description}
                onChangeText={(t) => setEditor((e) => (e ? { ...e, description: t } : e))}
                placeholder="在 /skill 面板展示的简短说明"
                placeholderTextColor={palette.textFaint}
              />

              <View style={styles.rowTop}>
                <Text style={styles.label}>运行模式</Text>
                <View style={styles.inlineRow}>
                  {(['auto', 'local'] as const).map((m) => (
                    <Pressable
                      key={m}
                      accessibilityRole="button"
                      onPress={() => setEditor((e) => (e ? { ...e, mode: m } : e))}
                      style={[
                        styles.modeChip,
                        editor.mode === m && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                      ]}
                    >
                      <Text
                        style={[
                          styles.modeChipText,
                          editor.mode === m && { color: palette.blue },
                        ]}
                      >
                        {m === 'local' ? '本地 Python 环境' : '自动常规对话'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <Text style={styles.label}>技能规范（SKILL.md 正文）</Text>
              <TextInput
                style={styles.multilineInput}
                value={editor.instructions}
                onChangeText={(t) => setEditor((e) => (e ? { ...e, instructions: t } : e))}
                multiline
                textAlignVertical="top"
                placeholder="描述步骤、输入要求、输出格式与工具使用规范…"
                placeholderTextColor={palette.textFaint}
              />

              <Text style={styles.label}>配套本地 Python 脚本（可选，保存为 run.py）</Text>
              <TextInput
                style={styles.codeInput}
                value={editor.script}
                onChangeText={(t) =>
                  setEditor((e) =>
                    e ? { ...e, script: t, mode: t.trim() ? 'local' : e.mode } : e,
                  )
                }
                multiline
                textAlignVertical="top"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="留空表示纯提示词技能；填入 Python 代码则自动在本地运行环境执行"
                placeholderTextColor={palette.textFaint}
              />

              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: editor.pinnedHome }}
                onPress={() => setEditor((e) => (e ? { ...e, pinnedHome: !e.pinnedHome } : e))}
                style={styles.pinToggle}
              >
                <Text style={styles.pinToggleText}>置顶到首页快捷技能栏</Text>
                <Text style={[styles.pinToggleState, editor.pinnedHome && { color: palette.blue }]}>
                  {editor.pinnedHome ? '已置顶' : '未置顶'}
                </Text>
              </Pressable>

              <View style={styles.btnRow}>
                <Btn label="取消" kind="ghost" onPress={() => setEditor(null)} style={{ flex: 1 }} />
                <Btn label="保存技能" kind="primary" onPress={() => void handleSaveEditor()} style={{ flex: 1 }} />
              </View>
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>创建个人技能</Text>
              <Text style={styles.hint}>
                用一句话描述你想复用的流程，或直接把当前满意的对话一键沉淀为技能；
                所有技能存放在 /workspace/skills/ 下，自动随备份带走。
              </Text>
              <TextInput
                style={styles.input}
                value={nlPrompt}
                onChangeText={setNlPrompt}
                multiline
                placeholder="例如：帮我把发来的合同逐条排查霸王条款、违约金与隐蔽风险，输出风险等级表"
                placeholderTextColor={palette.textFaint}
              />
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: nlPython }}
                onPress={() => setNlPython((v) => !v)}
                style={styles.pinToggle}
              >
                <Text style={styles.pinToggleText}>附带本地 Python 脚本模板（run.py）</Text>
                <Text style={[styles.pinToggleState, nlPython && { color: palette.blue }]}>
                  {nlPython ? '已勾选' : '纯提示词'}
                </Text>
              </Pressable>
              <View style={styles.btnRow}>
                <Btn
                  label="一句话生成技能"
                  kind="primary"
                  disabled={!nlPrompt.trim()}
                  onPress={handleGenerateDraft}
                  style={{ flex: 1 }}
                />
                <Btn
                  label="沉淀当前对话"
                  kind="ghost"
                  onPress={handleDistillCurrent}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          )}

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>全部技能</Text>
              <Pill>
                <Text style={styles.pillText}>{state.skills.length} 个</Text>
              </Pill>
            </View>

            {state.skills.map((skill) => (
              <View key={skill.slug} style={styles.skillItem}>
                <View style={styles.rowTop}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.titleRow}>
                      <Text style={styles.skillTitle}>{skill.title}</Text>
                      {skill.mode === 'local' ? (
                        <View style={styles.tagLocal}>
                          <Text style={styles.tagLocalText}>Python</Text>
                        </View>
                      ) : null}
                      {skill.builtin ? (
                        <View style={styles.tagBuiltin}>
                          <Text style={styles.tagBuiltinText}>预置</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.skillDesc} numberOfLines={2}>
                      {skill.description}
                    </Text>
                  </View>
                </View>

                <View style={styles.skillActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void handleRunNow(skill)}
                    style={[styles.actionBtn, { backgroundColor: palette.blueSoft }]}
                  >
                    <Text style={[styles.actionBtnText, { color: palette.blue }]}>立即使用</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void store.toggleSkillPinnedHome(skill.slug)}
                    style={styles.actionBtn}
                  >
                    <Text style={styles.actionBtnText}>
                      {skill.pinnedHome ? '取消置顶' : '置顶首页'}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => openEditorWithSkill(skill)}
                    style={styles.actionBtn}
                  >
                    <Text style={styles.actionBtnText}>编辑</Text>
                  </Pressable>
                  {!skill.builtin ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void store.deletePersonalSkill(skill.slug)}
                      style={styles.actionBtn}
                    >
                      <Text style={[styles.actionBtnText, { color: palette.danger }]}>删除</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = (t: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: t.palette.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    title: { fontSize: 17, fontWeight: '700', color: t.palette.text },
    body: { flex: 1 },
    scroll: { padding: space.md, gap: space.md, paddingBottom: space.xxl },
    noticeBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    noticeText: { fontSize: 12.5, color: t.palette.text, lineHeight: 18 },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      gap: space.sm,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    inlineRow: { flexDirection: 'row', gap: 6 },
    cardTitle: { fontSize: 15, fontWeight: '600', color: t.palette.text },
    hint: { fontSize: 12.5, color: t.palette.textDim, lineHeight: 18 },
    label: { fontSize: 12, fontWeight: '600', color: t.palette.textDim },
    pillText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    input: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: t.palette.text,
      fontSize: 13.5,
    },
    multilineInput: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      padding: 12,
      color: t.palette.text,
      fontSize: 13,
      minHeight: 130,
      lineHeight: 19,
    },
    codeInput: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      padding: 12,
      color: t.palette.text,
      fontSize: 12,
      fontFamily: font.mono,
      minHeight: 110,
      lineHeight: 17,
    },
    modeChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      backgroundColor: t.palette.glass,
    },
    modeChipText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    pinToggle: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: t.palette.glass,
    },
    pinToggleText: { fontSize: 12.5, color: t.palette.text },
    pinToggleState: { fontSize: 12, fontWeight: '600', color: t.palette.textFaint },
    btnRow: { flexDirection: 'row', gap: space.sm },
    skillItem: {
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.palette.border,
      gap: 8,
    },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    skillTitle: { fontSize: 14, fontWeight: '600', color: t.palette.text },
    skillDesc: { fontSize: 12, color: t.palette.textDim, lineHeight: 17 },
    tagLocal: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: t.palette.blueSoft,
    },
    tagLocalText: { fontSize: 10, fontWeight: '600', color: t.palette.blue },
    tagBuiltin: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: t.palette.glassStrong,
    },
    tagBuiltinText: { fontSize: 10, fontWeight: '500', color: t.palette.textFaint },
    skillActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    actionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glass,
    },
    actionBtnText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
  });
