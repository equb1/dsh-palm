import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  draftSkillFromNaturalLanguage,
  sanitizeSkillSlug,
  SKILL_CATEGORY_LABELS,
  SKILL_MARKETPLACE_TEMPLATES,
  skillCapabilityBadges,
  type PersonalSkill,
  type SkillRuntimeMode,
} from '../../lib/skillsCore';
import { showToast } from '../../lib/uiDialog';
import { hapticTap } from '../../lib/haptics';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

type SkillsTab = 'mine' | 'templates';

export function SkillsScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [tab, setTab] = React.useState<SkillsTab>('mine');
  const [nlPrompt, setNlPrompt] = React.useState('');
  const [nlPython, setNlPython] = React.useState(false);
  const [editor, setEditor] = React.useState<{
    slug: string;
    title: string;
    description: string;
    instructions: string;
    mode: SkillRuntimeMode;
    script: string;
    allowedMcpServers: string[];
    pinnedHome: boolean;
  } | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    void store.refreshPersonalSkills();
    void store.refreshMcpServers();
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
      allowedMcpServers: [...(skill.allowedMcpServers ?? [])],
      pinnedHome: Boolean(skill.pinnedHome),
    });
  };

  const toggleMcpBinding = (serverId: string): void => {
    hapticTap();
    setEditor((prev) => {
      if (!prev) return prev;
      const exists = prev.allowedMcpServers.includes(serverId);
      return {
        ...prev,
        allowedMcpServers: exists
          ? prev.allowedMcpServers.filter((id) => id !== serverId)
          : [...prev.allowedMcpServers, serverId],
      };
    });
  };

  const handleGenerateDraft = (): void => {
    const clean = nlPrompt.trim();
    if (!clean) return;
    hapticTap();
    const draft = draftSkillFromNaturalLanguage(clean, { includePythonScript: nlPython });
    openEditorWithSkill(draft);
    setNlPrompt('');
    setNotice('已根据你的描述生成技能草稿，可按需关联 MCP 工具或微调步骤后保存。');
  };

  const handleDistillCurrent = (): void => {
    const distilled = store.distillSkillFromCurrentSession();
    if (!distilled) {
      showToast('当前没有可沉淀的活跃会话，请先完成一段满意对话', { tone: 'warn' });
      return;
    }
    hapticTap();
    openEditorWithSkill(distilled);
    setNotice('已从当前对话提炼出可复用技能草稿，请检查步骤与脚本后保存。');
  };

  const handleSaveEditor = async (): Promise<void> => {
    if (!editor) return;
    const title = editor.title.trim();
    const instructions = editor.instructions.trim();
    if (!title || !instructions) {
      showToast('技能标题和执行规范不能为空', { tone: 'warn' });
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
      ...(editor.allowedMcpServers.length > 0
        ? { allowedMcpServers: editor.allowedMcpServers }
        : {}),
      pinnedHome: editor.pinnedHome,
      updatedAt: Date.now(),
    });
    setEditor(null);
    setTab('mine');
    showToast(`已保存技能「${title}」，可在 /skill 随时调用`, { tone: 'success' });
  };

  const handleAdoptTemplate = async (tpl: PersonalSkill): Promise<void> => {
    hapticTap();
    await store.savePersonalSkill({
      ...tpl,
      builtin: false,
      updatedAt: Date.now(),
    });
    setTab('mine');
    showToast(`已将模板「${tpl.title}」加入我的技能库`, { tone: 'success' });
  };

  const handleRunNow = async (skill: PersonalSkill): Promise<void> => {
    hapticTap();
    store.closeSettings();
    await store.runSkill(skill, '');
  };

  const savedSlugs = React.useMemo(
    () => new Set(state.skills.filter((s) => !s.builtin).map((s) => s.slug)),
    [state.skills],
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>个人技能中心 (/skill)</Text>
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
                <Text style={styles.label}>运行方式</Text>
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

              <View style={{ gap: 6 }}>
                <View style={styles.rowTop}>
                  <Text style={styles.label}>关联外部 MCP 工具（可选）</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => store.openSettingsPage('mcp')}
                  >
                    <Text style={styles.linkText}>去配置 MCP ›</Text>
                  </Pressable>
                </View>
                {state.mcpServers.length === 0 ? (
                  <Text style={styles.hint}>
                    暂未接入外部 MCP 服务；配置后可在此绑定飞书、Notion、GitHub 等工具，让技能自动调度它们。
                  </Text>
                ) : (
                  <View style={styles.mcpChipWrap}>
                    {state.mcpServers.map((srv) => {
                      const active = editor.allowedMcpServers.includes(srv.id) ||
                        editor.allowedMcpServers.includes(srv.name);
                      return (
                        <Pressable
                          key={srv.id}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: active }}
                          onPress={() => toggleMcpBinding(srv.id)}
                          style={[
                            styles.modeChip,
                            active && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                          ]}
                        >
                          <Text style={[styles.modeChipText, active && { color: palette.blue }]}>
                            {active ? '✓ ' : '+ '}
                            {srv.name}
                            {!srv.enabled ? '（未启用）' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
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
                用一句话描述常用流程，或将当前满意对话一键沉淀为技能；支持关联外部 MCP 工具与本地 Python 脚本，自动随备份带走。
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

          <View style={styles.tabBar}>
            {([
              { id: 'mine' as const, label: `我的技能 (${state.skills.length})` },
              { id: 'templates' as const, label: `场景模板库 (${SKILL_MARKETPLACE_TEMPLATES.length})` },
            ]).map((item) => {
              const active = tab === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    hapticTap();
                    setTab(item.id);
                  }}
                  style={[styles.tabPill, active && styles.tabPillActive]}
                >
                  <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {tab === 'mine' ? (
            <View style={styles.card}>
              <View style={styles.rowTop}>
                <Text style={styles.cardTitle}>已启用技能</Text>
                <Pill>
                  <Text style={styles.pillText}>{state.skills.length} 个</Text>
                </Pill>
              </View>

              {state.skills.map((skill) => {
                const badges = skillCapabilityBadges(skill, state.mcpServers);
                return (
                  <View key={skill.slug} style={styles.skillItem}>
                    <View style={styles.rowTop}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <View style={styles.titleRow}>
                          <Text style={styles.skillTitle}>{skill.title}</Text>
                          {skill.builtin ? (
                            <View style={styles.tagBuiltin}>
                              <Text style={styles.tagBuiltinText}>预置</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={styles.skillDesc} numberOfLines={2}>
                          {skill.description}
                        </Text>
                        <View style={styles.badgeRow}>
                          {badges.map((b, idx) => (
                            <View
                              key={`${skill.slug}-b-${idx}`}
                              style={[
                                styles.capBadge,
                                b.tone === 'blue' && styles.capBadgeBlue,
                                b.tone === 'gold' && styles.capBadgeGold,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.capBadgeText,
                                  b.tone === 'blue' && { color: palette.blue },
                                  b.tone === 'gold' && { color: palette.gold },
                                ]}
                              >
                                {b.label}
                              </Text>
                            </View>
                          ))}
                        </View>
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
                );
              })}
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>精选场景模板</Text>
              <Text style={styles.hint}>
                一键添加到个人技能库即可自由改写指令、置顶首页或绑定你自己的 MCP 外部工具。
              </Text>
              {SKILL_MARKETPLACE_TEMPLATES.map((tpl) => {
                const adopted = savedSlugs.has(tpl.slug);
                const catLabel = tpl.category ? SKILL_CATEGORY_LABELS[tpl.category] : undefined;
                return (
                  <View key={tpl.slug} style={styles.skillItem}>
                    <View style={{ gap: 3 }}>
                      <View style={styles.titleRow}>
                        <Text style={styles.skillTitle}>{tpl.title}</Text>
                        {catLabel ? (
                          <View style={styles.tagBuiltin}>
                            <Text style={styles.tagBuiltinText}>{catLabel}</Text>
                          </View>
                        ) : null}
                        {tpl.mode === 'local' ? (
                          <View style={styles.capBadgeBlue}>
                            <Text style={[styles.capBadgeText, { color: palette.blue }]}>本地 Python</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.skillDesc} numberOfLines={2}>
                        {tpl.description}
                      </Text>
                    </View>
                    <View style={styles.skillActions}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => void handleRunNow(tpl)}
                        style={[styles.actionBtn, { backgroundColor: palette.blueSoft }]}
                      >
                        <Text style={[styles.actionBtnText, { color: palette.blue }]}>直接试用</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => void handleAdoptTemplate(tpl)}
                        style={styles.actionBtn}
                      >
                        <Text style={styles.actionBtnText}>
                          {adopted ? '已加入 · 再编辑' : '加入我的技能'}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => openEditorWithSkill({ ...tpl, builtin: false })}
                        style={styles.actionBtn}
                      >
                        <Text style={styles.actionBtnText}>改写副本</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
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
    tabBar: {
      flexDirection: 'row',
      gap: 8,
      backgroundColor: t.palette.bgElevated,
      padding: 4,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    tabPill: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 8,
      borderRadius: radius.pill,
    },
    tabPillActive: {
      backgroundColor: t.palette.blueSoft,
    },
    tabLabel: { fontSize: 13, fontWeight: '600', color: t.palette.textDim },
    tabLabelActive: { color: t.palette.blue },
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
    linkText: { fontSize: 12, fontWeight: '600', color: t.palette.blue },
    pillText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    mcpChipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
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
    badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 2 },
    capBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: t.palette.glass,
    },
    capBadgeBlue: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: t.palette.blueSoft,
    },
    capBadgeGold: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: t.palette.goldSoft,
    },
    capBadgeText: { fontSize: 10, fontWeight: '600', color: t.palette.textDim },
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
