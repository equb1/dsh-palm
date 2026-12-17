import React from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Clipboard,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  computeMcpToolBudget,
  isReadOnlyMcpTool,
  MCP_MAX_ENABLED_SERVERS,
  parseMcpConfigJson,
  validateMcpUrl,
  type McpServerConfig,
  type McpToolDef,
  type McpTransport,
} from '../../lib/mcpCore';
import { isTencentDocsMcpUrl } from '../../lib/mcpOAuthCore';
import {
  CURATED_MCP_CONNECTORS,
  fetchOfficialMcpRegistry,
  findMcpAuthGuideByUrl,
  MCP_REGISTRY_TOPICS,
  OFFICIAL_MCP_REGISTRY_SITE_URL,
  type McpMarketItem,
} from '../../lib/extensionMarketCore';
import { hapticConfirm, hapticTap } from '../../lib/haptics';
import { confirmAppDialog, showToast } from '../../lib/uiDialog';
import { store, useStore } from '../useStore';
import { BottomSheet, BrandIcon } from '../components';
import { AnimatedModal } from '../components/AnimatedModal';
import { AnimatedTabContent, SmoothCollapse } from '../components/MotionPrimitives';
import { ScreenStack } from '../components/ScreenStack';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  computeStickyListMinHeight,
  computeTabSwitchTargetScrollY,
  shouldPinStickyHeader,
} from './stickyTabLayout';

type PageMode = 'market' | 'mine';
type MarketTab = 'curated' | 'registry' | 'manual';

function toneColors(
  tone: McpMarketItem['badgeTone'],
  palette: Theme['palette'],
): { bg: string; fg: string } {
  switch (tone) {
    case 'ok':
      return { bg: palette.okSoft, fg: palette.ok };
    case 'violet':
      return { bg: palette.violetSoft, fg: palette.violet };
    case 'warn':
      return { bg: palette.warnSoft, fg: palette.warn };
    case 'gold':
      return { bg: palette.goldSoft, fg: palette.gold };
    case 'blue':
    default:
      return { bg: palette.blueSoft, fg: palette.blue };
  }
}

function RemoteMcpAvatar({
  uri,
  uris,
  bg,
  fg,
}: {
  uri?: string;
  uris?: string[];
  bg: string;
  fg: string;
}): React.ReactElement {
  const candidates = React.useMemo(() => {
    const out: string[] = [];
    if (Array.isArray(uris)) {
      for (const u of uris) {
        if (u && !out.includes(u)) out.push(u);
      }
    }
    if (uri && !out.includes(uri)) out.unshift(uri);
    return out;
  }, [uri, uris]);
  const key = candidates.join('|');
  const [idx, setIdx] = React.useState(0);
  React.useEffect(() => {
    setIdx(0);
  }, [key]);
  const currentUri = candidates[idx];
  if (currentUri) {
    return (
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 12,
          backgroundColor: bg,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <Image
          source={{ uri: currentUri }}
          onError={() => setIdx((prev) => prev + 1)}
          style={{ width: 32, height: 32, borderRadius: 7 }}
          resizeMode="contain"
        />
      </View>
    );
  }
  return (
    <View
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        backgroundColor: bg,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <BrandIcon name="globe" size={20} color={fg} strokeWidth={1.8} />
    </View>
  );
}

export function McpScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [pageMode, setPageMode] = React.useState<PageMode>('market');
  const [marketTab, setMarketTab] = React.useState<MarketTab>('curated');
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');

  // 官方 MCP Registry 在线数据（支持话题快捷筛选 + cursor 分页加载更多）
  const [registryTopic, setRegistryTopic] = React.useState<string>('');
  const [registryItems, setRegistryItems] = React.useState<McpMarketItem[]>([]);
  const [registryNextCursor, setRegistryNextCursor] = React.useState<string | undefined>(undefined);
  const [registryLoading, setRegistryLoading] = React.useState(false);
  const [registryLoadingMore, setRegistryLoadingMore] = React.useState(false);
  const [registryError, setRegistryError] = React.useState<string | null>(null);
  const [hiddenDesktopCount, setHiddenDesktopCount] = React.useState(0);
  const [showDesktopOnly, setShowDesktopOnly] = React.useState(false);
  const registryLoadedRef = React.useRef(false);

  // WorkBuddy 风格详情与授权确认抽屉
  const [selectedItem, setSelectedItem] = React.useState<McpMarketItem | null>(null);
  const [sheetUrl, setSheetUrl] = React.useState('');
  const [sheetToken, setSheetToken] = React.useState('');
  const [sheetTransport, setSheetTransport] = React.useState<McpTransport>('streamable-http');
  const [sheetSaveDisabled, setSheetSaveDisabled] = React.useState(false);
  const [sheetConnecting, setSheetConnecting] = React.useState(false);
  const [sheetFeedback, setSheetFeedback] = React.useState<string | null>(null);
  const [sheetManualTokenOpen, setSheetManualTokenOpen] = React.useState(false);

  // 手动接入 / 编辑表单
  const [curatedCategory, setCuratedCategory] = React.useState<string>('全部');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [transport, setTransport] = React.useState<McpTransport>('streamable-http');
  const [token, setToken] = React.useState('');
  const [authHeaderMode, setAuthHeaderMode] = React.useState<'bearer' | 'raw' | 'x-api-key'>('bearer');
  const [customHeaders, setCustomHeaders] = React.useState<Array<{ key: string; value: string }>>([]);
  const [jsonImportOpen, setJsonImportOpen] = React.useState(false);
  const [jsonImportText, setJsonImportText] = React.useState('');
  const [toolSearchQuery, setToolSearchQuery] = React.useState('');
  const [testModal, setTestModal] = React.useState<{
    server: McpServerConfig;
    tool: McpToolDef;
    argsText: string;
  } | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [testResult, setTestResult] = React.useState<{ key: string; ok: boolean; text: string } | null>(null);

  // Android 系统手势回退：优先关闭详情抽屉，其次从「我的连接」退回连接器市场，再交由外层回设置/聊天
  React.useEffect(() => {
    if (!selectedItem && pageMode !== 'mine' && !searchOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (selectedItem) {
        if (!sheetConnecting) setSelectedItem(null);
        return true;
      }
      if (pageMode === 'mine') {
        setPageMode('market');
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
  }, [selectedItem, sheetConnecting, pageMode, searchOpen]);

  // 独立固定浮层吸顶状态（避免 Android Fabric ScrollView stickyHeaderIndices 触摸错位与切话题掉吸顶）
  const marketScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const inlineTopicScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const pinnedTopicScrollRef = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const topicScrollXRef = React.useRef(0);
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
    if (pageMode !== 'market') {
      isStickyRef.current = false;
      setIsSticky(false);
      return;
    }
    const targetRef = isSticky ? pinnedTopicScrollRef : inlineTopicScrollRef;
    const x = topicScrollXRef.current;
    if (x > 0 && marketTab === 'registry') {
      requestAnimationFrame(() => {
        targetRef.current?.scrollTo({ x, animated: false });
      });
    }
  }, [isSticky, marketTab, pageMode]);

  const snapStickyOnTabSwitch = React.useCallback(() => {
    const targetY = computeTabSwitchTargetScrollY(
      isStickyRef.current,
      topGroupHRef.current,
      scrollYRef.current,
    );
    if (targetY !== null) {
      scrollYRef.current = targetY;
      marketScrollRef.current?.scrollTo({ y: targetY, animated: false });
    }
  }, []);

  const handleSelectMarketTab = React.useCallback(
    (next: MarketTab) => {
      hapticTap();
      setMarketTab(next);
      snapStickyOnTabSwitch();
    },
    [snapStickyOnTabSwitch],
  );

  const handleSelectRegistryTopic = React.useCallback(
    (topicId: string) => {
      hapticTap();
      if (query.trim()) setQuery('');
      setRegistryTopic(topicId);
      snapStickyOnTabSwitch();
    },
    [query, snapStickyOnTabSwitch],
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
      <View style={styles.tabRow}>
        {(
          [
            { id: 'curated', label: '推荐连接器' },
            { id: 'registry', label: 'MCP 市场' },
            { id: 'manual', label: '手动接入' },
          ] as const
        ).map((t) => {
          const active = marketTab === t.id;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => handleSelectMarketTab(t.id)}
              style={[styles.tabPill, active && styles.tabPillActive]}
            >
              <Text style={[styles.tabPillText, active && styles.tabPillTextActive]}>
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {marketTab === 'curated' ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.topicRow}
        >
          {['全部', '开发与文档', '办公协同', '知识管理', '智能生活'].map((cat) => {
            const active = curatedCategory === cat;
            return (
              <Pressable
                key={`cat-${cat}`}
                onPress={() => {
                  hapticTap();
                  setCuratedCategory(cat);
                }}
                style={[styles.topicPill, active && styles.topicPillActive]}
              >
                <Text style={[styles.topicText, active && styles.topicTextActive]}>{cat}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : marketTab === 'registry' ? (
        <ScrollView
          ref={pinned ? pinnedTopicScrollRef : inlineTopicScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={(e) => {
            topicScrollXRef.current = e.nativeEvent.contentOffset.x;
          }}
          contentContainerStyle={styles.topicRow}
        >
          {MCP_REGISTRY_TOPICS.map((topic) => {
            const active = !query.trim() && registryTopic === topic.id;
            return (
              <Pressable
                key={`topic-${topic.id || 'all'}`}
                onPress={() => handleSelectRegistryTopic(topic.id)}
                style={[styles.topicPill, active && styles.topicPillActive]}
              >
                <Text style={[styles.topicText, active && styles.topicTextActive]}>
                  {topic.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );

  React.useEffect(() => {
    void store.refreshMcpServers();
  }, []);

  const loadRegistry = React.useCallback(
    async (searchText: string, includeDesktop: boolean, cursor?: string, append = false) => {
      if (append) setRegistryLoadingMore(true);
      else setRegistryLoading(true);
      setRegistryError(null);
      try {
        const res = await fetchOfficialMcpRegistry({
          search: searchText.trim() || undefined,
          limit: 60,
          cursor,
          includeDesktopOnly: includeDesktop,
        });
        setRegistryNextCursor(res.nextCursor);
        setRegistryItems((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
        });
        setHiddenDesktopCount((prev) => (append ? prev + res.hiddenDesktopCount : res.hiddenDesktopCount));
        registryLoadedRef.current = true;
      } catch (err) {
        setRegistryError(err instanceof Error ? err.message : String(err));
      } finally {
        setRegistryLoading(false);
        setRegistryLoadingMore(false);
      }
    },
    [],
  );

  React.useEffect(() => {
    if (marketTab !== 'registry') return;
    const effectiveSearch = query.trim() || registryTopic;
    if (!registryLoadedRef.current && !effectiveSearch) {
      void loadRegistry('', showDesktopOnly, undefined, false);
      return;
    }
    const timer = setTimeout(() => {
      void loadRegistry(effectiveSearch, showDesktopOnly, undefined, false);
    }, 320);
    return () => clearTimeout(timer);
  }, [loadRegistry, marketTab, query, registryTopic, showDesktopOnly]);

  const budget = React.useMemo(
    () => computeMcpToolBudget(state.mcpServers, { smartRouter: true }),
    [state.mcpServers],
  );

  const isConnectorInstalled = React.useCallback(
    (item: McpMarketItem): McpServerConfig | undefined => {
      const targetUrl = validateMcpUrl(item.url)?.toLowerCase();
      return state.mcpServers.find(
        (s) =>
          (targetUrl && validateMcpUrl(s.url)?.toLowerCase() === targetUrl) ||
          s.name.trim().toLowerCase() === item.name.trim().toLowerCase(),
      );
    },
    [state.mcpServers],
  );

  const openConnectorSheet = (item: McpMarketItem): void => {
    hapticTap();
    const existing = isConnectorInstalled(item);
    setSelectedItem(item);
    setSheetUrl(existing?.url || item.url);
    setSheetToken('');
    setSheetTransport(existing?.transport || item.transport);
    setSheetSaveDisabled(budget.enabledServerCount >= MCP_MAX_ENABLED_SERVERS && !existing?.enabled);
    setSheetFeedback(null);
    setSheetManualTokenOpen(
      !(item.authMode === 'tencent-docs-poll' || isTencentDocsMcpUrl(item.url)),
    );
  };

  const handlePasteToField = async (setter: (val: string) => void): Promise<void> => {
    hapticTap();
    try {
      const clip = (await Clipboard.getString()).trim();
      if (!clip) {
        showToast('剪贴板为空，请先复制 Token 或 API Key', { tone: 'warn' });
        return;
      }
      setter(clip);
      showToast('已从剪贴板填入 Token', { tone: 'success' });
    } catch {
      showToast('读取剪贴板失败，请长按输入框手动粘贴', { tone: 'warn' });
    }
  };

  const handleSheetOAuth = async (preferTencentPoll: boolean): Promise<void> => {
    if (!selectedItem || sheetConnecting) return;
    const validUrl = validateMcpUrl(sheetUrl);
    if (!validUrl) {
      setSheetFeedback('请先填写有效的 http:// 或 https:// MCP 服务地址。');
      return;
    }
    const existing = isConnectorInstalled(selectedItem);
    setSheetConnecting(true);
    setSheetFeedback(
      preferTencentPoll
        ? '正在准备腾讯文档免复制自动同步会话…'
        : '正在自动探测标准 MCP OAuth 2.1 授权端点…',
    );
    try {
      const res = await store.startMcpOAuth({
        serverId: existing?.id,
        serverName: selectedItem.name,
        serverUrl: validUrl,
        transport: sheetTransport,
        enableOnSuccess: !sheetSaveDisabled,
        preferTencentPoll,
      });
      if (res.ok) {
        setSelectedItem(null);
      } else {
        setSheetManualTokenOpen(true);
        setSheetFeedback(res.error || '暂不支持一键 OAuth，请使用下方官方密钥页获取 Token 粘贴连接。');
      }
    } finally {
      setSheetConnecting(false);
    }
  };

  const handleServerQuickOAuth = async (server: McpServerConfig): Promise<void> => {
    hapticTap();
    const isTencent = isTencentDocsMcpUrl(server.url);
    setBusyId(server.id);
    showToast(
      isTencent
        ? `正在为「${server.name}」发起微信/浏览器快捷授权…`
        : `正在连接「${server.name}」授权入口…`,
      { tone: 'info', durationMs: 2200 },
    );
    try {
      const res = await store.startMcpOAuth({
        serverId: server.id,
        serverName: server.name,
        serverUrl: server.url,
        transport: server.transport,
        enableOnSuccess: true,
        preferTencentPoll: isTencent,
      });
      if (!res.ok) {
        showToast(res.error || '未能拉起快捷授权，请点「编辑/Token」手动粘贴密钥', {
          tone: 'warn',
          durationMs: 3600,
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSheetConnect = async (): Promise<void> => {
    if (!selectedItem || sheetConnecting) return;
    if (selectedItem.mobileCompat === 'desktop-only') {
      setSheetFeedback('该 MCP 仅支持电脑命令行（stdio）运行，手机端无法直连。');
      return;
    }
    const validUrl = validateMcpUrl(sheetUrl);
    if (!validUrl) {
      setSheetFeedback('请先填写有效的 http:// 或 https:// MCP 服务地址。');
      return;
    }
    const existing = isConnectorInstalled(selectedItem);
    const hasTokenNow = Boolean(sheetToken.trim() || existing?.hasToken);
    if (selectedItem.requiresAuth && !hasTokenNow) {
      if (selectedItem.authMode === 'tencent-docs-poll' || isTencentDocsMcpUrl(validUrl)) {
        await handleSheetOAuth(true);
        return;
      }
      setSheetManualTokenOpen(true);
      setSheetFeedback('该连接器需要填写 Token / API Key 才能完成握手连接，可先点上方「去官方密钥页」获取后粘贴。');
      return;
    }
    const id = existing?.id ?? `mcp_${Date.now().toString(36)}`;
    const nextEnabled = !sheetSaveDisabled;
    const server: McpServerConfig = {
      id,
      name: selectedItem.name,
      url: validUrl,
      transport: sheetTransport,
      enabled: nextEnabled,
      ...(existing?.headers ? { headers: existing.headers } : {}),
      ...(existing?.authScheme ? { authScheme: existing.authScheme } : {}),
      ...(sheetToken.trim()
        ? { token: sheetToken.trim(), hasToken: true }
        : existing?.hasToken
          ? { hasToken: true }
          : {}),
      ...(existing?.oauth ? { oauth: existing.oauth } : {}),
      tools: existing?.tools ?? [],
    };
    setSheetConnecting(true);
    setSheetFeedback('正在与远程 MCP 服务握手并发现可用工具…');
    try {
      await store.upsertMcpServer(server);
      const sync = await store.syncMcpServerTools(id);
      if (sync.ok) {
        hapticConfirm();
        setSelectedItem(null);
        showToast(
          nextEnabled
            ? `已连接「${selectedItem.name}」（${sync.count} 个工具），对话中可直接调用`
            : `已保存「${selectedItem.name}」（${sync.count} 个工具，当前暂未启用）`,
          { tone: 'success', durationMs: 3200 },
        );
      } else {
        // 仅腾讯文档已验证通道在未填 Token 时自动发起微信快捷授权；其他服务直接引导粘贴 Token
        if (!hasTokenNow && isTencentDocsMcpUrl(validUrl) && /\b(?:401|403)\b/.test(sync.error ?? '')) {
          setSheetFeedback('正在准备腾讯文档微信免复制授权…');
          const oauthRes = await store.startMcpOAuth({
            serverId: id,
            serverName: selectedItem.name,
            serverUrl: validUrl,
            transport: sheetTransport,
            enableOnSuccess: nextEnabled,
            preferTencentPoll: true,
          });
          if (oauthRes.ok) {
            setSelectedItem(null);
            return;
          }
          setSheetManualTokenOpen(true);
        } else if (!hasTokenNow && /\b(?:401|403)\b/.test(sync.error ?? '')) {
          setSheetManualTokenOpen(true);
        }
        // 预握手失败：自动置为停用以免拖慢后续对话
        await store.upsertMcpServer({
          ...server,
          enabled: false,
          lastStatus: 'error',
          lastError: sync.error ?? '握手失败',
          lastSyncedAt: Date.now(),
        });
        setSheetFeedback(
          `握手失败（已暂存配置并停用）：${sync.error ?? '未知错误'}。\n请填写有效的 Token / API Key，或检查端点地址与传输协议后重试。`,
        );
      }
    } finally {
      setSheetConnecting(false);
    }
  };

  const handleAiInstallFromItem = (item?: McpMarketItem): void => {
    hapticTap();
    setSelectedItem(null);
    const prompt = item
      ? `请帮我接入 MCP 连接器「${item.name}」${item.url ? `（端点：${item.url}，协议：${item.transport}）` : ''}。${item.requiresAuth ? '如果需要我提供 Token 或私有网关地址，请先告诉我获取方式并向我收集后再安装。' : '请直接调用 install_mcp_server 完成连接并验证可用工具。'}`
      : '请帮我从 MCP 市场找一个适合手机端使用的远程 MCP 连接器并安装配置好（先问我想接入什么能力，或者推荐 3 个免密即用的常用服务）。';
    void store.launchAiExtensionInstall(prompt);
  };

  const resetForm = (): void => {
    setEditingId(null);
    setName('');
    setUrl('');
    setTransport('streamable-http');
    setToken('');
    setAuthHeaderMode('bearer');
    setCustomHeaders([]);
  };

  const handleImportJsonConfig = async (): Promise<void> => {
    const parsed = parseMcpConfigJson(jsonImportText);
    if (parsed.error || parsed.entries.length === 0) {
      showToast(parsed.error ?? '未识别到有效的 MCP JSON 配置', { tone: 'warn', durationMs: 3600 });
      return;
    }
    if (parsed.entries.length === 1) {
      const entry = parsed.entries[0]!;
      setEditingId(null);
      setName(entry.name);
      setUrl(entry.url);
      setTransport(entry.transport);
      setToken(entry.token ?? '');
      const headerEntries = Object.entries(entry.headers ?? {});
      const apiKeyIdx = headerEntries.findIndex(([k]) => k.toLowerCase() === 'x-api-key');
      if (!entry.token && apiKeyIdx >= 0) {
        setAuthHeaderMode('x-api-key');
        setToken(headerEntries[apiKeyIdx]![1]);
        setCustomHeaders(
          headerEntries
            .filter((_, i) => i !== apiKeyIdx)
            .map(([k, v]) => ({ key: k, value: v })),
        );
      } else {
        setAuthHeaderMode(entry.authScheme === 'raw' ? 'raw' : 'bearer');
        setCustomHeaders(headerEntries.map(([k, v]) => ({ key: k, value: v })));
      }
      setJsonImportOpen(false);
      setJsonImportText('');
      hapticConfirm();
      showToast(`已解析「${entry.name}」并填入表单，点下方按钮即可握手连接`, { tone: 'success' });
      return;
    }

    setBusyId('json-batch-import');
    let okCount = 0;
    try {
      for (const entry of parsed.entries) {
        const id = `mcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
        await store.upsertMcpServer({
          id,
          name: entry.name,
          url: entry.url,
          transport: entry.transport,
          enabled: false,
          ...(entry.headers && Object.keys(entry.headers).length > 0 ? { headers: entry.headers } : {}),
          ...(entry.authScheme ? { authScheme: entry.authScheme } : {}),
          ...(entry.token ? { token: entry.token, hasToken: true } : {}),
          tools: [],
        });
        const sync = await store.syncMcpServerTools(id);
        if (sync.ok) okCount += 1;
      }
      setJsonImportOpen(false);
      setJsonImportText('');
      setPageMode('mine');
      hapticConfirm();
      showToast(
        `已批量导入 ${parsed.entries.length} 个 MCP（其中 ${okCount} 个握手成功）${parsed.skippedStdioCount > 0 ? `，已跳过 ${parsed.skippedStdioCount} 个电脑端 stdio 项` : ''}`,
        { tone: 'success', durationMs: 3600 },
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAndSync = async (): Promise<void> => {
    const cleanName = name.trim();
    const validUrl = validateMcpUrl(url);
    if (!cleanName) {
      showToast('请填写连接器名称', { tone: 'warn' });
      return;
    }
    if (!validUrl) {
      showToast('请输入有效的 http:// 或 https:// 地址', { tone: 'warn' });
      return;
    }
    const id = editingId ?? `mcp_${Date.now().toString(36)}`;
    const existing = state.mcpServers.find((s) => s.id === id);
    const trimmedToken = token.trim();
    const nextHeaders: Record<string, string> = {};
    for (const pair of customHeaders) {
      const k = pair.key.trim();
      const v = pair.value.trim();
      if (k && v) nextHeaders[k] = v;
    }
    if (authHeaderMode === 'x-api-key' && trimmedToken) {
      nextHeaders['x-api-key'] = trimmedToken;
    } else if (authHeaderMode === 'x-api-key' && !trimmedToken && existing?.headers?.['x-api-key']) {
      nextHeaders['x-api-key'] = existing.headers['x-api-key'];
    } else if (authHeaderMode !== 'x-api-key') {
      delete nextHeaders['x-api-key'];
    }
    const server: McpServerConfig = {
      id,
      name: cleanName,
      url: validUrl,
      transport,
      enabled: existing?.enabled ?? true,
      ...(Object.keys(nextHeaders).length > 0 ? { headers: nextHeaders } : {}),
      ...(authHeaderMode !== 'x-api-key' ? { authScheme: authHeaderMode } : {}),
      ...(authHeaderMode === 'x-api-key'
        ? { hasToken: Boolean(trimmedToken || nextHeaders['x-api-key']) }
        : trimmedToken
          ? { token: trimmedToken, hasToken: true }
          : existing?.hasToken
            ? { hasToken: true }
            : {}),
      ...(existing?.oauth ? { oauth: existing.oauth } : {}),
      ...(existing?.disabledTools?.length ? { disabledTools: existing.disabledTools } : {}),
      tools: existing?.tools ?? [],
    };
    setBusyId(id);
    showToast('正在连接远程 MCP Server 握手验证…', { tone: 'info', durationMs: 2200 });
    try {
      await store.upsertMcpServer(server);
      const sync = await store.syncMcpServerTools(id);
      if (sync.ok) {
        hapticConfirm();
        showToast(`已连接「${cleanName}」，成功挂载 ${sync.count} 个外部工具`, {
          tone: 'success',
          durationMs: 3200,
        });
        resetForm();
        setExpandedId(id);
        setPageMode('mine');
      } else {
        await store.upsertMcpServer({
          ...server,
          enabled: false,
          lastStatus: 'error',
          lastError: sync.error ?? '握手失败',
          lastSyncedAt: Date.now(),
        });
        showToast(`配置已保存（暂置停用），握手失败：${sync.error ?? '未知错误'}`, {
          tone: 'warn',
          durationMs: 4000,
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (server: McpServerConfig): Promise<void> => {
    setBusyId(server.id);
    showToast(`正在刷新「${server.name}」工具列表…`, { tone: 'info', durationMs: 2000 });
    try {
      const res = await store.syncMcpServerTools(server.id);
      showToast(
        res.ok
          ? `「${server.name}」已同步 ${res.count} 个工具`
          : `同步失败：${res.error ?? '未知错误'}`,
        { tone: res.ok ? 'success' : 'warn', durationMs: 3000 },
      );
    } finally {
      setBusyId(null);
    }
  };

  const buildDefaultToolArgsJson = (tool: McpToolDef): string => {
    const props = (tool.inputSchema as { properties?: Record<string, { type?: string; default?: unknown }> } | undefined)?.properties;
    if (!props || typeof props !== 'object') return '{}';
    const required = new Set(
      Array.isArray((tool.inputSchema as { required?: unknown } | undefined)?.required)
        ? ((tool.inputSchema as { required: string[] }).required)
        : [],
    );
    const sample: Record<string, unknown> = {};
    for (const [k, schema] of Object.entries(props)) {
      if (required.size > 0 && !required.has(k)) continue;
      if (schema?.default !== undefined) sample[k] = schema.default;
      else if (schema?.type === 'number' || schema?.type === 'integer') sample[k] = 0;
      else if (schema?.type === 'boolean') sample[k] = false;
      else if (schema?.type === 'array') sample[k] = [];
      else if (schema?.type === 'object') sample[k] = {};
      else sample[k] = '';
    }
    return JSON.stringify(sample, null, 2);
  };

  const openTestToolModal = (server: McpServerConfig, tool: McpToolDef): void => {
    hapticTap();
    setTestModal({ server, tool, argsText: buildDefaultToolArgsJson(tool) });
  };

  const handleTestTool = async (
    server: McpServerConfig,
    toolName: string,
    rawArgs: Record<string, unknown> = {},
  ): Promise<void> => {
    const key = `${server.id}:${toolName}`;
    setBusyId(key);
    setTestResult(null);
    try {
      const res = await store.testCallMcpTool(server.id, toolName, rawArgs);
      setTestResult({ key, ok: res.ok, text: res.text.slice(0, 900) });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteServer = async (server: McpServerConfig): Promise<void> => {
    const ok = await confirmAppDialog({
      title: `移除「${server.name}」？`,
      message: '将移除该连接器及其在本机安全区加密保存的授权令牌，不会影响远端账号数据。',
      confirmLabel: '确认移除',
      cancelLabel: '取消',
      destructive: true,
    });
    if (!ok) return;
    await store.removeMcpServer(server.id);
    showToast(`已移除连接器「${server.name}」`, { tone: 'info' });
  };

  const qLower = query.trim().toLowerCase();
  const filteredCurated = CURATED_MCP_CONNECTORS.filter((c) => {
    if (curatedCategory !== '全部' && c.category !== curatedCategory) return false;
    if (!qLower) return true;
    return `${c.name} ${c.description} ${c.category} ${c.url}`.toLowerCase().includes(qLower);
  });

  const renderConnectorCard = (item: McpMarketItem): React.ReactElement => {
    const installed = isConnectorInstalled(item);
    const tone = toneColors(item.badgeTone, palette);
    const compatLabel =
      item.mobileCompat === 'ready'
        ? '免密即用'
        : item.authMode === 'oauth' || item.authMode === 'tencent-docs-poll'
          ? '一键授权'
          : item.mobileCompat === 'needs-config'
            ? '需配 Token'
            : '仅电脑端';

    return (
      <Pressable
        key={item.id}
        accessibilityRole="button"
        accessibilityLabel={`查看连接器 ${item.name}`}
        onPress={() => openConnectorSheet(item)}
        style={({ pressed }) => [styles.connectorCard, pressed && { opacity: 0.78 }]}
      >
        <RemoteMcpAvatar uri={item.iconUrl} uris={item.iconUrls} bg={tone.bg} fg={tone.fg} />
        <View style={styles.connectorInfo}>
          <View style={styles.connectorTitleRow}>
            <Text style={styles.connectorName} numberOfLines={1}>
              {item.name}
            </Text>
            <View
              style={[
                styles.compatTag,
                item.mobileCompat === 'ready'
                  ? { backgroundColor: palette.okSoft }
                  : item.mobileCompat === 'desktop-only'
                    ? { backgroundColor: palette.warnSoft }
                    : { backgroundColor: palette.blueSoft },
              ]}
            >
              <Text
                style={[
                  styles.compatTagText,
                  item.mobileCompat === 'ready'
                    ? { color: palette.ok }
                    : item.mobileCompat === 'desktop-only'
                      ? { color: palette.warn }
                      : { color: palette.blue },
                ]}
              >
                {compatLabel}
              </Text>
            </View>
          </View>
          <Text style={styles.connectorDesc} numberOfLines={2}>
            {item.description}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={installed ? `管理 ${item.name}` : `添加 ${item.name}`}
          onPress={() => openConnectorSheet(item)}
          style={[
            styles.connectorPlusBtn,
            installed?.enabled && { backgroundColor: palette.okSoft, borderColor: palette.ok },
          ]}
        >
          <BrandIcon
            name={installed ? 'check' : 'plus'}
            size={16}
            color={installed?.enabled ? palette.ok : palette.text}
            strokeWidth={2.2}
          />
        </Pressable>
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton
          icon="back"
          label="返回"
          onPress={() => {
            if (pageMode === 'mine') {
              setPageMode('market');
              return;
            }
            onClose();
          }}
        />
        <Text style={styles.title}>{pageMode === 'mine' ? '我的连接' : '连接器'}</Text>
        <IconButton
          icon="search"
          label="搜索连接器"
          onPress={() => {
            hapticTap();
            setSearchOpen((v) => !v);
            if (pageMode === 'mine') setPageMode('market');
          }}
        />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScreenStack screenKey={pageMode} depth={pageMode === 'mine' ? 1 : 0}>
        {pageMode === 'market' ? (
          <View
            style={styles.marketStage}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              if (h > 0 && Math.abs(h - viewportH) > 1) setViewportH(h);
            }}
          >
            <ScrollView
              ref={marketScrollRef}
              contentContainerStyle={styles.scrollMarket}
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
              {/* Child 0: 顶部区（常驻搜索栏、预算预警、我的连接、AI 接入横幅） */}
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
              {marketTab !== 'manual' ? (
                <View style={styles.searchBar}>
                  <BrandIcon name="search" size={16} color={palette.textFaint} />
                  <TextInput
                    style={styles.searchInput}
                    value={query}
                    onChangeText={setQuery}
                    placeholder={
                      marketTab === 'registry'
                        ? '搜索官方 MCP 市场（支持中英文，如 文档 / 数据库 / github）…'
                        : '搜索推荐连接器…'
                    }
                    placeholderTextColor={palette.textFaint}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoFocus={searchOpen}
                  />
                  {query ? (
                    <Pressable onPress={() => setQuery('')}>
                      <BrandIcon name="close" size={15} color={palette.textFaint} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {budget.hint ? (
                <View style={styles.noticeBox}>
                  <Text style={styles.noticeText}>{budget.hint}</Text>
                </View>
              ) : null}

              {/* 顶部「我的连接」入口卡（对标 WorkBuddy 管理技能页顶部） */}
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  hapticTap();
                  setPageMode('mine');
                }}
                style={({ pressed }) => [styles.mineEntryCard, pressed && { opacity: 0.78 }]}
              >
                <View style={styles.mineEntryIcon}>
                  <BrandIcon name="layers" size={18} color={palette.blue} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={styles.mineEntryTitle}>我的连接 ({state.mcpServers.length})</Text>
                  <Text style={styles.mineEntrySub} numberOfLines={1}>
                    {budget.enabledServerCount > 0
                      ? `已启用 ${budget.enabledServerCount} / ${budget.maxEnabledServers} 个 · 覆盖 ${budget.totalTools} 个工具${budget.smartRouterActive ? '（智能按需检索）' : ''}`
                      : '查看已接入服务、按需开关与单工具试跑'}
                  </Text>
                </View>
                <Text style={styles.chevronText}>›</Text>
              </Pressable>

              {/* AI 一句话安装横幅 */}
              <Pressable
                accessibilityRole="button"
                onPress={() => handleAiInstallFromItem()}
                style={({ pressed }) => [styles.aiBanner, pressed && { opacity: 0.8 }]}
              >
                <BrandIcon name="sparkles" size={16} color={palette.blue} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.aiBannerTitle}>让 AI 帮我找并接入 MCP</Text>
                  <Text style={styles.aiBannerSub} numberOfLines={1}>
                    也可以直接在聊天框说「帮我接入 xxx MCP」，AI 自动检索并弹审批卡确认
                  </Text>
                </View>
                <Text style={[styles.chevronText, { color: palette.blue }]}>›</Text>
              </Pressable>
            </View>

            {/* Child 1: 流内 Tab 占位（未吸顶时正常交互；吸顶时交由独立浮层接管，零触摸错位） */}
            {renderStickyTabsBar(false)}

            {/* Child 2: 列表与手动接入主体区（带 minHeight 锁定 + 统一 Tab 切页过渡） */}
            <AnimatedTabContent tabKey={marketTab} style={[styles.listSection, { minHeight: listMinHeight }]}>

              {marketTab === 'curated' ? (
                <View style={styles.listWrap}>
                  <View style={styles.sourceBar}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.sourceTitle} numberOfLines={1}>
                        引用源：各服务官方公开远程 MCP 端点（精选 {CURATED_MCP_CONNECTORS.length} 项）
                      </Text>
                      <Text style={styles.sourceSub} numberOfLines={1}>
                        想要更多服务？切换到「MCP 市场」可分页浏览官方全库
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => {
                        hapticTap();
                        setMarketTab('registry');
                      }}
                      style={styles.sourceLinkBtn}
                    >
                      <Text style={styles.sourceLinkText}>逛全库 ›</Text>
                    </Pressable>
                  </View>
                  {filteredCurated.length === 0 ? (
                    <Text style={styles.emptyText}>
                      推荐列表里没找到「{query}」，可以切到「MCP 市场」在线搜索，或让 AI 帮你查找接入。
                    </Text>
                  ) : (
                    filteredCurated.map(renderConnectorCard)
                  )}
                </View>
              ) : marketTab === 'registry' ? (
                <View style={styles.listWrap}>
                  {/* 官方引用源声明栏 */}
                  <View style={styles.sourceBar}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.sourceTitle} numberOfLines={1}>
                        引用源：MCP 官方开放注册中心
                      </Text>
                      <Text style={styles.sourceSub} numberOfLines={1}>
                        registry.modelcontextprotocol.io · 默认仅显示手机可用远程服务
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="link"
                      onPress={() => {
                        hapticTap();
                        store.openInAppBrowser(OFFICIAL_MCP_REGISTRY_SITE_URL);
                      }}
                      style={styles.sourceLinkBtn}
                    >
                      <Text style={styles.sourceLinkText}>访问官网</Text>
                    </Pressable>
                  </View>

                  <View style={styles.registryMetaRow}>
                    <Text style={styles.registryMetaText}>
                      已加载 {registryItems.length} 个远程连接器
                      {registryNextCursor ? ' · 下滑可加载更多' : ''}
                    </Text>
                    {hiddenDesktopCount > 0 || showDesktopOnly ? (
                      <Pressable
                        onPress={() => {
                          hapticTap();
                          setShowDesktopOnly((v) => !v);
                        }}
                      >
                        <Text style={styles.registryFilterLink}>
                          {showDesktopOnly
                            ? '隐藏仅电脑端'
                            : `显示已过滤的 ${hiddenDesktopCount} 项`}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {registryLoading ? (
                    <View style={styles.loadingWrap}>
                      <ActivityIndicator color={palette.blue} />
                      <Text style={styles.loadingText}>正在从官方 MCP Registry 加载…</Text>
                    </View>
                  ) : registryError ? (
                    <View style={styles.card}>
                      <Text style={styles.cardTitle}>官方市场暂时不可达</Text>
                      <Text style={styles.hint}>{registryError}</Text>
                      <View style={styles.actionRow}>
                        <Btn
                          label="重试"
                          kind="ghost"
                          onPress={() =>
                            void loadRegistry(query.trim() || registryTopic, showDesktopOnly, undefined, false)
                          }
                        />
                        <Btn
                          label="让 AI 联网查找安装"
                          kind="primary"
                          onPress={() => handleAiInstallFromItem()}
                        />
                      </View>
                    </View>
                  ) : registryItems.length === 0 ? (
                    <Text style={styles.emptyText}>
                      没有匹配到手机可直接连接的远程 MCP 服务，建议换英文关键词搜索或切到「手动接入」。
                    </Text>
                  ) : (
                    <>
                      {registryItems.map(renderConnectorCard)}
                      {registryNextCursor ? (
                        <Pressable
                          accessibilityRole="button"
                          disabled={registryLoadingMore}
                          onPress={() =>
                            void loadRegistry(
                              query.trim() || registryTopic,
                              showDesktopOnly,
                              registryNextCursor,
                              true,
                            )
                          }
                          style={({ pressed }) => [styles.loadMoreBtn, pressed && { opacity: 0.72 }]}
                        >
                          {registryLoadingMore ? (
                            <ActivityIndicator size="small" color={palette.blue} />
                          ) : null}
                          <Text style={styles.loadMoreText}>
                            {registryLoadingMore ? '正在加载更多连接器…' : '加载更多官方 MCP 服务'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </>
                  )}
                </View>
              ) : (
                <View style={styles.card}>
                  <View style={styles.rowTop}>
                    <Text style={styles.cardTitle}>{editingId ? '编辑连接器' : '手动添加 MCP 服务'}</Text>
                    <View style={styles.inlineRow}>
                      {!editingId ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            hapticTap();
                            setJsonImportOpen((v) => !v);
                          }}
                          style={styles.authGuidePill}
                        >
                          <Text style={styles.authGuideText}>
                            {jsonImportOpen ? '收起 JSON 导入' : '粘贴 JSON 导入'}
                          </Text>
                        </Pressable>
                      ) : null}
                      {editingId ? (
                        <Pressable onPress={resetForm}>
                          <Text style={styles.clearLink}>取消编辑</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                  <SmoothCollapse open={jsonImportOpen && !editingId} defaultMaxHeight={260}>
                    <View style={styles.jsonImportBox}>
                      <Text style={styles.hint}>
                        兼容 Claude Desktop / Cursor / Cherry Studio 的 mcpServers JSON 配置，粘贴后自动识别地址、鉴权与请求头：
                      </Text>
                      <TextInput
                        style={[styles.input, styles.jsonImportInput]}
                        value={jsonImportText}
                        onChangeText={setJsonImportText}
                        placeholder={'{\n  "mcpServers": {\n    "notion": { "url": "https://mcp.notion.com/mcp" }\n  }\n}'}
                        placeholderTextColor={palette.textFaint}
                        multiline
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      <View style={styles.inlineRow}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void handlePasteToField(setJsonImportText)}
                          style={styles.pasteBtn}
                        >
                          <Text style={styles.pasteBtnText}>从剪贴板粘贴</Text>
                        </Pressable>
                        <View style={{ flex: 1 }}>
                          <Btn
                            label={busyId === 'json-batch-import' ? '正在解析导入…' : '解析并导入'}
                            kind="primary"
                            disabled={Boolean(busyId) || !jsonImportText.trim()}
                            onPress={() => void handleImportJsonConfig()}
                          />
                        </View>
                      </View>
                    </View>
                  </SmoothCollapse>
                  <Text style={styles.hint}>
                    支持任意 Streamable HTTP 或 SSE 远程 MCP 服务。保存时会自动握手校验，不通则暂置停用以免影响对话。
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={name}
                    onChangeText={setName}
                    placeholder="连接器名称，例如：公司内部知识库 / 飞书"
                    placeholderTextColor={palette.textFaint}
                  />
                  <TextInput
                    style={styles.input}
                    value={url}
                    onChangeText={setUrl}
                    placeholder="MCP URL，例如：https://mcp.example.com/mcp"
                    placeholderTextColor={palette.textFaint}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <View style={styles.rowTop}>
                    <Text style={styles.label}>传输协议</Text>
                    <View style={styles.inlineRow}>
                      {(['streamable-http', 'sse'] as const).map((tr) => (
                        <Pressable
                          key={tr}
                          accessibilityRole="button"
                          onPress={() => setTransport(tr)}
                          style={[
                            styles.modeChip,
                            transport === tr && {
                              backgroundColor: palette.blueSoft,
                              borderColor: palette.blue,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.modeChipText,
                              transport === tr && { color: palette.blue },
                            ]}
                          >
                            {tr === 'streamable-http' ? 'Streamable HTTP' : 'SSE'}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                  <View style={styles.rowTop}>
                    <Text style={styles.label}>鉴权方式</Text>
                    <View style={styles.inlineRow}>
                      {(
                        [
                          { id: 'bearer', label: 'Bearer' },
                          { id: 'raw', label: '裸 Token' },
                          { id: 'x-api-key', label: 'x-api-key' },
                        ] as const
                      ).map((m) => (
                        <Pressable
                          key={m.id}
                          accessibilityRole="button"
                          onPress={() => setAuthHeaderMode(m.id)}
                          style={[
                            styles.modeChip,
                            authHeaderMode === m.id && {
                              backgroundColor: palette.blueSoft,
                              borderColor: palette.blue,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.modeChipText,
                              authHeaderMode === m.id && { color: palette.blue },
                            ]}
                          >
                            {m.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                  {(() => {
                    const guide = findMcpAuthGuideByUrl(url);
                    const validManualUrl = validateMcpUrl(url);
                    return (
                      <View style={styles.rowTop}>
                        <Text style={styles.label}>鉴权令牌（Token / API Key）</Text>
                        <View style={styles.inlineRow}>
                          {validManualUrl ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => {
                                hapticTap();
                                void store
                                  .startMcpOAuth({
                                    serverId: editingId ?? undefined,
                                    serverName:
                                      name.trim() ||
                                      (isTencentDocsMcpUrl(validManualUrl) ? '腾讯文档' : 'MCP 服务'),
                                    serverUrl: validManualUrl,
                                    transport,
                                    enableOnSuccess: true,
                                    preferTencentPoll: isTencentDocsMcpUrl(validManualUrl),
                                  })
                                  .then((res) => {
                                    if (!res.ok && res.error) {
                                      showToast(res.error, { tone: 'warn', durationMs: 3600 });
                                    }
                                  });
                              }}
                              style={styles.authGuidePill}
                            >
                              <Text style={styles.authGuideText}>
                                {isTencentDocsMcpUrl(validManualUrl) ? '微信快捷授权' : 'OAuth 一键授权'}
                              </Text>
                            </Pressable>
                          ) : null}
                          {guide ? (
                            <Pressable
                              accessibilityRole="link"
                              onPress={() => {
                                hapticTap();
                                store.openInAppBrowser(guide.tokenUrl);
                              }}
                              style={styles.authGuidePill}
                            >
                              <Text style={styles.authGuideText}>获取密钥 ›</Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })()}
                  <View style={styles.tokenInputRow}>
                    <TextInput
                      style={[styles.input, { flex: 1 }]}
                      value={token}
                      onChangeText={setToken}
                      placeholder={
                        editingId
                          ? '留空则保留已加密保存的旧 Token'
                          : 'Token / API Key（可选，加密存入手机安全区）'
                      }
                      placeholderTextColor={palette.textFaint}
                      autoCapitalize="none"
                      autoCorrect={false}
                      secureTextEntry
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handlePasteToField(setToken)}
                      style={styles.pasteBtn}
                    >
                      <Text style={styles.pasteBtnText}>粘贴</Text>
                    </Pressable>
                  </View>

                  {/* 自定义附加 HTTP 请求头（支持 Notion-Version / X-Workspace-Id 等） */}
                  <View style={styles.rowTop}>
                    <Text style={styles.label}>附加请求头（可选）</Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        hapticTap();
                        setCustomHeaders((prev) => [...prev, { key: '', value: '' }]);
                      }}
                      style={styles.authGuidePill}
                    >
                      <Text style={styles.authGuideText}>+ 添加 Header</Text>
                    </Pressable>
                  </View>
                  {customHeaders.map((pair, idx) => (
                    <View key={`hdr-${idx}`} style={styles.headerEditRow}>
                      <TextInput
                        style={[styles.input, { flex: 1 }]}
                        value={pair.key}
                        onChangeText={(v) =>
                          setCustomHeaders((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, key: v } : item)),
                          )
                        }
                        placeholder="Header 名"
                        placeholderTextColor={palette.textFaint}
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      <TextInput
                        style={[styles.input, { flex: 1.3 }]}
                        value={pair.value}
                        onChangeText={(v) =>
                          setCustomHeaders((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, value: v } : item)),
                          )
                        }
                        placeholder="Header 值"
                        placeholderTextColor={palette.textFaint}
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setCustomHeaders((prev) => prev.filter((_, i) => i !== idx))
                        }
                        style={styles.headerDelBtn}
                      >
                        <BrandIcon name="close" size={14} color={palette.textFaint} />
                      </Pressable>
                    </View>
                  ))}

                  <Btn
                    label={busyId ? '正在握手连接…' : editingId ? '保存并重新同步工具' : '连接并同步工具'}
                    kind="primary"
                    disabled={Boolean(busyId)}
                    onPress={() => void handleSaveAndSync()}
                  />
                </View>
              )}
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
            {budget.hint ? (
              <View style={styles.noticeBox}>
                <Text style={styles.noticeText}>{budget.hint}</Text>
              </View>
            ) : null}
            <View style={styles.card}>
              <View style={styles.rowTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>已配置的连接器</Text>
                  <Text style={styles.cardSub}>
                    已启用 {budget.enabledServerCount} / {budget.maxEnabledServers} 个连接器 · 覆盖{' '}
                    {budget.totalTools} 个工具
                    {budget.smartRouterActive ? '（智能按需直调，零截断）' : ''}
                  </Text>
                </View>
                <Pill>
                  <Text style={styles.pillText}>
                    {budget.enabledServerCount}/{budget.maxEnabledServers} 开启
                  </Text>
                </Pill>
              </View>
              <View style={styles.usageGuideBox}>
                <Text style={styles.usageGuideTitle}>怎么使用连接器？</Text>
                <Text style={styles.usageGuideLine}>
                  1. 保持「已启用」后，在快速模式直接聊需求即可自动调用（无需点名，如“帮我新建一份周报在线文档”）。
                </Text>
                <Text style={styles.usageGuideLine}>
                  2. 只读查询会自动执行，新建 / 修改 / 删除等写操作会先弹审批卡由你确认。
                </Text>
                <Text style={styles.usageGuideLine}>
                  3. 可安装任意多个连接器，同时最多开启 {budget.maxEnabledServers} 个（建议日常保留 2–3 个常用）；固定流程也可在「管理技能」里绑定。
                </Text>
              </View>

              {state.mcpServers.length === 0 ? (
                <View style={{ gap: 10, paddingTop: 4 }}>
                  <Text style={styles.hint}>还没有接入任何外部连接器；返回市场挑选一个免密服务试试吧。</Text>
                  <Btn
                    label="去逛连接器市场"
                    kind="primary"
                    onPress={() => setPageMode('market')}
                  />
                </View>
              ) : (
                state.mcpServers.map((server) => {
                  const expanded = expandedId === server.id;
                  const statusColor =
                    server.lastStatus === 'ok'
                      ? palette.ok
                      : server.lastStatus === 'error'
                        ? palette.danger
                        : palette.textFaint;
                  return (
                    <View key={server.id} style={styles.serverItem}>
                      <View style={styles.rowTop}>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={styles.serverName}>{server.name}</Text>
                          <Text style={styles.serverUrl} numberOfLines={1}>
                            {server.url}
                          </Text>
                          <Text style={[styles.serverMeta, { color: statusColor }]}>
                            {server.transport === 'sse' ? 'SSE' : 'HTTP'} · {server.tools.length} 个工具
                            {server.oauth ? ' · OAuth 已授权' : server.hasToken ? ' · 已配 Token' : ''}
                            {server.lastError ? ` · ${server.lastError.slice(0, 60)}` : ''}
                          </Text>
                        </View>
                        <Pressable
                          accessibilityRole="switch"
                          accessibilityState={{ checked: server.enabled }}
                          onPress={() => {
                            hapticTap();
                            void store.toggleMcpServer(server.id, !server.enabled);
                          }}
                          style={[
                            styles.modeChip,
                            server.enabled && {
                              backgroundColor: palette.blueSoft,
                              borderColor: palette.blue,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.modeChipText,
                              server.enabled && { color: palette.blue },
                            ]}
                          >
                            {server.enabled ? '已启用' : '已停用'}
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.actionRow}>
                        <Pressable
                          accessibilityRole="button"
                          disabled={Boolean(busyId)}
                          onPress={() => void handleSync(server)}
                          style={styles.actionBtn}
                        >
                          <Text style={styles.actionBtnText}>
                            {busyId === server.id ? '同步中…' : '同步工具'}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setExpandedId(expanded ? null : server.id)}
                          style={styles.actionBtn}
                        >
                          <Text style={styles.actionBtnText}>
                            {expanded ? '收起工具' : `工具 (${server.tools.length})`}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            setEditingId(server.id);
                            setName(server.name);
                            setUrl(server.url);
                            setTransport(server.transport);
                            setToken('');
                            setAuthHeaderMode(
                              server.headers?.['x-api-key']
                                ? 'x-api-key'
                                : server.authScheme === 'raw'
                                  ? 'raw'
                                  : 'bearer',
                            );
                            setCustomHeaders(
                              Object.entries(server.headers ?? {})
                                .filter(([k]) => k.toLowerCase() !== 'x-api-key')
                                .map(([key, value]) => ({ key, value })),
                            );
                            setPageMode('market');
                            setMarketTab('manual');
                          }}
                          style={styles.actionBtn}
                        >
                          <Text style={styles.actionBtnText}>编辑/Token</Text>
                        </Pressable>
                        {isTencentDocsMcpUrl(server.url) &&
                        (!server.hasToken || server.lastStatus === 'error' || server.oauth) ? (
                          <Pressable
                            accessibilityRole="button"
                            disabled={Boolean(busyId)}
                            onPress={() => void handleServerQuickOAuth(server)}
                            style={[
                              styles.actionBtn,
                              { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                            ]}
                          >
                            <Text style={[styles.actionBtnText, { color: palette.blue }]}>
                              微信快捷授权
                            </Text>
                          </Pressable>
                        ) : null}
                        {(() => {
                          const guide = findMcpAuthGuideByUrl(server.url);
                          if (!guide || isTencentDocsMcpUrl(server.url)) return null;
                          return (
                            <Pressable
                              accessibilityRole="link"
                              onPress={() => {
                                hapticTap();
                                store.openInAppBrowser(guide.tokenUrl);
                              }}
                              style={styles.actionBtn}
                            >
                              <Text style={[styles.actionBtnText, { color: palette.blue }]}>
                                获取密钥
                              </Text>
                            </Pressable>
                          );
                        })()}
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void handleConfirmDeleteServer(server)}
                          style={styles.actionBtn}
                        >
                          <Text style={[styles.actionBtnText, { color: palette.danger }]}>删除</Text>
                        </Pressable>
                      </View>

                      <SmoothCollapse open={expanded} defaultMaxHeight={520}>
                        <View style={styles.toolsWrap}>
                          {server.tools.length > 10 ? (
                            <View style={styles.toolFilterBar}>
                              <BrandIcon name="search" size={13} color={palette.textFaint} />
                              <TextInput
                                style={styles.toolFilterInput}
                                value={toolSearchQuery}
                                onChangeText={setToolSearchQuery}
                                placeholder={`在 ${server.tools.length} 个工具中筛选…`}
                                placeholderTextColor={palette.textFaint}
                                autoCapitalize="none"
                                autoCorrect={false}
                              />
                              {toolSearchQuery ? (
                                <Pressable onPress={() => setToolSearchQuery('')}>
                                  <BrandIcon name="close" size={13} color={palette.textFaint} />
                                </Pressable>
                              ) : null}
                            </View>
                          ) : null}
                          {server.tools.length === 0 ? (
                            <Text style={styles.hint}>暂无缓存工具；请先点击「同步工具」。</Text>
                          ) : (
                            server.tools
                              .filter((tool) => {
                                const q = toolSearchQuery.trim().toLowerCase();
                                if (!q) return true;
                                return `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(q);
                              })
                              .map((tool) => {
                                const key = `${server.id}:${tool.name}`;
                                const readOnly = isReadOnlyMcpTool(tool);
                                const testing = busyId === key;
                                const isDisabled = Boolean(server.disabledTools?.includes(tool.name));
                                return (
                                  <View
                                    key={tool.name}
                                    style={[styles.toolRow, isDisabled && { opacity: 0.48 }]}
                                  >
                                    <View style={{ flex: 1, gap: 2 }}>
                                      <View style={styles.inlineRow}>
                                        <Text style={styles.toolName}>{tool.name}</Text>
                                        <Text style={styles.toolBadge}>
                                          {readOnly ? '只读' : '需审批'}
                                        </Text>
                                      </View>
                                      {tool.description ? (
                                        <Text style={styles.toolDesc} numberOfLines={2}>
                                          {tool.description}
                                        </Text>
                                      ) : null}
                                    </View>
                                    <Pressable
                                      accessibilityRole="switch"
                                      accessibilityState={{ checked: !isDisabled }}
                                      onPress={() => {
                                        hapticTap();
                                        void store.toggleMcpToolDisabled(server.id, tool.name);
                                      }}
                                      style={[
                                        styles.toolTogglePill,
                                        !isDisabled && {
                                          backgroundColor: palette.blueSoft,
                                          borderColor: palette.blue,
                                        },
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.toolToggleText,
                                          !isDisabled && { color: palette.blue },
                                        ]}
                                      >
                                        {isDisabled ? '停用' : '启用'}
                                      </Text>
                                    </Pressable>
                                    <Pressable
                                      accessibilityRole="button"
                                      disabled={Boolean(busyId) || isDisabled}
                                      onPress={() => openTestToolModal(server, tool)}
                                      style={styles.testBtn}
                                    >
                                      <Text style={styles.testBtnText}>
                                        {testing ? '调用中…' : '试跑'}
                                      </Text>
                                    </Pressable>
                                  </View>
                                );
                              })
                          )}
                          {testResult && testResult.key.startsWith(`${server.id}:`) ? (
                            <View style={styles.testBox}>
                              <Text
                                style={[
                                  styles.testTitle,
                                  { color: testResult.ok ? palette.ok : palette.danger },
                                ]}
                              >
                                {testResult.ok ? '试跑返回：' : '试跑出错：'}
                              </Text>
                              <Text style={styles.testText} selectable>
                                {testResult.text}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </SmoothCollapse>
                    </View>
                  );
                })
              )}
            </View>
          </ScrollView>
        )}
        </ScreenStack>
      </SmoothKeyboardAvoid>

      {/* WorkBuddy 风格连接器详情与授权确认抽屉 */}
      <BottomSheet
        visible={Boolean(selectedItem)}
        onClose={() => {
          if (!sheetConnecting) setSelectedItem(null);
        }}
      >
        {selectedItem ? (() => {
          const installedConnector = isConnectorInstalled(selectedItem);
          const hasConfigEdit =
            Boolean(sheetToken.trim()) ||
            (Boolean(installedConnector) && sheetUrl.trim() !== installedConnector?.url);
          return (
          <ScrollView
            style={styles.sheetScroll}
            contentContainerStyle={styles.sheetBody}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.sheetHeader}>
              <RemoteMcpAvatar
                uri={selectedItem.iconUrl}
                uris={selectedItem.iconUrls}
                bg={toneColors(selectedItem.badgeTone, palette).bg}
                fg={toneColors(selectedItem.badgeTone, palette).fg}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={styles.connectorTitleRow}>
                  <Text style={styles.sheetTitle} numberOfLines={1}>
                    {selectedItem.name}
                  </Text>
                  {installedConnector ? (
                    <View
                      style={[
                        styles.compatTag,
                        installedConnector.enabled
                          ? { backgroundColor: palette.okSoft }
                          : { backgroundColor: palette.glassStrong },
                      ]}
                    >
                      <Text
                        style={[
                          styles.compatTagText,
                          installedConnector.enabled
                            ? { color: palette.ok }
                            : { color: palette.textFaint },
                        ]}
                      >
                        {installedConnector.enabled ? '已连接' : '已停用'}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.sheetSub}>
                  {selectedItem.sourceLabel || selectedItem.category}
                  {selectedItem.version ? ` · v${selectedItem.version}` : ''} ·{' '}
                  {selectedItem.mobileCompat === 'ready'
                    ? '手机免密即用'
                    : selectedItem.mobileCompat === 'needs-config'
                      ? '需配置端点或 Token'
                      : '仅电脑端命令行'}
                </Text>
              </View>
              <Pressable
                onPress={() => !sheetConnecting && setSelectedItem(null)}
                hitSlop={8}
                style={styles.sheetCloseBtn}
              >
                <BrandIcon name="close" size={16} color={palette.textDim} />
              </Pressable>
            </View>

            <Text style={styles.sheetDesc}>{selectedItem.description}</Text>

            {selectedItem.sourceUrl || selectedItem.websiteUrl || selectedItem.repositoryUrl ? (
              <View style={styles.sourceLinksRow}>
                {selectedItem.websiteUrl || selectedItem.sourceUrl ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      hapticTap();
                      const targetUrl = (selectedItem.websiteUrl || selectedItem.sourceUrl)!;
                      setSelectedItem(null);
                      store.openInAppBrowser(targetUrl);
                    }}
                    style={styles.sourceLinkBtn}
                  >
                    <Text style={styles.sourceLinkText}>应用内查看官网</Text>
                  </Pressable>
                ) : null}
                {selectedItem.repositoryUrl ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      hapticTap();
                      const targetUrl = selectedItem.repositoryUrl!;
                      setSelectedItem(null);
                      store.openInAppBrowser(targetUrl);
                    }}
                    style={styles.sourceLinkBtn}
                  >
                    <Text style={styles.sourceLinkText}>应用内看源码</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <View style={styles.consentBox}>
              <Text style={styles.consentTitle}>连接权限与安全说明</Text>
              <Text style={styles.consentText}>{selectedItem.permissionNote}</Text>
              {selectedItem.url ? (
                <Text style={styles.consentUrl} numberOfLines={2}>
                  端点：{selectedItem.url}（{selectedItem.transport === 'sse' ? 'SSE' : 'Streamable HTTP'}）
                </Text>
              ) : null}
            </View>

            {(() => {
              const isTencentSheet =
                selectedItem.authMode === 'tencent-docs-poll' || isTencentDocsMcpUrl(sheetUrl);
              const supportsOAuth =
                isTencentSheet || selectedItem.authMode === 'oauth';
              const needsEndpointInput =
                selectedItem.mobileCompat !== 'desktop-only' &&
                (selectedItem.mobileCompat === 'needs-config' || !selectedItem.url);
              const authUrl =
                selectedItem.tokenUrl ||
                findMcpAuthGuideByUrl(sheetUrl)?.tokenUrl ||
                selectedItem.websiteUrl;

              return (
                <>
                  {needsEndpointInput ? (
                    <View style={{ gap: 8 }}>
                      {supportsOAuth ? (
                        <View style={styles.oauthCard}>
                          <Text style={styles.oauthCardTitle}>
                            {isTencentSheet
                              ? '推荐：微信 / 浏览器快捷授权（切回自动连接）'
                              : '推荐：一键 OAuth 2.1 授权登录（免复制 Token）'}
                          </Text>
                          <Text style={styles.oauthCardDesc}>
                            {isTencentSheet
                              ? '点击跳转微信或浏览器完成腾讯文档官方授权后直接切回本 App，自动拉取 Token 并同步全部工具，免手动复制。'
                              : `点击拉起「${selectedItem.name}」官方 OAuth 2.1 授权页，授权完成后自动加密保存并同步全部工具。`}
                          </Text>
                          <Btn
                            label={
                              sheetConnecting
                                ? '正在准备授权…'
                                : isTencentSheet
                                  ? '去微信 / 浏览器授权（切回自动连接）'
                                  : `使用 ${selectedItem.name} 账号一键授权`
                            }
                            kind="primary"
                            disabled={sheetConnecting}
                            onPress={() => void handleSheetOAuth(isTencentSheet)}
                          />
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              hapticTap();
                              setSheetManualTokenOpen((v) => !v);
                            }}
                            style={styles.manualToggleBtn}
                          >
                            <Text style={styles.manualToggleText}>
                              {sheetManualTokenOpen ? '收起手动填写 Token / 端点 ▲' : '已有 Token？改用手动粘贴 ▼'}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}

                      <SmoothCollapse open={!supportsOAuth || sheetManualTokenOpen} defaultMaxHeight={240}>
                        <View style={{ gap: 8 }}>
                          <View style={styles.rowTop}>
                            <Text style={styles.label}>服务地址与手动鉴权</Text>
                            {authUrl ? (
                              <Pressable
                                accessibilityRole="link"
                                onPress={() => {
                                  hapticTap();
                                  setSelectedItem(null);
                                  store.openInAppBrowser(authUrl);
                                }}
                                style={styles.authGuidePill}
                              >
                                <Text style={styles.authGuideText}>去官方密钥页 ›</Text>
                              </Pressable>
                            ) : null}
                          </View>
                          <TextInput
                            style={styles.input}
                            value={sheetUrl}
                            onChangeText={setSheetUrl}
                            placeholder="https://your-mcp-server.example.com/mcp"
                            placeholderTextColor={palette.textFaint}
                            autoCapitalize="none"
                            autoCorrect={false}
                          />
                          <View style={styles.tokenInputRow}>
                            <TextInput
                              style={[styles.input, { flex: 1 }]}
                              value={sheetToken}
                              onChangeText={setSheetToken}
                              placeholder={selectedItem.tokenHint || 'Bearer Token / API Key（可选，加密存储）'}
                              placeholderTextColor={palette.textFaint}
                              autoCapitalize="none"
                              autoCorrect={false}
                              secureTextEntry
                            />
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => void handlePasteToField(setSheetToken)}
                              style={styles.pasteBtn}
                            >
                              <Text style={styles.pasteBtnText}>粘贴</Text>
                            </Pressable>
                          </View>
                        </View>
                      </SmoothCollapse>
                    </View>
                  ) : null}
                </>
              );
            })()}

            {selectedItem.mobileCompat !== 'desktop-only' &&
            budget.enabledServerCount >= MCP_MAX_ENABLED_SERVERS ? (
              <Pressable
                onPress={() => setSheetSaveDisabled((v) => !v)}
                style={styles.saveDisabledRow}
              >
                <BrandIcon
                  name={sheetSaveDisabled ? 'check' : 'plus'}
                  size={14}
                  color={sheetSaveDisabled ? palette.blue : palette.textFaint}
                />
                <Text style={styles.saveDisabledText}>
                  当前已开启 {budget.enabledServerCount} / {MCP_MAX_ENABLED_SERVERS} 个连接器，仅保存配置暂不启用
                </Text>
              </Pressable>
            ) : null}

            {sheetFeedback ? (
              <View style={styles.noticeBox}>
                <Text style={styles.noticeText}>{sheetFeedback}</Text>
              </View>
            ) : null}

            {installedConnector ? (
              <View style={{ gap: 8, paddingTop: 4 }}>
                {hasConfigEdit || !installedConnector.enabled ? (
                  <Btn
                    label={sheetConnecting ? '正在重新握手…' : '保存配置并连接'}
                    kind="primary"
                    disabled={sheetConnecting}
                    onPress={() => void handleSheetConnect()}
                  />
                ) : (
                  <Btn
                    label={`去管理与试跑工具（${installedConnector.tools.length} 个）`}
                    kind="primary"
                    onPress={() => {
                      hapticTap();
                      setSelectedItem(null);
                      setPageMode('mine');
                      setExpandedId(installedConnector.id);
                    }}
                  />
                )}
                <View style={styles.installedActionRow}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={sheetConnecting}
                    onPress={() => {
                      hapticTap();
                      const next = !installedConnector.enabled;
                      void store.toggleMcpServer(installedConnector.id, next);
                      showToast(next ? '已启用连接器' : '已停用连接器', { tone: 'info' });
                    }}
                    style={styles.installedSubBtn}
                  >
                    <Text style={styles.installedSubText}>
                      {installedConnector.enabled ? '暂时停用' : '立即启用'}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={sheetConnecting}
                    onPress={() => {
                      hapticTap();
                      const srv = installedConnector;
                      setSelectedItem(null);
                      void handleConfirmDeleteServer(srv);
                    }}
                    style={styles.installedSubBtn}
                  >
                    <Text style={[styles.installedSubText, { color: palette.danger }]}>移除连接</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={{ gap: 8, paddingTop: 4 }}>
                {selectedItem.mobileCompat !== 'desktop-only' &&
                (!(selectedItem.authMode === 'oauth' || selectedItem.authMode === 'tencent-docs-poll') ||
                  sheetManualTokenOpen) ? (
                  <Btn
                    label={
                      sheetConnecting
                        ? '正在握手验证…'
                        : sheetSaveDisabled
                          ? '同意并仅保存配置'
                          : '同意并连接'
                    }
                    kind="primary"
                    disabled={sheetConnecting}
                    onPress={() => void handleSheetConnect()}
                  />
                ) : null}
                <Btn
                  label="交给 AI 自动安装与排查"
                  kind="ghost"
                  disabled={sheetConnecting}
                  onPress={() => handleAiInstallFromItem(selectedItem)}
                />
              </View>
            )}
          </ScrollView>
          );
        })() : null}
      </BottomSheet>

      {/* 带参数 JSON 编辑器的 MCP 工具试跑弹窗 */}
      <AnimatedModal
        visible={Boolean(testModal)}
        variant="dialog"
        onRequestClose={() => setTestModal(null)}
        contentStyle={styles.testModalCenter}
      >
        {testModal ? (
          <View style={styles.testModalCard}>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle} numberOfLines={1}>
                试跑：{testModal.tool.name}
              </Text>
              <Pressable onPress={() => setTestModal(null)}>
                <BrandIcon name="close" size={18} color={palette.textDim} />
              </Pressable>
            </View>
            {testModal.tool.description ? (
              <Text style={styles.hint} numberOfLines={3}>
                {testModal.tool.description}
              </Text>
            ) : null}
            <Text style={styles.label}>调用参数（JSON 对象）</Text>
            <TextInput
              style={[styles.input, styles.jsonImportInput]}
              value={testModal.argsText}
              onChangeText={(txt) =>
                setTestModal((prev) => (prev ? { ...prev, argsText: txt } : null))
              }
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="{}"
              placeholderTextColor={palette.textFaint}
            />
            <View style={styles.inlineRow}>
              <View style={{ flex: 1 }}>
                <Btn label="取消" kind="ghost" onPress={() => setTestModal(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <Btn
                  label="执行试跑"
                  kind="primary"
                  onPress={() => {
                    let parsedArgs: Record<string, unknown> = {};
                    const raw = testModal.argsText.trim();
                    if (raw) {
                      try {
                        const obj = JSON.parse(raw);
                        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
                          showToast('参数必须是 JSON 对象，例如 {"query":"test"}', { tone: 'warn' });
                          return;
                        }
                        parsedArgs = obj as Record<string, unknown>;
                      } catch {
                        showToast('参数 JSON 格式有误，请检查括号与引号', { tone: 'warn' });
                        return;
                      }
                    }
                    const { server, tool } = testModal;
                    setTestModal(null);
                    void handleTestTool(server, tool.name, parsedArgs);
                  }}
                />
              </View>
            </View>
          </View>
        ) : null}
      </AnimatedModal>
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
      paddingTop: topInset + 6,
      paddingBottom: 8,
      paddingHorizontal: space.md,
    },
    title: { color: t.palette.text, fontSize: 17, fontWeight: '700' },
    body: { flex: 1 },
    scroll: { padding: space.md, gap: 12, paddingBottom: 40 },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    searchInput: { flex: 1, color: t.palette.text, fontSize: 13.5, padding: 0 },
    noticeBox: {
      backgroundColor: t.palette.blueSoft,
      borderRadius: radius.md,
      padding: 10,
    },
    noticeText: { color: t.palette.blue, fontSize: 12.5, lineHeight: 18 },
    budgetWarnBox: {
      backgroundColor: t.palette.warnSoft,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.warn,
      padding: 10,
    },
    budgetWarnText: { color: t.palette.warn, fontSize: 12, lineHeight: 17 },
    mineEntryCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 14,
    },
    mineEntryIcon: {
      width: 38,
      height: 38,
      borderRadius: radius.md,
      backgroundColor: t.palette.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mineEntryTitle: { color: t.palette.text, fontSize: 15, fontWeight: '700' },
    mineEntrySub: { color: t.palette.textDim, fontSize: 12 },
    aiBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: t.palette.blueSoft,
      borderRadius: radius.lg,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    aiBannerTitle: { color: t.palette.blue, fontSize: 13.5, fontWeight: '700' },
    aiBannerSub: { color: t.palette.textDim, fontSize: 11.5, marginTop: 1 },
    tabRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    tabPill: {
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: radius.pill,
      backgroundColor: t.palette.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    tabPillActive: {
      backgroundColor: t.palette.text,
      borderColor: t.palette.text,
    },
    tabPillText: { color: t.palette.textDim, fontSize: 13, fontWeight: '600' },
    tabPillTextActive: { color: t.palette.bg },
    listWrap: { gap: 10 },
    connectorCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 13,
    },
    connectorIcon: {
      width: 44,
      height: 44,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    connectorGlyph: { fontSize: 16, fontWeight: '800' },
    connectorInfo: { flex: 1, minWidth: 0, gap: 4 },
    connectorTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    connectorName: { color: t.palette.text, fontSize: 15, fontWeight: '700', flexShrink: 1 },
    compatTag: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.sm,
    },
    compatTagText: { fontSize: 10.5, fontWeight: '600' },
    connectorDesc: { color: t.palette.textDim, fontSize: 12.5, lineHeight: 17.5 },
    connectorPlusBtn: {
      width: 34,
      height: 34,
      borderRadius: radius.md,
      backgroundColor: t.palette.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    registryMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: 2,
    },
    registryMetaText: { color: t.palette.textFaint, fontSize: 11.5, flex: 1 },
    registryFilterLink: { color: t.palette.blue, fontSize: 11.5, fontWeight: '600' },
    loadingWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      paddingVertical: 32,
    },
    loadingText: { color: t.palette.textDim, fontSize: 13 },
    emptyText: {
      color: t.palette.textFaint,
      fontSize: 13,
      textAlign: 'center',
      paddingVertical: 24,
      lineHeight: 20,
    },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 14,
      gap: 10,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    cardTitle: { color: t.palette.text, fontSize: 15, fontWeight: '700' },
    cardSub: { color: t.palette.textDim, fontSize: 12, marginTop: 2 },
    pillText: { color: t.palette.textDim, fontSize: 11.5, fontWeight: '600' },
    hint: { color: t.palette.textDim, fontSize: 12.5, lineHeight: 18 },
    label: { color: t.palette.textDim, fontSize: 12.5, fontWeight: '600' },
    clearLink: { color: t.palette.blue, fontSize: 12.5, fontWeight: '600' },
    input: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: t.palette.text,
      fontSize: 13.5,
    },
    modeChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      backgroundColor: t.palette.glassStrong,
    },
    modeChipText: { color: t.palette.textDim, fontSize: 12, fontWeight: '600' },
    serverItem: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.palette.border,
      paddingTop: 10,
      gap: 8,
    },
    serverName: { color: t.palette.text, fontSize: 14.5, fontWeight: '700' },
    serverUrl: { color: t.palette.textFaint, fontSize: 11.5, fontFamily: font.mono },
    serverMeta: { fontSize: 11.5 },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    actionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    actionBtnText: { color: t.palette.text, fontSize: 12, fontWeight: '500' },
    toolsWrap: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: 10,
      gap: 8,
    },
    toolRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
      paddingBottom: 6,
    },
    toolName: { color: t.palette.text, fontSize: 12.5, fontFamily: font.mono, fontWeight: '600' },
    toolBadge: {
      color: t.palette.textFaint,
      fontSize: 10.5,
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: t.palette.bgElevated,
    },
    toolDesc: { color: t.palette.textDim, fontSize: 11.5, lineHeight: 16 },
    testBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    testBtnText: { color: t.palette.blue, fontSize: 11.5, fontWeight: '600' },
    testBox: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.sm,
      padding: 8,
      gap: 4,
    },
    testTitle: { fontSize: 12, fontWeight: '700' },
    testText: { color: t.palette.text, fontSize: 11.5, fontFamily: font.mono, lineHeight: 16 },
    sheetScroll: { maxHeight: 540 },
    sheetBody: { padding: space.md, gap: 12, paddingBottom: 24 },
    sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    sheetTitle: { color: t.palette.text, fontSize: 16.5, fontWeight: '700' },
    sheetSub: { color: t.palette.textDim, fontSize: 12 },
    sheetCloseBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: t.palette.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sheetDesc: { color: t.palette.text, fontSize: 13.5, lineHeight: 20 },
    consentBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: 12,
      gap: 6,
    },
    consentTitle: { color: t.palette.text, fontSize: 12.5, fontWeight: '700' },
    consentText: { color: t.palette.textDim, fontSize: 12, lineHeight: 18 },
    consentUrl: { color: t.palette.textFaint, fontSize: 11, fontFamily: font.mono },
    saveDisabledRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 4,
    },
    saveDisabledText: { color: t.palette.textDim, fontSize: 12.5, flex: 1 },
    chevronText: { color: t.palette.textFaint, fontSize: 20, fontWeight: '500' },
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
    sourceTitle: { color: t.palette.text, fontSize: 12, fontWeight: '600' },
    sourceSub: { color: t.palette.textFaint, fontSize: 11, marginTop: 1 },
    sourceLinkBtn: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    sourceLinkText: { color: t.palette.blue, fontSize: 11.5, fontWeight: '600' },
    sourceLinksRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    topicRow: { gap: 6, paddingVertical: 2 },
    topicPill: {
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    topicPillActive: {
      backgroundColor: t.palette.blueSoft,
      borderColor: t.palette.blue,
    },
    topicText: { color: t.palette.textDim, fontSize: 12, fontWeight: '500' },
    topicTextActive: { color: t.palette.blue, fontWeight: '700' },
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
    loadMoreText: { color: t.palette.blue, fontSize: 13, fontWeight: '600' },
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
    installedSubText: { color: t.palette.text, fontSize: 13, fontWeight: '600' },
    marketStage: { flex: 1, position: 'relative' },
    scrollMarket: { paddingBottom: 40 },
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
      gap: 12,
    },
    stickyTabsWrapPinned: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    stickyTabsHiddenSlot: { opacity: 0 },
    listSection: { paddingHorizontal: space.md, paddingTop: 6 },
    authGuidePill: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    authGuideText: { color: t.palette.blue, fontSize: 11.5, fontWeight: '600' },
    tokenInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    pasteBtn: {
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: t.palette.blueSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.blue,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pasteBtnText: { color: t.palette.blue, fontSize: 12.5, fontWeight: '600' },
    oauthCard: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 12,
      gap: 8,
    },
    oauthCardTitle: { color: t.palette.text, fontSize: 13.5, fontWeight: '700' },
    oauthCardDesc: { color: t.palette.textDim, fontSize: 12, lineHeight: 17.5 },
    manualToggleBtn: { alignSelf: 'center', paddingVertical: 4 },
    manualToggleText: { color: t.palette.textFaint, fontSize: 12, fontWeight: '500' },
    usageGuideBox: {
      backgroundColor: t.palette.glass,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 4,
    },
    usageGuideTitle: {
      color: t.palette.text,
      fontSize: 12.5,
      fontWeight: '700',
      marginBottom: 2,
    },
    usageGuideLine: {
      color: t.palette.textDim,
      fontSize: 12,
      lineHeight: 17.5,
    },
    jsonImportBox: {
      backgroundColor: t.palette.glass,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 10,
      gap: 8,
    },
    jsonImportInput: {
      minHeight: 88,
      textAlignVertical: 'top',
      fontFamily: font.mono,
      fontSize: 12,
    },
    headerEditRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    headerDelBtn: {
      width: 30,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toolFilterBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.md,
      backgroundColor: t.palette.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      marginBottom: 6,
    },
    toolFilterInput: {
      flex: 1,
      color: t.palette.text,
      fontSize: 12.5,
      paddingVertical: 0,
    },
    toolTogglePill: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      backgroundColor: t.palette.glass,
    },
    toolToggleText: {
      fontSize: 11,
      fontWeight: '600',
      color: t.palette.textFaint,
    },
    testModalCenter: {
      justifyContent: 'center',
      paddingHorizontal: space.lg,
    },
    testModalCard: {
      borderRadius: radius.xl,
      backgroundColor: t.palette.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      padding: 16,
      gap: 10,
    },
  });
