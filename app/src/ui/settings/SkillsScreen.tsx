import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  draftSkillFromNaturalLanguage,
  sanitizeSkillSlug,
  SKILL_CATEGORY_LABELS,
  SKILL_MARKETPLACE_TEMPLATES,
  skillCapabilityBadges,
  type PersonalSkill,
  type SkillCategory,
  type SkillRuntimeMode,
} from '../../lib/skillsCore';
import { showToast } from '../../lib/uiDialog';
import { hapticConfirm, hapticTap } from '../../lib/haptics';
import { store, useStore } from '../useStore';
import { BrandIcon, type BrandIconName } from '../components/BrandIcon';
import { Btn, IconButton } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

type PageMode = 'hub' | 'mine';
type HubSection = 'recommended' | 'catalog';
type CategoryFilter = 'all' | SkillCategory;

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'writing', label: SKILL_CATEGORY_LABELS.writing },
  { id: 'research', label: SKILL_CATEGORY_LABELS.research },
  { id: 'data', label: SKILL_CATEGORY_LABELS.data },
  { id: 'workflow', label: SKILL_CATEGORY_LABELS.workflow },
  { id: 'life', label: SKILL_CATEGORY_LABELS.life },
];

function skillIconSpec(
  skill: PersonalSkill,
  palette: Theme['palette'],
): { icon: BrandIconName; bg: string; fg: string } {
  if (skill.mode === 'local' || skill.script?.trim()) {
    return { icon: 'terminal', bg: palette.goldSoft, fg: palette.gold };
  }
  if (skill.category === 'research') {
    return { icon: 'search', bg: palette.blueSoft, fg: palette.blue };
  }
  if (skill.category === 'workflow') {
    return { icon: 'layers', bg: palette.okSoft, fg: palette.ok };
  }
  if (skill.category === 'life') {
    return { icon: 'sparkles', bg: palette.warnSoft, fg: palette.warn };
  }
  return { icon: 'fileText', bg: palette.blueSoft, fg: palette.blue };
}

export function SkillsScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [pageMode, setPageMode] = React.useState<PageMode>('hub');
  const [hubSection, setHubSection] = React.useState<HubSection>('recommended');
  const [category, setCategory] = React.useState<CategoryFilter>('all');
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');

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
      setPageMode('mine');
      openEditorWithSkill(pending);
      setNotice('已从当前对话沉淀出技能草稿，核对或微调后点「保存技能」即可在 + → 技能 中选用。');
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
    hapticConfirm();
    setEditor(null);
    showToast(`已保存技能「${title}」`, { tone: 'success' });
  };

  const handleAdoptTemplate = async (tpl: PersonalSkill): Promise<void> => {
    hapticConfirm();
    await store.savePersonalSkill({
      ...tpl,
      builtin: false,
      updatedAt: Date.now(),
    });
    showToast(`已将「${tpl.title}」加入我的技能`, { tone: 'success' });
  };

  const handleUseInComposer = (skill: PersonalSkill): void => {
    hapticTap();
    store.selectSkillForComposer(skill);
  };

  const installedSlugs = React.useMemo(
    () => new Set(state.skills.map((s) => s.slug)),
    [state.skills],
  );
  const installedBySlug = React.useMemo(() => {
    const map = new Map<string, PersonalSkill>();
    for (const s of state.skills) map.set(s.slug, s);
    return map;
  }, [state.skills]);

  const featuredCards = React.useMemo(
    () => SKILL_MARKETPLACE_TEMPLATES.filter((t) => t.category === 'workflow' || t.mode === 'local' || t.category === 'research').slice(0, 3),
    [],
  );

  const q = query.trim().toLowerCase();
  const hubItems = React.useMemo(() => {
    const base =
      hubSection === 'recommended'
        ? SKILL_MARKETPLACE_TEMPLATES
        : [...state.skills, ...SKILL_MARKETPLACE_TEMPLATES.filter((t) => !installedSlugs.has(t.slug))];
    return base.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return `${item.title} ${item.slug} ${item.description} ${(item.keywords ?? []).join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [hubSection, state.skills, installedSlugs, category, q]);

  const myFilteredSkills = React.useMemo(() => {
    if (!q) return state.skills;
    return state.skills.filter((item) =>
      `${item.title} ${item.slug} ${item.description} ${(item.keywords ?? []).join(' ')}`
        .toLowerCase()
        .includes(q),
    );
  }, [state.skills, q]);

  const handleBack = (): void => {
    if (editor) {
      setEditor(null);
      return;
    }
    if (pageMode === 'mine') {
      setPageMode('hub');
      return;
    }
    onClose();
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={handleBack} />
        <Text style={styles.title}>{pageMode === 'mine' ? '我的技能' : '管理技能'}</Text>
        <IconButton
          icon={searchOpen ? 'close' : 'search'}
          label={searchOpen ? '关闭搜索' : '搜索技能'}
          onPress={() => {
            hapticTap();
            if (searchOpen) setQuery('');
            setSearchOpen((v) => !v);
          }}
        />
      </View>

      {searchOpen ? (
        <View style={styles.searchBarWrap}>
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="搜索技能名称、用途或关键词…"
            placeholderTextColor={palette.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
          />
        </View>
      ) : null}

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {notice ? (
            <View style={styles.noticeBox}>
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          {pageMode === 'hub' ? (
            <>
              {/* WorkBuddy 截图 3 顶部入口：+ 我的技能 */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开我的技能"
                onPress={() => {
                  hapticTap();
                  setPageMode('mine');
                }}
                style={({ pressed }) => [styles.mySkillsBanner, pressed && styles.pressed]}
              >
                <View style={styles.mySkillsPlusBox}>
                  <BrandIcon name="plus" size={20} color={palette.text} strokeWidth={2} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={styles.mySkillsTitle}>我的技能</Text>
                  <Text style={styles.mySkillsSub} numberOfLines={1}>
                    使用过和我创建的技能（共 {state.skills.length} 个）
                  </Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>

              {/* 横向精选卡片区（对齐 WorkBuddy 横滑推荐卡片） */}
              {!q ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.featuredRow}
                >
                  {featuredCards.map((card) => {
                    const spec = skillIconSpec(card, palette);
                    const installed = installedBySlug.get(card.slug);
                    return (
                      <View key={`feat-${card.slug}`} style={styles.featuredCard}>
                        <View style={styles.featuredTop}>
                          <View style={[styles.iconTile, { backgroundColor: spec.bg }]}>
                            <BrandIcon name={spec.icon} size={20} color={spec.fg} strokeWidth={1.9} />
                          </View>
                          <Text style={styles.featuredTitle} numberOfLines={1}>
                            {card.title}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={installed ? `使用 ${card.title}` : `添加 ${card.title}`}
                            onPress={() =>
                              installed ? handleUseInComposer(installed) : void handleAdoptTemplate(card)
                            }
                            style={({ pressed }) => [styles.squareActionBtn, pressed && styles.pressed]}
                          >
                            <BrandIcon
                              name={installed ? 'cornerDownLeft' : 'plus'}
                              size={16}
                              color={installed ? palette.blue : palette.text}
                              strokeWidth={2}
                            />
                          </Pressable>
                        </View>
                        <Text style={styles.featuredDesc} numberOfLines={2}>
                          {card.description}
                        </Text>
                      </View>
                    );
                  })}
                </ScrollView>
              ) : null}

              {/* 推荐 | 场景库 切换（对齐 推荐 / SkillHub） */}
              <View style={styles.sectionTabs}>
                {([
                  { id: 'recommended' as const, label: '推荐' },
                  { id: 'catalog' as const, label: '场景库' },
                ]).map((t) => {
                  const active = hubSection === t.id;
                  return (
                    <Pressable
                      key={t.id}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        hapticTap();
                        setHubSection(t.id);
                      }}
                    >
                      <Text style={[styles.sectionTabText, active && styles.sectionTabTextActive]}>
                        {t.label}
                      </Text>
                    </Pressable>
                  );
                })}
                <View style={{ flex: 1 }} />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => store.openSettingsPage('mcp')}
                >
                  <Text style={styles.linkText}>外部 MCP ›</Text>
                </Pressable>
              </View>

              {/* 分类胶囊筛选 */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.catRow}
              >
                {CATEGORY_TABS.map((cat) => {
                  const active = category === cat.id;
                  return (
                    <Pressable
                      key={cat.id}
                      accessibilityRole="button"
                      onPress={() => {
                        hapticTap();
                        setCategory(cat.id);
                      }}
                      style={[styles.catPill, active && styles.catPillActive]}
                    >
                      <Text style={[styles.catText, active && styles.catTextActive]}>
                        {cat.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {/* 技能卡片列表 */}
              <View style={styles.listCol}>
                {hubItems.length === 0 ? (
                  <Text style={styles.emptyText}>没有匹配的技能，可进入「我的技能」一句话自建。</Text>
                ) : (
                  hubItems.map((item) => {
                    const spec = skillIconSpec(item, palette);
                    const installed = installedBySlug.get(item.slug);
                    const badges = skillCapabilityBadges(installed ?? item, state.mcpServers).filter(
                      (b) => b.label !== '纯提示词',
                    );
                    return (
                      <Pressable
                        key={`hub-${item.slug}`}
                        accessibilityRole="button"
                        onPress={() => {
                          if (installed) {
                            handleUseInComposer(installed);
                          } else {
                            setPageMode('mine');
                            openEditorWithSkill({ ...item, builtin: false });
                          }
                        }}
                        style={({ pressed }) => [styles.hubRowCard, pressed && styles.pressed]}
                      >
                        <View style={[styles.iconTile, { backgroundColor: spec.bg }]}>
                          <BrandIcon name={spec.icon} size={20} color={spec.fg} strokeWidth={1.9} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                          <View style={styles.titleRow}>
                            <Text style={styles.skillTitle} numberOfLines={1}>
                              {item.title}
                            </Text>
                            {badges.slice(0, 1).map((b, idx) => (
                              <View
                                key={`${item.slug}-hb-${idx}`}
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
                          <Text style={styles.skillDesc} numberOfLines={2}>
                            {item.description}
                          </Text>
                        </View>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={installed ? `在输入框启用 ${item.title}` : `添加 ${item.title}`}
                          onPress={() =>
                            installed ? handleUseInComposer(installed) : void handleAdoptTemplate(item)
                          }
                          style={({ pressed }) => [
                            styles.squareActionBtn,
                            installed && styles.squareActionBtnInstalled,
                            pressed && styles.pressed,
                          ]}
                        >
                          <BrandIcon
                            name={installed ? 'cornerDownLeft' : 'plus'}
                            size={16}
                            color={installed ? palette.blue : palette.text}
                            strokeWidth={2}
                          />
                        </Pressable>
                      </Pressable>
                    );
                  })
                )}
              </View>
            </>
          ) : (
            <>
              {/* 我的技能视图：新建 / 沉淀 / 编辑器 / 个人列表 */}
              {editor ? (
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>编辑技能</Text>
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
                    placeholder="在技能列表展示的简短说明"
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
                          const active =
                            editor.allowedMcpServers.includes(srv.id) ||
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
                    用一句话描述常用流程，或把当前满意对话一键沉淀为技能；支持关联外部 MCP 工具与本地 Python 脚本，自动随备份带走。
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
                  <Text style={styles.cardTitle}>我的技能列表</Text>
                  <Text style={styles.hint}>{myFilteredSkills.length} 个</Text>
                </View>
                {myFilteredSkills.map((skill) => {
                  const badges = skillCapabilityBadges(skill, state.mcpServers);
                  return (
                    <View key={`mine-${skill.slug}`} style={styles.skillItem}>
                      <View style={{ gap: 4 }}>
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
                              key={`${skill.slug}-mb-${idx}`}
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

                      <View style={styles.skillActions}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => handleUseInComposer(skill)}
                          style={[styles.actionBtn, { backgroundColor: palette.blueSoft }]}
                        >
                          <Text style={[styles.actionBtnText, { color: palette.blue }]}>去使用</Text>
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
            </>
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
    searchBarWrap: {
      paddingHorizontal: space.md,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    searchInput: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      paddingHorizontal: 14,
      paddingVertical: 8,
      color: t.palette.text,
      fontSize: 13.5,
    },
    body: { flex: 1 },
    scroll: { padding: space.md, gap: 14, paddingBottom: space.xxl },
    noticeBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    noticeText: { fontSize: 12.5, color: t.palette.text, lineHeight: 18 },
    mySkillsBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.xl,
      paddingHorizontal: 14,
      paddingVertical: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    mySkillsPlusBox: {
      width: 42,
      height: 42,
      borderRadius: radius.md,
      backgroundColor: t.palette.glass,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mySkillsTitle: { fontSize: 15.5, fontWeight: '700', color: t.palette.text },
    mySkillsSub: { fontSize: 12.5, color: t.palette.textDim },
    chevron: { fontSize: 22, color: t.palette.textFaint, paddingHorizontal: 4 },
    featuredRow: {
      gap: 10,
      paddingRight: 8,
    },
    featuredCard: {
      width: 248,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.xl,
      padding: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      gap: 10,
    },
    featuredTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    featuredTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: t.palette.text },
    featuredDesc: { fontSize: 12.5, color: t.palette.textDim, lineHeight: 18 },
    sectionTabs: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 16,
      paddingHorizontal: 2,
      marginTop: 2,
    },
    sectionTabText: { fontSize: 16, fontWeight: '600', color: t.palette.textFaint },
    sectionTabTextActive: { fontSize: 17.5, fontWeight: '700', color: t.palette.text },
    catRow: { gap: 8, paddingRight: 8 },
    catPill: {
      paddingHorizontal: 13,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    catPillActive: {
      backgroundColor: t.palette.bgElevated,
      borderColor: t.palette.borderStrong,
    },
    catText: { fontSize: 12.5, fontWeight: '500', color: t.palette.textDim },
    catTextActive: { color: t.palette.text, fontWeight: '700' },
    listCol: { gap: 10 },
    emptyText: {
      color: t.palette.textFaint,
      fontSize: 13,
      textAlign: 'center',
      paddingVertical: 20,
    },
    hubRowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.xl,
      padding: 13,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    iconTile: {
      width: 42,
      height: 42,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    squareActionBtn: {
      width: 34,
      height: 34,
      borderRadius: radius.md,
      backgroundColor: t.palette.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    squareActionBtnInstalled: {
      backgroundColor: t.palette.blueSoft,
      borderColor: t.palette.blue,
    },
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
    linkText: { fontSize: 12.5, fontWeight: '600', color: t.palette.blue },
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
    skillTitle: { fontSize: 14.5, fontWeight: '600', color: t.palette.text, flexShrink: 1 },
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
    pressed: { opacity: 0.72 },
  });
