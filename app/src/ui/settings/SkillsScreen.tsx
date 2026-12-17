import React from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Clipboard,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { pickAttachments } from '../../lib/attachments/intake';
import { readWorkspaceTextFile } from '../../lib/fileActions';

import {
  draftSkillFromNaturalLanguage,
  parseSkillMarkdown,
  sanitizeSkillSlug,
  serializeSkillMarkdown,
  skillCapabilityBadges,
  type PersonalSkill,
  type SkillCategory,
  type SkillRuntimeMode,
} from '../../lib/skillsCore';
import {
  detectSkillMcpRequirement,
  fetchSkillFromUrl,
  fetchSkillHubPage,
  fetchSkillHubSkill,
  SKILLHUB_SERVER_CATEGORIES,
  SKILLHUB_SITE_URL,
  stripSkillFrontmatter,
  type SkillMarketItem,
} from '../../lib/extensionMarketCore';
import { confirmAppDialog, showToast } from '../../lib/uiDialog';
import { hapticConfirm, hapticTap } from '../../lib/haptics';
import { isTencentDocsMcpUrl } from '../../lib/mcpOAuthCore';
import { store, useStore } from '../useStore';
import { BottomSheet, SkillAvatar } from '../components';
import { AnimatedModal } from '../components/AnimatedModal';
import { AnimatedTabContent } from '../components/MotionPrimitives';
import { ScreenStack } from '../components/ScreenStack';
import { BrandIcon, type BrandIconName } from '../components/BrandIcon';
import { MarkdownView } from '../MarkdownView';
import { Btn, IconButton } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  computeStickyListMinHeight,
  computeTabSwitchTargetScrollY,
  shouldPinStickyHeader,
} from './stickyTabLayout';

type PageMode = 'hub' | 'mine';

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
  const { height: windowHeight } = useWindowDimensions();

  const [pageMode, setPageMode] = React.useState<PageMode>('hub');
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');

  const [nlPrompt, setNlPrompt] = React.useState('');
  const [nlPython, setNlPython] = React.useState(false);

  // SkillHub 实时在线市场状态（唯一市场源：支持服务端分类筛选与分页加载更多）
  const [skillHubCategory, setSkillHubCategory] = React.useState<string>('all');
  const [skillHubItems, setSkillHubItems] = React.useState<SkillMarketItem[]>([]);
  const [skillHubTotal, setSkillHubTotal] = React.useState<number>(0);
  const [skillHubPage, setSkillHubPage] = React.useState<number>(1);
  const [skillHubHasMore, setSkillHubHasMore] = React.useState<boolean>(false);
  const [skillHubLoading, setSkillHubLoading] = React.useState(false);
  const [skillHubLoadingMore, setSkillHubLoadingMore] = React.useState(false);
  const [skillHubError, setSkillHubError] = React.useState<string | null>(null);
  const skillHubLoadedRef = React.useRef(false);
  const backfilledIconSlugsRef = React.useRef(new Set<string>());

  // 技能详情与安装抽屉（SkillHub / GitHub 直装）
  const [detailMarketSkill, setDetailMarketSkill] = React.useState<SkillMarketItem | null>(null);
  const [detailPreviewMd, setDetailPreviewMd] = React.useState<string | null>(null);
  const [detailPreviewMode, setDetailPreviewMode] = React.useState<'rendered' | 'raw'>('rendered');
  const [detailPreviewSkill, setDetailPreviewSkill] = React.useState<PersonalSkill | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detailInstalling, setDetailInstalling] = React.useState(false);

  // GitHub 链接快速导入抽屉
  const [urlImportOpen, setUrlImportOpen] = React.useState(false);
  const [urlInput, setUrlInput] = React.useState('');
  const [urlImporting, setUrlImporting] = React.useState(false);
  const [urlImportError, setUrlImportError] = React.useState<string | null>(null);
  const [pasteImportOpen, setPasteImportOpen] = React.useState(false);
  const [pasteImportText, setPasteImportText] = React.useState('');
  const [generatingDraft, setGeneratingDraft] = React.useState<'nl' | 'distill' | null>(null);
  const [editor, setEditor] = React.useState<{
    slug: string;
    title: string;
    description: string;
    instructions: string;
    mode: SkillRuntimeMode;
    category?: SkillCategory;
    keywords?: string[];
    requiresApiKey?: boolean;
    requiresApiKeySource?: 'market' | 'frontmatter' | 'detected';
    tokenUrl?: string;
    primaryEnv?: string;
    enabled?: boolean;
    script: string;
    allowedMcpServers: string[];
    pinnedHome: boolean;
    iconUrl?: string;
  } | null>(null);

  // Android 系统手势回退：优先关闭弹层/编辑器，其次从「我的技能」退回技能市场，再交由外层回设置/聊天
  React.useEffect(() => {
    if (!detailMarketSkill && !urlImportOpen && !editor && pageMode !== 'mine' && !searchOpen) {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (detailMarketSkill) {
        if (!detailInstalling) setDetailMarketSkill(null);
        return true;
      }
      if (urlImportOpen) {
        if (!urlImporting) setUrlImportOpen(false);
        return true;
      }
      if (editor) {
        setEditor(null);
        return true;
      }
      if (pageMode === 'mine') {
        setPageMode('hub');
        return true;
      }
      if (searchOpen) {
        setSearchOpen(false);
        setQuery('');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [detailMarketSkill, detailInstalling, urlImportOpen, urlImporting, editor, pageMode, searchOpen]);

  // 独立固定浮层吸顶状态（避免 Android Fabric ScrollView stickyHeaderIndices 触摸错位与切分类掉吸顶）
  const hubScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const inlineCatScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const pinnedCatScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const catScrollXRef = React.useRef(0);
  const scrollYRef = React.useRef(0);
  const topGroupHRef = React.useRef(0);
  const isStickyRef = React.useRef(false);
  const [isSticky, setIsSticky] = React.useState(false);
  const [viewportH, setViewportH] = React.useState(0);
  const [stickyBarH, setStickyBarH] = React.useState(0);

  const listMinHeight = React.useMemo(
    () => computeStickyListMinHeight(viewportH, stickyBarH),
    [viewportH, stickyBarH],
  );

  React.useEffect(() => {
    if (pageMode !== 'hub') {
      isStickyRef.current = false;
      setIsSticky(false);
      return;
    }
    const targetRef = isSticky ? pinnedCatScrollRef : inlineCatScrollRef;
    const x = catScrollXRef.current;
    if (x > 0) {
      requestAnimationFrame(() => {
        targetRef.current?.scrollTo({ x, animated: false });
      });
    }
  }, [isSticky, pageMode]);

  const snapStickyOnTabSwitch = React.useCallback(() => {
    const targetY = computeTabSwitchTargetScrollY(
      isStickyRef.current,
      topGroupHRef.current,
      scrollYRef.current,
    );
    if (targetY !== null) {
      scrollYRef.current = targetY;
      hubScrollRef.current?.scrollTo({ y: targetY, animated: false });
    }
  }, []);

  const handleSelectSkillHubCategory = React.useCallback(
    (catId: string) => {
      hapticTap();
      setSkillHubCategory(catId);
      snapStickyOnTabSwitch();
    },
    [snapStickyOnTabSwitch],
  );

  const renderStickyTabsBar = (pinned: boolean) => (
    <View
      onLayout={
        pinned
          ? undefined
          : (e) => {
              const h = e.nativeEvent.layout.height;
              if (h > 0 && Math.abs(h - stickyBarH) > 1) setStickyBarH(h);
            }
      }
      pointerEvents={!pinned && isSticky ? 'none' : 'auto'}
      style={[
        styles.stickyTabsWrap,
        pinned && styles.stickyTabsWrapPinned,
        !pinned && isSticky && styles.stickyTabsHiddenSlot,
      ]}
    >
      <View style={styles.sectionTabs}>
        <Text style={styles.sectionTabTextActive}>SkillHub</Text>
        <View style={{ flex: 1 }} />
        <Pressable
          accessibilityRole="button"
          onPress={() => store.openSettingsPage('mcp')}
          hitSlop={6}
        >
          <Text style={styles.linkText}>连接器 / MCP ›</Text>
        </Pressable>
      </View>

      {/* SkillHub 服务端全库分类胶囊 */}
      <ScrollView
        ref={pinned ? pinnedCatScrollRef : inlineCatScrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={(e) => {
          catScrollXRef.current = e.nativeEvent.contentOffset.x;
        }}
        contentContainerStyle={styles.catRow}
      >
        {SKILLHUB_SERVER_CATEGORIES.map((cat) => {
          const active = skillHubCategory === cat.id;
          return (
            <Pressable
              key={`shcat-${cat.id}`}
              accessibilityRole="button"
              onPress={() => handleSelectSkillHubCategory(cat.id)}
              style={[styles.catPill, active && styles.catPillActive]}
            >
              <Text style={[styles.catText, active && styles.catTextActive]}>
                {cat.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  React.useEffect(() => {
    void store.refreshPersonalSkills();
    void store.refreshMcpServers();
    const pending = store.consumePendingSkillDraft();
    if (pending) {
      setPageMode('mine');
      openEditorWithSkill(pending);
      showToast('已从当前对话沉淀出技能草稿，确认后保存即可使用', { tone: 'info', durationMs: 3200 });
    }
  }, []);

  const openEditorWithSkill = (skill: PersonalSkill): void => {
    setEditor({
      slug: skill.slug,
      title: skill.title,
      description: skill.description,
      instructions: skill.instructions,
      mode: skill.mode,
      ...(skill.category ? { category: skill.category } : {}),
      ...(skill.keywords?.length ? { keywords: [...skill.keywords] } : {}),
      ...(skill.requiresApiKey ? { requiresApiKey: true } : {}),
      ...(skill.requiresApiKeySource ? { requiresApiKeySource: skill.requiresApiKeySource } : {}),
      ...(skill.tokenUrl ? { tokenUrl: skill.tokenUrl } : {}),
      ...(skill.primaryEnv ? { primaryEnv: skill.primaryEnv } : {}),
      ...(skill.enabled === false ? { enabled: false } : { enabled: true }),
      script: skill.script ?? '',
      allowedMcpServers: [...(skill.allowedMcpServers ?? [])],
      pinnedHome: Boolean(skill.pinnedHome),
      ...(skill.iconUrl ? { iconUrl: skill.iconUrl } : {}),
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

  const handleGenerateDraft = async (): Promise<void> => {
    const clean = nlPrompt.trim();
    if (!clean || generatingDraft) return;
    hapticTap();
    setGeneratingDraft('nl');
    try {
      const { skill, usedLlm } = await store.generateSkillDraftWithLlm(clean);
      const nextSkill: PersonalSkill = nlPython
        ? {
            ...skill,
            mode: 'local',
            script:
              skill.script ||
              draftSkillFromNaturalLanguage(clean, { includePythonScript: true }).script,
          }
        : skill;
      openEditorWithSkill(nextSkill);
      setNlPrompt('');
      showToast(
        usedLlm
          ? 'AI 已为你起草规范 SKILL.md，微调后点击保存即可'
          : '已生成技能草稿，可微调后保存',
        { tone: 'success', durationMs: 2800 },
      );
    } finally {
      setGeneratingDraft(null);
    }
  };

  const handleDistillCurrent = async (): Promise<void> => {
    if (generatingDraft) return;
    if (!state.detail || state.detail.turns.length === 0) {
      showToast('当前没有可沉淀的活跃会话，请先完成一段满意对话', { tone: 'warn' });
      return;
    }
    hapticTap();
    setGeneratingDraft('distill');
    try {
      const { skill, usedLlm } = await store.distillSkillFromCurrentSessionWithLlm();
      if (!skill) {
        showToast('当前没有可沉淀的活跃会话，请先完成一段满意对话', { tone: 'warn' });
        return;
      }
      openEditorWithSkill(skill);
      showToast(
        usedLlm
          ? 'AI 已将当前对话沉淀为通用技能草稿，确认后保存即可'
          : '已从当前对话提炼出技能草稿，确认后保存即可',
        { tone: 'success', durationMs: 2800 },
      );
    } finally {
      setGeneratingDraft(null);
    }
  };

  const handleImportLocalMarkdownFile = async (): Promise<void> => {
    hapticTap();
    try {
      const picked = await pickAttachments('*/*');
      const asset = picked[0];
      if (!asset) return;
      const readRes = await readWorkspaceTextFile(asset.path);
      if (!readRes.ok) {
        showToast(readRes.message || '无法读取所选文件内容', { tone: 'warn' });
        return;
      }
      if (!readRes.text.trim()) {
        showToast('所选文件内容为空', { tone: 'warn' });
        return;
      }
      const baseSlug = sanitizeSkillSlug((asset.name ?? 'imported-skill').replace(/\.(?:md|markdown|txt)$/i, ''));
      const parsed = parseSkillMarkdown(baseSlug || 'imported-skill', readRes.text, { updatedAt: Date.now() });
      if (!parsed) {
        showToast('未能从所选文件中解析出有效的 SKILL.md 内容', { tone: 'warn' });
        return;
      }
      setPageMode('mine');
      openEditorWithSkill(parsed);
      hapticConfirm();
      showToast(`已导入「${parsed.title}」，确认无误后点击保存即可`, { tone: 'success' });
    } catch (err) {
      showToast(`读取本地文件失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'warn',
      });
    }
  };

  const handleImportPastedMarkdown = (): void => {
    const raw = pasteImportText.trim();
    if (!raw) return;
    const parsed = parseSkillMarkdown('pasted-skill', raw, { updatedAt: Date.now() });
    if (!parsed) {
      showToast('请粘贴包含正文的 Markdown 技能内容', { tone: 'warn' });
      return;
    }
    setPasteImportOpen(false);
    setPasteImportText('');
    setPageMode('mine');
    openEditorWithSkill(parsed);
    hapticConfirm();
    showToast(`已解析「${parsed.title}」，确认后点击保存即可`, { tone: 'success' });
  };

  const handleConfirmDeleteSkill = async (skill: PersonalSkill): Promise<void> => {
    const ok = await confirmAppDialog({
      title: `删除技能「${skill.title}」？`,
      message: '将从本机工作区永久删除该技能的 SKILL.md 文件，操作不可撤销。',
      confirmLabel: '确认删除',
      cancelLabel: '取消',
      destructive: true,
    });
    if (!ok) return;
    await store.deletePersonalSkill(skill.slug);
    showToast(`已删除技能「${skill.title}」`, { tone: 'info' });
  };

  const handleShareSkill = async (skill: PersonalSkill): Promise<void> => {
    hapticTap();
    try {
      const md = serializeSkillMarkdown(skill);
      await Share.share({
        title: `${skill.title} (SKILL.md)`,
        message: md,
      });
    } catch {
      // 用户取消分享
    }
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
      ...(editor.category ? { category: editor.category } : {}),
      ...(editor.keywords?.length ? { keywords: editor.keywords } : {}),
      ...(editor.requiresApiKey ? { requiresApiKey: true } : {}),
      ...(editor.requiresApiKeySource ? { requiresApiKeySource: editor.requiresApiKeySource } : {}),
      ...(editor.tokenUrl ? { tokenUrl: editor.tokenUrl } : {}),
      ...(editor.primaryEnv ? { primaryEnv: editor.primaryEnv } : {}),
      ...(editor.enabled === false ? { enabled: false } : { enabled: true }),
      ...(script ? { script } : {}),
      ...(editor.allowedMcpServers.length > 0
        ? { allowedMcpServers: editor.allowedMcpServers }
        : {}),
      ...(editor.iconUrl ? { iconUrl: editor.iconUrl } : {}),
      pinnedHome: editor.pinnedHome,
      updatedAt: Date.now(),
    });
    hapticConfirm();
    setEditor(null);
    showToast(`已保存技能「${title}」`, { tone: 'success' });
  };

  const handleUseInComposer = (skill: PersonalSkill): void => {
    hapticTap();
    store.selectSkillForComposer(skill);
  };

  const installedBySlug = React.useMemo(() => {
    const map = new Map<string, PersonalSkill>();
    for (const s of state.skills) map.set(s.slug, s);
    return map;
  }, [state.skills]);

  const loadSkillHub = React.useCallback(
    async (searchText: string, catId: string, page = 1, append = false) => {
      if (append) setSkillHubLoadingMore(true);
      else setSkillHubLoading(true);
      setSkillHubError(null);
      try {
        const res = await fetchSkillHubPage({
          page,
          pageSize: 24,
          category: catId,
          query: searchText.trim(),
        });
        setSkillHubTotal(res.total);
        setSkillHubPage(res.page);
        setSkillHubHasMore(res.hasMore);
        setSkillHubItems((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((x) => x.slug));
          return [...prev, ...res.items.filter((x) => !seen.has(x.slug))];
        });
        skillHubLoadedRef.current = true;
      } catch (err) {
        setSkillHubError(err instanceof Error ? err.message : String(err));
      } finally {
        setSkillHubLoading(false);
        setSkillHubLoadingMore(false);
      }
    },
    [],
  );

  React.useEffect(() => {
    if (!skillHubLoadedRef.current && !query.trim() && skillHubCategory === 'all') {
      void loadSkillHub('', 'all', 1, false);
      return;
    }
    const timer = setTimeout(() => {
      void loadSkillHub(query, skillHubCategory, 1, false);
    }, 320);
    return () => clearTimeout(timer);
  }, [loadSkillHub, query, skillHubCategory]);

  // 为此前已安装的旧 SkillHub 技能静默补齐 iconUrl 并同步校准 requiresApiKey 元信息
  React.useEffect(() => {
    if (skillHubItems.length === 0 || state.skills.length === 0) return;
    for (const item of skillHubItems) {
      const slugKey = sanitizeSkillSlug(item.slug);
      if (backfilledIconSlugsRef.current.has(slugKey)) continue;
      const existing = installedBySlug.get(slugKey);
      if (!existing || existing.builtin) continue;
      const needIcon = Boolean(item.iconUrl && !existing.iconUrl);
      const needMarketAuth = Boolean(item.requiresApiKey && !existing.requiresApiKey);
      const needClearStaleAuth = Boolean(
        !item.requiresApiKey &&
          existing.requiresApiKey &&
          !existing.tokenUrl &&
          !existing.primaryEnv,
      );
      if (needIcon || needMarketAuth || needClearStaleAuth) {
        backfilledIconSlugsRef.current.add(slugKey);
        const nextSkill: PersonalSkill = {
          ...existing,
          ...(item.iconUrl && !existing.iconUrl ? { iconUrl: item.iconUrl } : {}),
        };
        if (needMarketAuth) {
          nextSkill.requiresApiKey = true;
          nextSkill.requiresApiKeySource = 'market';
        } else if (needClearStaleAuth) {
          delete nextSkill.requiresApiKey;
          delete nextSkill.requiresApiKeySource;
        }
        void store.savePersonalSkill(nextSkill);
      }
    }
  }, [installedBySlug, skillHubItems, state.skills.length]);

  const openSkillHubDetail = React.useCallback(async (item: SkillMarketItem) => {
    hapticTap();
    setDetailMarketSkill(item);
    setDetailPreviewMd(null);
    setDetailPreviewMode('rendered');
    setDetailPreviewSkill(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const fetched = await fetchSkillHubSkill(item.slug, {
        fallbackMeta: {
          name: item.name,
          description: item.description,
          category: item.category,
          tags: item.tags,
          requiresApiKey: item.requiresApiKey,
          iconUrl: item.iconUrl,
        },
      });
      setDetailPreviewMd(fetched.markdown);
      setDetailPreviewSkill(fetched.skill);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const handleInstallSkillHubDetail = async (): Promise<void> => {
    if (!detailMarketSkill || detailInstalling) return;
    setDetailInstalling(true);
    try {
      const skillToSave =
        detailPreviewSkill ??
        (
          await fetchSkillHubSkill(detailMarketSkill.slug, {
            fallbackMeta: {
              name: detailMarketSkill.name,
              description: detailMarketSkill.description,
              category: detailMarketSkill.category,
              tags: detailMarketSkill.tags,
              requiresApiKey: detailMarketSkill.requiresApiKey,
              iconUrl: detailMarketSkill.iconUrl,
            },
          })
        ).skill;
      await store.savePersonalSkill(skillToSave);
      hapticConfirm();
      setDetailMarketSkill(null);
      showToast(`已安装技能「${skillToSave.title}」，对话中可直接自动触发或从 + → 技能 选用`, {
        tone: 'success',
        durationMs: 3200,
      });
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      setDetailInstalling(false);
    }
  };

  const handleInstallFromUrl = async (): Promise<void> => {
    const clean = urlInput.trim();
    if (!clean || urlImporting) return;
    setUrlImporting(true);
    setUrlImportError(null);
    try {
      const fetched = await fetchSkillFromUrl(clean);
      await store.savePersonalSkill(fetched.skill);
      hapticConfirm();
      setUrlImportOpen(false);
      setUrlInput('');
      showToast(`已从链接安装技能「${fetched.skill.title}」`, { tone: 'success', durationMs: 3000 });
    } catch (err) {
      setUrlImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setUrlImporting(false);
    }
  };

  const handleLaunchAiSkillInstall = (item?: SkillMarketItem): void => {
    hapticTap();
    setDetailMarketSkill(null);
    setUrlImportOpen(false);
    const prompt = item
      ? `请帮我安装 SkillHub 技能「${item.name}」（slug: ${item.slug}），如它包含本地脚本或需要结合我的使用习惯做微调，请先说明再调用 install_skill 安装。`
      : '请帮我从 SkillHub 或 GitHub 查找并安装一个好用的技能（你可以先问我想要哪方面的能力，或者推荐 3 个最热门的办公/调研技能）。';
    void store.launchAiExtensionInstall(prompt);
  };

  const q = query.trim().toLowerCase();
  const filteredSkillHub = skillHubItems;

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
        <ScreenStack screenKey={pageMode} depth={pageMode === 'mine' ? 1 : 0}>
        {pageMode === 'hub' ? (
          <View
            style={styles.hubStage}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              if (h > 0 && Math.abs(h - viewportH) > 1) setViewportH(h);
            }}
          >
            <ScrollView
              ref={hubScrollRef}
              contentContainerStyle={styles.scrollHub}
              keyboardShouldPersistTaps="handled"
              scrollEventThrottle={16}
              onScroll={(e) => {
                const y = e.nativeEvent.contentOffset.y;
                scrollYRef.current = y;
                const nextPinned = shouldPinStickyHeader(y, topGroupHRef.current);
                if (nextPinned !== isStickyRef.current) {
                  isStickyRef.current = nextPinned;
                  setIsSticky(nextPinned);
                }
              }}
            >
              {/* Child 0: 顶部区（通知、我的技能入口、横滑精选、AI/GitHub 快捷操作） */}
              <View
                style={styles.topGroup}
                onLayout={(e) => {
                  const h = e.nativeEvent.layout.height;
                  if (h > 0) {
                    topGroupHRef.current = h;
                    const nextPinned = shouldPinStickyHeader(scrollYRef.current, h);
                    if (nextPinned !== isStickyRef.current) {
                      isStickyRef.current = nextPinned;
                      setIsSticky(nextPinned);
                    }
                  }
                }}
              >
              {/* WorkBuddy 风格顶部入口：+ 我的技能 */}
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

              {/* AI 一句话安装 & GitHub / 本地导入快捷入口 */}
              <View style={styles.quickActionRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => handleLaunchAiSkillInstall()}
                  style={({ pressed }) => [styles.quickActionPill, styles.quickActionPillPrimary, pressed && styles.pressed]}
                >
                  <BrandIcon name="sparkles" size={14} color={palette.blue} />
                  <Text style={styles.quickActionPrimaryText}>AI 帮我找并装</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    hapticTap();
                    setUrlImportError(null);
                    setUrlImportOpen(true);
                  }}
                  style={({ pressed }) => [styles.quickActionPill, pressed && styles.pressed]}
                >
                  <BrandIcon name="plus" size={14} color={palette.textDim} />
                  <Text style={styles.quickActionText}>GitHub 直装</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleImportLocalMarkdownFile()}
                  style={({ pressed }) => [styles.quickActionPill, pressed && styles.pressed]}
                >
                  <BrandIcon name="fileText" size={14} color={palette.textDim} />
                  <Text style={styles.quickActionText}>导入 .md</Text>
                </Pressable>
              </View>
            </View>

            {/* Child 1: 流内 Tab 占位（未吸顶时正常交互；吸顶时交由独立浮层接管，零触摸错位） */}
            {renderStickyTabsBar(false)}

            {/* Child 2: SkillHub 技能卡片列表区（带 minHeight 锁定 + 统一分类切换过渡） */}
            <AnimatedTabContent tabKey={skillHubCategory} style={[styles.listSection, { minHeight: listMinHeight }]}>
                <View style={styles.listCol}>
                  {/* 引用源声明栏 */}
                  <View style={styles.sourceBar}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.sourceTitle} numberOfLines={1}>
                        引用源：SkillHub 开放技能市场
                        {skillHubTotal > 0 ? ` · 共收录 ${skillHubTotal.toLocaleString()} 个技能` : ''}
                      </Text>
                      <Text style={styles.sourceSub} numberOfLines={1}>
                        skillhub.cn（国内加速镜像）· 支持分页浏览与全库搜索
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="link"
                      onPress={() => {
                        hapticTap();
                        store.openInAppBrowser(SKILLHUB_SITE_URL);
                      }}
                      style={styles.sourceLinkBtn}
                    >
                      <Text style={styles.sourceLinkText}>访问官网</Text>
                    </Pressable>
                  </View>

                  {skillHubLoading ? (
                    <View style={styles.loadingWrap}>
                      <ActivityIndicator color={palette.blue} />
                      <Text style={styles.loadingText}>正在连接 SkillHub 国内高速市场…</Text>
                    </View>
                  ) : skillHubError ? (
                    <View style={styles.errorCard}>
                      <Text style={styles.skillTitle}>SkillHub 暂时无法连接</Text>
                      <Text style={styles.skillDesc}>{skillHubError}</Text>
                      <View style={styles.quickActionRow}>
                        <Btn
                          label="重试"
                          kind="ghost"
                          onPress={() => void loadSkillHub(query, skillHubCategory, 1, false)}
                        />
                        <Btn label="改用 GitHub 直装" kind="primary" onPress={() => setUrlImportOpen(true)} />
                      </View>
                    </View>
                  ) : filteredSkillHub.length === 0 ? (
                    <Text style={styles.emptyText}>
                      SkillHub 暂未匹配到相关技能，可切换「全部热门」、换关键词或让 AI 现场为你定制。
                    </Text>
                  ) : (
                    <>
                      {filteredSkillHub.map((item) => {
                        const slugKey = sanitizeSkillSlug(item.slug);
                        const installed = installedBySlug.get(slugKey);
                        const fallbackIcon: BrandIconName =
                          item.category === 'research'
                            ? 'search'
                            : item.category === 'data'
                              ? 'terminal'
                              : item.category === 'life'
                                ? 'sparkles'
                                : 'fileText';
                        return (
                          <Pressable
                            key={`sh-${item.slug}`}
                            accessibilityRole="button"
                            onPress={() => void openSkillHubDetail(item)}
                            style={({ pressed }) => [styles.hubRowCard, pressed && styles.pressed]}
                          >
                            <SkillAvatar
                              uri={item.iconUrl}
                              fallbackIcon={fallbackIcon}
                              bg={palette.blueSoft}
                              fg={palette.blue}
                              size={42}
                              borderRadius={12}
                              iconSize={20}
                            />
                            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                              <View style={styles.titleRow}>
                                <Text style={styles.skillTitle} numberOfLines={1}>
                                  {item.name}
                                </Text>
                                {installed ? (
                                  <View style={[styles.capBadge, { backgroundColor: palette.okSoft }]}>
                                    <Text style={[styles.capBadgeText, { color: palette.ok }]}>已装</Text>
                                  </View>
                                ) : null}
                                {item.verified ? (
                                  <View style={[styles.capBadge, styles.capBadgeBlue]}>
                                    <Text style={[styles.capBadgeText, { color: palette.blue }]}>认证</Text>
                                  </View>
                                ) : null}
                                {item.requiresApiKey ? (
                                  <View style={[styles.capBadge, styles.capBadgeGold]}>
                                    <Text style={[styles.capBadgeText, { color: palette.gold }]}>需授权</Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text style={styles.skillDesc} numberOfLines={2}>
                                {item.description}
                              </Text>
                              <Text style={styles.marketMeta}>
                                {item.publisherName ? `${item.publisherName} · ` : ''}
                                {item.downloads >= 10000
                                  ? `${(item.downloads / 10000).toFixed(1)}万次下载`
                                  : `${item.downloads} 次下载`}
                              </Text>
                            </View>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={installed ? `使用 ${item.name}` : `查看并安装 ${item.name}`}
                              onPress={() =>
                                installed ? handleUseInComposer(installed) : void openSkillHubDetail(item)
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
                      })}

                      {skillHubHasMore ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={skillHubLoadingMore}
                          onPress={() =>
                            void loadSkillHub(query, skillHubCategory, skillHubPage + 1, true)
                          }
                          style={({ pressed }) => [styles.loadMoreBtn, pressed && styles.pressed]}
                        >
                          {skillHubLoadingMore ? (
                            <ActivityIndicator size="small" color={palette.blue} />
                          ) : null}
                          <Text style={styles.loadMoreText}>
                            {skillHubLoadingMore
                              ? '正在加载下一页…'
                              : `加载更多技能（已展示 ${filteredSkillHub.length} / ${skillHubTotal.toLocaleString()}）`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </>
                  )}
                </View>
            </AnimatedTabContent>
          </ScrollView>
          {isSticky ? (
            <View style={styles.stickyOverlayHost} pointerEvents="box-none">
              {renderStickyTabsBar(true)}
            </View>
          ) : null}
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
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
                      label={generatingDraft === 'nl' ? 'AI 正在生成…' : 'AI 一句话生成'}
                      kind="primary"
                      disabled={!nlPrompt.trim() || generatingDraft !== null}
                      onPress={() => void handleGenerateDraft()}
                      style={{ flex: 1 }}
                    />
                    <Btn
                      label={generatingDraft === 'distill' ? 'AI 正在沉淀…' : '沉淀当前对话'}
                      kind="ghost"
                      disabled={generatingDraft !== null}
                      onPress={() => void handleDistillCurrent()}
                      style={{ flex: 1 }}
                    />
                  </View>
                  <View style={styles.btnRow}>
                    <Btn
                      label="导入本地 .md 文件"
                      kind="ghost"
                      onPress={() => void handleImportLocalMarkdownFile()}
                      style={{ flex: 1 }}
                    />
                    <Btn
                      label="粘贴 SKILL.md"
                      kind="ghost"
                      onPress={() => {
                        hapticTap();
                        setPasteImportOpen(true);
                      }}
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
                {myFilteredSkills.length === 0 ? (
                  <View style={{ paddingVertical: 14, gap: 8 }}>
                    <Text style={styles.hint}>
                      还没有安装任何技能。你可以在上方用 AI 一句话生成、导入本地 SKILL.md，或返回技能市场从 SkillHub / GitHub 一键安装。
                    </Text>
                    <Btn
                      label="去技能市场逛逛"
                      kind="ghost"
                      onPress={() => {
                        hapticTap();
                        setPageMode('hub');
                      }}
                    />
                  </View>
                ) : null}
                {myFilteredSkills.map((skill) => {
                  const badges = skillCapabilityBadges(skill, state.mcpServers);
                  const spec = skillIconSpec(skill, palette);
                  const isEnabled = skill.enabled !== false;
                  return (
                    <View
                      key={`mine-${skill.slug}`}
                      style={[styles.skillItem, !isEnabled && { opacity: 0.56 }]}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                        <SkillAvatar
                          uri={skill.iconUrl}
                          fallbackIcon={spec.icon}
                          bg={spec.bg}
                          fg={spec.fg}
                          size={38}
                          borderRadius={10}
                          iconSize={18}
                        />
                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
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
                      </View>

                      <View style={styles.skillActions}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => handleUseInComposer(skill)}
                          style={[styles.actionBtn, { backgroundColor: palette.blueSoft }]}
                        >
                          <Text style={[styles.actionBtnText, { color: palette.blue }]}>去使用</Text>
                        </Pressable>
                        {skill.tokenUrl ? (
                          <Pressable
                            accessibilityRole="link"
                            onPress={() => {
                              hapticTap();
                              store.openInAppBrowser(skill.tokenUrl!);
                            }}
                            style={[styles.actionBtn, { backgroundColor: palette.warnSoft }]}
                          >
                            <Text style={[styles.actionBtnText, { color: palette.warn }]}>
                              获取 Token
                            </Text>
                          </Pressable>
                        ) : null}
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
                          accessibilityRole="switch"
                          accessibilityState={{ checked: isEnabled }}
                          onPress={() => {
                            hapticTap();
                            void store.toggleSkillEnabled(skill.slug, !isEnabled);
                          }}
                          style={[
                            styles.actionBtn,
                            isEnabled && { backgroundColor: palette.okSoft },
                          ]}
                        >
                          <Text
                            style={[
                              styles.actionBtnText,
                              isEnabled && { color: palette.ok },
                            ]}
                          >
                            {isEnabled ? '已启用' : '已停用'}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => openEditorWithSkill(skill)}
                          style={styles.actionBtn}
                        >
                          <Text style={styles.actionBtnText}>编辑</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void handleShareSkill(skill)}
                          style={styles.actionBtn}
                        >
                          <Text style={styles.actionBtnText}>导出</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void handleConfirmDeleteSkill(skill)}
                          style={styles.actionBtn}
                        >
                          <Text style={[styles.actionBtnText, { color: palette.danger }]}>删除</Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
              </View>
          </ScrollView>
        )}
        </ScreenStack>
      </SmoothKeyboardAvoid>

      {/* 粘贴 SKILL.md 源码导入弹窗 */}
      <AnimatedModal
        visible={pasteImportOpen}
        variant="dialog"
        onRequestClose={() => setPasteImportOpen(false)}
        contentStyle={{ justifyContent: 'center', paddingHorizontal: space.lg }}
      >
        <View style={styles.card}>
          <View style={styles.rowTop}>
            <Text style={styles.cardTitle}>粘贴 SKILL.md 源码导入</Text>
            <Pressable onPress={() => setPasteImportOpen(false)}>
              <BrandIcon name="close" size={18} color={palette.textDim} />
            </Pressable>
          </View>
          <Text style={styles.hint}>
            直接粘贴完整的 SKILL.md（支持 YAML frontmatter 或纯 Markdown 规范），解析后即可编辑保存。
          </Text>
          <TextInput
            style={styles.multilineInput}
            value={pasteImportText}
            onChangeText={setPasteImportText}
            multiline
            textAlignVertical="top"
            placeholder={'---\ntitle: 我的技能\ndescription: 一句话说明\n---\n\n## 执行步骤\n1. ...'}
            placeholderTextColor={palette.textFaint}
          />
          <View style={styles.btnRow}>
            <Btn
              label="从剪贴板粘贴"
              kind="ghost"
              onPress={async () => {
                const clip = await Clipboard.getString().catch(() => '');
                if (clip.trim()) setPasteImportText(clip);
                else showToast('剪贴板为空', { tone: 'info' });
              }}
              style={{ flex: 1 }}
            />
            <Btn
              label="解析导入"
              kind="primary"
              disabled={!pasteImportText.trim()}
              onPress={handleImportPastedMarkdown}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      </AnimatedModal>

      {/* SkillHub 技能详情预览与安装抽屉 */}
      <BottomSheet
        visible={Boolean(detailMarketSkill)}
        onClose={() => {
          if (!detailInstalling) setDetailMarketSkill(null);
        }}
      >
        {detailMarketSkill ? (() => {
          const installedDetailSkill = installedBySlug.get(sanitizeSkillSlug(detailMarketSkill.slug));
          const mcpReq = detailPreviewMd
            ? detectSkillMcpRequirement(detailPreviewMd, {
                requiresApiKey: detailMarketSkill.requiresApiKey,
              })
            : null;
          const renderedPreviewText = detailPreviewMd
            ? stripSkillFrontmatter(detailPreviewMd).slice(0, 4200)
            : '';
          const detailSheetHeight = Math.min(Math.max(430, Math.round(windowHeight * 0.76)), 610);
          return (
          <View style={[styles.detailFixedSheet, { height: detailSheetHeight }]}>
            {/* 顶部固定区：图标 + 标题 + 原页直达 + 简介 + 精准 MCP/授权提示（不滚动） */}
            <View style={styles.detailHeaderSection}>
              <View style={styles.rowTop}>
                <SkillAvatar
                  uri={detailMarketSkill.iconUrl}
                  fallbackIcon="sparkles"
                  bg={palette.blueSoft}
                  fg={palette.blue}
                  size={40}
                  borderRadius={11}
                  iconSize={19}
                />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={styles.titleRow}>
                    <Text style={styles.sheetTitle} numberOfLines={1}>
                      {detailMarketSkill.name}
                    </Text>
                    {installedDetailSkill ? (
                      <View style={[styles.capBadge, { backgroundColor: palette.okSoft }]}>
                        <Text style={[styles.capBadgeText, { color: palette.ok }]}>已安装</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.marketMeta} numberOfLines={1}>
                    {detailMarketSkill.publisherName || detailMarketSkill.slug}
                    {detailMarketSkill.version ? ` · v${detailMarketSkill.version}` : ''}
                    {detailMarketSkill.downloads > 0
                      ? ` · ${detailMarketSkill.downloads >= 10000 ? `${(detailMarketSkill.downloads / 10000).toFixed(1)}万次` : `${detailMarketSkill.downloads}次`}`
                      : ''}
                  </Text>
                </View>
                {detailMarketSkill.sourceUrl ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      hapticTap();
                      const targetUrl = detailMarketSkill.sourceUrl!;
                      setDetailMarketSkill(null);
                      store.openInAppBrowser(targetUrl);
                    }}
                    style={styles.sourceLinkBtn}
                  >
                    <Text style={styles.sourceLinkText}>原页</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => !detailInstalling && setDetailMarketSkill(null)}
                  hitSlop={8}
                >
                  <BrandIcon name="close" size={16} color={palette.textDim} />
                </Pressable>
              </View>

              <Text style={styles.hint} numberOfLines={2}>
                {detailMarketSkill.description}
              </Text>

              {mcpReq?.summary ? (
                <View style={styles.mcpNoticeBox}>
                  <Text style={styles.mcpNoticeText} numberOfLines={2}>
                    <Text style={styles.mcpNoticeTitle}>
                      {mcpReq.usesMcp ? 'MCP 联动：' : '授权提示：'}
                    </Text>
                    {mcpReq.summary}
                  </Text>
                  <View style={styles.mcpNoticeBtnRow}>
                    {mcpReq.endpoints[0] && isTencentDocsMcpUrl(mcpReq.endpoints[0]) ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          hapticTap();
                          const endpoint = mcpReq.endpoints[0]!;
                          setDetailMarketSkill(null);
                          void store.startMcpOAuth({
                            serverName: detailMarketSkill.name || '腾讯文档',
                            serverUrl: endpoint,
                            transport: 'streamable-http',
                            enableOnSuccess: true,
                            preferTencentPoll: true,
                          });
                        }}
                        style={styles.authActionBtn}
                      >
                        <Text style={styles.authActionText}>一键微信授权 MCP</Text>
                      </Pressable>
                    ) : mcpReq.tokenUrl ? (
                      <Pressable
                        accessibilityRole="link"
                        onPress={() => {
                          hapticTap();
                          const target = mcpReq.tokenUrl!;
                          setDetailMarketSkill(null);
                          store.openInAppBrowser(target);
                        }}
                        style={styles.authActionBtn}
                      >
                        <Text style={styles.authActionText}>去官方授权页</Text>
                      </Pressable>
                    ) : null}
                    {mcpReq.usesMcp ? (
                      <Pressable
                        onPress={() => {
                          hapticTap();
                          setDetailMarketSkill(null);
                          store.openSettingsPage('mcp');
                        }}
                        style={styles.mcpNoticeLink}
                      >
                        <Text style={styles.sourceLinkText}>去配置 MCP ›</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}
            </View>

            {/* 中间独立可滚区：仅 SKILL.md 规范预览内部滚动，外层弹窗纹丝不动 */}
            <View style={styles.previewBoxFlex}>
              <View style={styles.rowTop}>
                <Text style={styles.label}>SKILL.md 规范预览</Text>
                {detailPreviewMd ? (
                  <View style={styles.previewModeRow}>
                    <Pressable
                      onPress={() => setDetailPreviewMode('rendered')}
                      style={[
                        styles.previewModeChip,
                        detailPreviewMode === 'rendered' && styles.previewModeChipActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.previewModeText,
                          detailPreviewMode === 'rendered' && styles.previewModeTextActive,
                        ]}
                      >
                        排版
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setDetailPreviewMode('raw')}
                      style={[
                        styles.previewModeChip,
                        detailPreviewMode === 'raw' && styles.previewModeChipActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.previewModeText,
                          detailPreviewMode === 'raw' && styles.previewModeTextActive,
                        ]}
                      >
                        源码
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
              {detailLoading ? (
                <View style={styles.loadingWrapSm}>
                  <ActivityIndicator size="small" color={palette.blue} />
                  <Text style={styles.loadingText}>正在加载 SKILL.md 原文…</Text>
                </View>
              ) : detailError ? (
                <Text style={[styles.hint, { color: palette.danger }]}>{detailError}</Text>
              ) : (
                <ScrollView
                  style={styles.previewScrollFlex}
                  contentContainerStyle={{ paddingBottom: 8 }}
                  nestedScrollEnabled
                >
                  {detailPreviewMode === 'rendered' && renderedPreviewText ? (
                    <MarkdownView
                      text={renderedPreviewText}
                      variant="secondary"
                      streaming={false}
                      selectable
                    />
                  ) : (
                    <Text style={styles.previewCode} selectable>
                      {(detailPreviewMd ?? '').slice(0, 3200)}
                    </Text>
                  )}
                </ScrollView>
              )}
            </View>

            {/* 底部常驻操作区：打开弹窗瞬间即立即可点，绝不用滑动 */}
            <View style={styles.detailFooter}>
              {installedDetailSkill ? (
                <View style={{ gap: 8 }}>
                  <Btn
                    label="去对话使用"
                    kind="primary"
                    disabled={detailInstalling}
                    onPress={() => {
                      setDetailMarketSkill(null);
                      handleUseInComposer(installedDetailSkill);
                    }}
                  />
                  <View style={styles.installedActionRow}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        hapticTap();
                        setDetailMarketSkill(null);
                        setPageMode('mine');
                        openEditorWithSkill(installedDetailSkill);
                      }}
                      style={styles.installedSubBtn}
                    >
                      <Text style={styles.installedSubText}>编辑规范</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={detailInstalling || detailLoading}
                      onPress={() => void handleInstallSkillHubDetail()}
                      style={styles.installedSubBtn}
                    >
                      <Text style={styles.installedSubText}>
                        {detailInstalling ? '更新中…' : '更新覆盖'}
                      </Text>
                    </Pressable>
                    {!installedDetailSkill.builtin ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={detailInstalling}
                        onPress={() => {
                          hapticTap();
                          setDetailMarketSkill(null);
                          void store.deletePersonalSkill(installedDetailSkill.slug);
                          showToast(`已卸载技能「${installedDetailSkill.title}」`, { tone: 'info' });
                        }}
                        style={styles.installedSubBtn}
                      >
                        <Text style={[styles.installedSubText, { color: palette.danger }]}>卸载</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : (
                <View style={styles.detailInstallRow}>
                  <Btn
                    label="交给 AI 装"
                    kind="ghost"
                    disabled={detailInstalling}
                    onPress={() => handleLaunchAiSkillInstall(detailMarketSkill)}
                    style={{ flex: 0.9 }}
                  />
                  <Btn
                    label={detailInstalling ? '安装中…' : '同意并安装'}
                    kind="primary"
                    disabled={detailInstalling || detailLoading}
                    onPress={() => void handleInstallSkillHubDetail()}
                    style={{ flex: 1.4 }}
                  />
                </View>
              )}
            </View>
          </View>
          );
        })() : null}
      </BottomSheet>

      {/* GitHub / 任意 SKILL.md 链接快速直装抽屉 */}
      <BottomSheet
        visible={urlImportOpen}
        onClose={() => {
          if (!urlImporting) setUrlImportOpen(false);
        }}
      >
        <View style={styles.sheetBody}>
          <View style={styles.rowTop}>
            <Text style={styles.sheetTitle}>从 GitHub 链接安装技能</Text>
            <Pressable onPress={() => !urlImporting && setUrlImportOpen(false)} hitSlop={8}>
              <BrandIcon name="close" size={16} color={palette.textDim} />
            </Pressable>
          </View>
          <Text style={styles.hint}>
            粘贴 GitHub 仓库地址（如 `https://github.com/owner/repo`）、`owner/repo` 或 `SKILL.md` 文件链接，自动解析安装到工作区。
          </Text>
          <TextInput
            style={styles.input}
            value={urlInput}
            onChangeText={setUrlInput}
            placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
            placeholderTextColor={palette.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
          />
          {urlImportError ? (
            <Text style={[styles.hint, { color: palette.danger }]}>{urlImportError}</Text>
          ) : null}
          <View style={{ gap: 8 }}>
            <Btn
              label={urlImporting ? '正在拉取解析…' : '同意并安装'}
              kind="primary"
              disabled={urlImporting || !urlInput.trim()}
              onPress={() => void handleInstallFromUrl()}
            />
            <Btn
              label="交给 AI 自动调研并安装"
              kind="ghost"
              disabled={urlImporting}
              onPress={() => {
                const target = urlInput.trim();
                setUrlImportOpen(false);
                void store.launchAiExtensionInstall(
                  target
                    ? `请帮我把 ${target} 安装成个人技能（自动读取 SKILL.md，整理后调用 install_skill 安装）。`
                    : '请帮我从 GitHub 或 SkillHub 找一个实用的技能安装到手机里。',
                );
              }}
            />
          </View>
        </View>
      </BottomSheet>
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
    quickActionRow: { flexDirection: 'row', gap: 8 },
    quickActionPill: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 9,
      paddingHorizontal: 10,
      borderRadius: radius.md,
      backgroundColor: t.palette.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    quickActionPillPrimary: {
      backgroundColor: t.palette.blueSoft,
      borderColor: t.palette.blue,
    },
    quickActionPrimaryText: { fontSize: 12.5, fontWeight: '600', color: t.palette.blue },
    quickActionText: { fontSize: 12.5, fontWeight: '600', color: t.palette.text },
    loadingWrap: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 28 },
    loadingWrapSm: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
    loadingText: { fontSize: 12.5, color: t.palette.textDim },
    errorCard: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      gap: 10,
    },
    marketMeta: { fontSize: 11, color: t.palette.textFaint },
    detailFixedSheet: {
      paddingHorizontal: space.md,
      paddingTop: space.sm,
      paddingBottom: space.md,
      gap: 10,
      flexDirection: 'column',
    },
    detailHeaderSection: { gap: 8 },
    previewBoxFlex: {
      flex: 1,
      minHeight: 110,
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: 11,
      gap: 8,
    },
    previewScrollFlex: { flex: 1 },
    detailFooter: {
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.palette.border,
    },
    detailInstallRow: { flexDirection: 'row', gap: 10 },
    sheetBody: { padding: space.md, gap: 12, paddingBottom: 24 },
    sheetTitle: { fontSize: 16.5, fontWeight: '700', color: t.palette.text },
    previewCode: { fontSize: 11.5, color: t.palette.textDim, fontFamily: font.mono, lineHeight: 17 },
    previewModeRow: { flexDirection: 'row', gap: 4 },
    previewModeChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: t.palette.bgElevated,
    },
    previewModeChipActive: { backgroundColor: t.palette.blueSoft },
    previewModeText: { fontSize: 11, fontWeight: '600', color: t.palette.textFaint },
    previewModeTextActive: { color: t.palette.blue },
    mcpNoticeBox: {
      backgroundColor: t.palette.warnSoft,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.warn,
      padding: 10,
      gap: 5,
    },
    mcpNoticeTitle: { fontSize: 12, fontWeight: '700', color: t.palette.warn },
    mcpNoticeText: { fontSize: 12, lineHeight: 17.5, color: t.palette.text },
    mcpNoticeBtnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 4 },
    authActionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blue,
    },
    authActionText: { fontSize: 11.5, fontWeight: '700', color: '#fff' },
    mcpNoticeLink: { alignSelf: 'flex-start', paddingVertical: 4 },
    hubStage: { flex: 1, position: 'relative' },
    scrollHub: { paddingBottom: 40 },
    topGroup: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: 4, gap: 12 },
    stickyOverlayHost: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      zIndex: 20,
    },
    stickyTabsWrap: {
      backgroundColor: t.palette.bg,
      paddingHorizontal: space.md,
      paddingTop: 12,
      paddingBottom: 12,
      gap: 14,
    },
    stickyTabsWrapPinned: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    stickyTabsHiddenSlot: { opacity: 0 },
    listSection: { paddingHorizontal: space.md, paddingTop: 6 },
    installedActionRow: { flexDirection: 'row', gap: 8 },
    installedSubBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: t.palette.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    installedSubText: { fontSize: 13, fontWeight: '600', color: t.palette.text },
    sourceBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      paddingHorizontal: 12,
      paddingVertical: 9,
    },
    sourceTitle: { fontSize: 12, fontWeight: '600', color: t.palette.text },
    sourceSub: { fontSize: 11, color: t.palette.textFaint, marginTop: 1 },
    sourceLinkBtn: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    sourceLinkText: { fontSize: 11.5, fontWeight: '600', color: t.palette.blue },
    sourceLinkInline: {
      alignSelf: 'flex-start',
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    loadMoreBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 12,
      borderRadius: radius.md,
      backgroundColor: t.palette.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      marginTop: 4,
    },
    loadMoreText: { fontSize: 13, fontWeight: '600', color: t.palette.blue },
    pressed: { opacity: 0.72 },
  });
