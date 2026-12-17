import React from 'react';
import {
  Animated,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { SessionSummary, Workspace } from '../protocol';
import { engineTagForLink, type SessionRow, type SessionSource } from '../state/sessionList';
import { showAppDialog, showToast } from '../lib/uiDialog';
import { sessionLikelyHasFiles } from '../lib/chatJumpCore';
import { hapticTap } from '../lib/haptics';
import { store, useStore } from './useStore';
import { IconButton } from './parts';
import { EmptyState, BrandIcon, type BrandIconName } from './components';
import { AnimatedChevron, SmoothCollapse } from './components/MotionPrimitives';
import { loadAccountPhone } from '../lib/accountPhone';
import { modelReadiness } from '../lib/readiness';
import type { ConversationLink } from '../lib/handoff';
import { computeWorkspaceStats, orderWorkspaces } from '../lib/workspaceList';
import { motion, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';
import { DRAWER_WIDTH, drawerProgress, shouldCloseDrawer } from './drawerGeometry';

/** U6：抽屉筛选胶囊（文件夹/整页搜索还没做） */
type SessionFilter = 'all' | 'files' | 'running' | 'waiting' | 'unread';

const FILTERS: Array<{ id: SessionFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'files', label: '含文件' },
  { id: 'running', label: '运行中' },
  { id: 'waiting', label: '待确认' },
  { id: 'unread', label: '未读' },
];

function relTime(ts: number): string {
  const min = Math.round((Date.now() - ts) / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时`;
  const day = Math.round(hour / 24);
  if (day === 1) return '昨天';
  if (day < 7) return `${day} 天`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${d.getDate()}`;
}

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 11 位手机号脱敏成 159****70；宿主已脱敏的直接透传 */
function maskPhone(raw: string): string {
  const digits = raw.replace(/[\s-]/g, '');
  if (/^\d{11}$/.test(digits)) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  return raw;
}

/** 会话来源徽标：单模式体验下普通本机会话不额外打标，仅区分远程「电脑」与「待同步」异常态 */
function SessionEngineBadge({
  source,
  link,
}: {
  source: SessionSource;
  link?: ConversationLink;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const isComputer = source === 'computer';
  const tag = isComputer ? null : engineTagForLink(link);
  const pendingReturn = tag?.pendingReturn === true;

  if (!isComputer && !pendingReturn) return null;

  const bg = isComputer ? palette.blueSoft : palette.warnSoft;
  const fg = isComputer ? palette.blue : palette.warn;
  const icon: BrandIconName = isComputer ? 'laptop' : 'box';
  const label = isComputer ? '电脑' : '待同步';

  return (
    <View style={[styles.tag, { backgroundColor: bg, flexDirection: 'row', alignItems: 'center', gap: 3 }]}>
      <BrandIcon name={icon} size={10} color={fg} />
      <Text style={[styles.tagText, { color: fg, fontWeight: '600' }]}>
        {label}
      </Text>
    </View>
  );
}

function StatusTag({ s }: { s: SessionSummary }): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  if (s.status === 'waiting_approval') {
    return (
      <View style={[styles.tag, { backgroundColor: palette.warnSoft }]}>
        <Text style={[styles.tagText, { color: palette.warn }]}>待确认</Text>
      </View>
    );
  }
  if (s.status === 'error') {
    return (
      <View style={[styles.tag, { backgroundColor: palette.dangerSoft }]}>
        <Text style={[styles.tagText, { color: palette.danger }]}>出错</Text>
      </View>
    );
  }
  return null;
}

/**
 * 会话抽屉：所有会话都在这。
 * 首页只有一个输入框之后，这里是唯一能翻历史的地方。
 */
export function SessionDrawer({
  visible,
  onClose,
  onSettle,
  progress,
}: {
  visible: boolean;
  onClose: () => void;
  /** 关闭手势未达阈值时，请求 Home 把抽屉弹回全开（Home 是唯一动画 owner） */
  onSettle?: (open: boolean) => void;
  /** 和首页主体共享的 0→1 进度，用来做背景视差/手势 */
  progress?: Animated.Value;
}): React.ReactElement | null {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const account = state.account;
  const [localPhone, setLocalPhone] = React.useState('');
  const phone =
    account?.user?.maskedPhone ??
    account?.user?.phone ??
    account?.user?.phoneNumber ??
    localPhone;
  const readiness = modelReadiness({
    accountStatus: account?.status,
    credentials: state.credentials,
    providers: state.providers,
    engineKind: state.engineKind,
    lightReady: state.engine.lightReady,
  });
  const accountLabel = phone
    ? account?.user?.maskedPhone
      ? phone
      : maskPhone(phone)
    : account?.status === 'credential-stored'
      ? 'DeepSeek 账号'
      : (readiness.providerName ?? 'DeepSeek 账号');
  const accountSub = readiness.signedIn
    ? '已登录 · 账号与设置'
    : readiness.modelReady
      ? `${readiness.providerName ?? '模型渠道'} · 已配置 · 账号与设置`
      : '未登录 · 点这里配置账号或模型 ›';
  const [mounted, setMounted] = React.useState(visible);
  const mountedRef = React.useRef(mounted);
  mountedRef.current = mounted;
  const [q, setQ] = React.useState('');
  const [filter, setFilter] = React.useState<SessionFilter>('all');
  /** U6 文件夹：筛选 + 给会话改名/移动 */
  const [folderFilter, setFolderFilter] = React.useState<string | null>(null);
  const [folderPromptFor, setFolderPromptFor] = React.useState<string | null>(null);
  const [folderText, setFolderText] = React.useState('');
  const localAnim = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const anim = progress ?? localAnim;
  const [menuFor, setMenuFor] = React.useState<string | null>(null);
  const [renameText, setRenameText] = React.useState('');
  const [searchFocused, setSearchFocused] = React.useState(false);
  /** 工作区在本抽屉里展开，不再跳独立页面 */
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false);
  const [workspaceCreating, setWorkspaceCreating] = React.useState(false);
  const [workspacePath, setWorkspacePath] = React.useState('');
  const [workspaceFilter, setWorkspaceFilter] = React.useState<string | null>(null);
  const [batchMode, setBatchMode] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  React.useEffect(() => {
    if (!visible) {
      setBatchMode(false);
      setSelectedIds([]);
    }
  }, [visible]);

  /**
   * 抽屉内容提前 mount（Home 空闲 350ms 后）并保持挂载。
   *
   * 之前每次展开都在动画启动的同一帧挂载整棵会话树，129 个原生 View 的
   * layout 会和位移动画抢帧，表现就是展开瞬间卡一下。预挂载后展开只是一次
   * native transform；关闭只把面板移出屏幕，不再卸载/重建。
   */
  React.useEffect(() => {
    if (visible || mounted) return;
    const timer = setTimeout(() => setMounted(true), 350);
    return () => clearTimeout(timer);
  }, [visible, mounted]);

  React.useEffect(() => {
    // 抽屉关掉时顺手收起长按菜单，下次打开不会残留
    if (!visible) setMenuFor(null);
  }, [visible]);

  React.useEffect(() => {
    if (visible) setMounted(true);
    if (progress) return; // Home 统一驱动；本地不再起第二个动画
    const animation = visible
      ? Animated.spring(anim, {
          toValue: 1,
          ...motion.spring.sheet,
          useNativeDriver: true,
        })
      : Animated.timing(anim, {
          toValue: 0,
          duration: 230,
          easing: motion.easing.fluid,
          useNativeDriver: true,
        });
    if (visible && !mountedRef.current) {
      // 极端情况下用户在预挂载前就点开：等一帧让内容完成 layout 再动画。
      const timer = setTimeout(() => animation.start(), 16);
      return () => {
        clearTimeout(timer);
        animation.stop();
      };
    }
    animation.start();
    return () => animation.stop();
  }, [visible, anim, progress]);

  // 打开状态下手势左滑关闭：采用 Capture 阶段优先拦截，防止被列表 ScrollView 抢事件
  // 记录手势过程中的最后进度：某些 Android/输入法注入的 UP 事件里 dx 会归零，
  // 此时不能用 dx 判断，否则“明明拖了一半”会被当成没动、弹回全开。
  const lastProgressRef = React.useRef(1);
  const panResponder = React.useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          visible && gesture.dx < -10 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.3,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          visible && gesture.dx < -10 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.3,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          lastProgressRef.current = 1;
          anim.stopAnimation();
        },
        onPanResponderMove: (_event, gesture) => {
          const next = drawerProgress(DRAWER_WIDTH + gesture.dx, DRAWER_WIDTH);
          lastProgressRef.current = next;
          anim.setValue(next);
        },
        onPanResponderRelease: (_event, gesture) => {
          const fromDx = drawerProgress(DRAWER_WIDTH + gesture.dx, DRAWER_WIDTH);
          // dx 为 0 但手势过程中确实拖动过：用最后进度兜底。
          const next = gesture.dx === 0 ? lastProgressRef.current : fromDx;
          if (shouldCloseDrawer(next, gesture.vx)) {
            onClose();
          } else {
            onSettle?.(true);
          }
        },
        onPanResponderTerminate: () => {
          const next = lastProgressRef.current;
          // 手势被系统/子视图中断时不要盲目弹回全开：拖过关闭阈值就关掉。
          if (shouldCloseDrawer(next, 0)) {
            onClose();
          } else {
            onSettle?.(true);
          }
        },
      }),
    [anim, onClose, onSettle, visible],
  );

  React.useEffect(() => {
    if (!visible) return;
    void loadAccountPhone().then(setLocalPhone);
  }, [visible]);

  const presets = state.caps?.presets ?? [];
  const currentSource: SessionSource =
    state.engineKind === 'light'
      ? 'phone-light'
      : state.engineKind === 'remote'
        ? 'computer'
        : 'phone-proot';
  const [scope, setScope] = React.useState<'phone' | 'computer'>('phone');
  React.useEffect(() => {
    if (visible) setScope(currentSource === 'computer' ? 'computer' : 'phone');
  }, [visible, currentSource]);
  const allSessions = React.useMemo(
    () => store.sessionRows(),
    [state.sessions, state.sessionCache, state.engineKind],
  );
  const phoneCount = allSessions.filter((s) => s.source !== 'computer').length;
  const computerCount = allSessions.length - phoneCount;
  const sessions = React.useMemo(
    () =>
      allSessions.filter((s) =>
        scope === 'computer' ? s.source === 'computer' : s.source !== 'computer',
      ),
    [allSessions, scope],
  );
  const visibleWorkspaces = React.useMemo(() => {
    const fromSessions = (sources: SessionSource[]): Workspace[] => {
      const seen = new Set<string>();
      return allSessions
        .filter((s) => sources.includes(s.source))
        .map((s) => s.workspaceId)
        .filter((id) => {
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        })
        .map((id) => ({ id, name: id, root: '（电脑工作区）', presetIds: [] }));
    };
    let rawList: Workspace[] = [];
    if (scope === 'computer') {
      const cached = state.workspaceCache.computer;
      if (cached.length > 0) rawList = cached;
      else if (currentSource === 'computer' && state.workspaces.length > 0) rawList = state.workspaces;
      else rawList = fromSessions(['computer']);
    } else {
      const cached = [...state.workspaceCache['phone-light'], ...state.workspaceCache['phone-proot']];
      if (cached.length > 0) {
        const seen = new Set<string>();
        rawList = cached.filter((ws) => (seen.has(ws.id) ? false : (seen.add(ws.id), true)));
      } else if (currentSource !== 'computer' && state.workspaces.length > 0) {
        rawList = state.workspaces;
      } else {
        rawList = fromSessions(['phone-light', 'phone-proot']);
      }
    }
    const stats = computeWorkspaceStats(rawList, sessions);
    return orderWorkspaces(rawList, state.workspaceMeta, stats);
  }, [scope, state.workspaceCache, state.workspaces, currentSource, allSessions, sessions, state.workspaceMeta]);
  const keyword = q.trim().toLowerCase();
  const matched = React.useMemo(
    () =>
      keyword
        ? sessions.filter((s) => `${s.title}${s.preview}`.toLowerCase().includes(keyword))
        : sessions,
    [sessions, keyword],
  );
  const folderNames = React.useMemo(
    () => Array.from(new Set(Object.values(state.sessionFolders))).sort(),
    [state.sessionFolders],
  );
  const filtered = React.useMemo(
    () =>
      matched.filter((s) => {
        if (workspaceFilter && s.workspaceId !== workspaceFilter) return false;
        if (folderFilter && state.sessionFolders[s.id] !== folderFilter) return false;
        if (filter === 'files') {
          const cached = state.detail?.id === s.id ? state.detail : null;
          return sessionLikelyHasFiles(s, cached);
        }
        if (filter === 'running') return s.status === 'running' || s.status === 'waiting_approval';
        if (filter === 'waiting') return s.status === 'waiting_approval';
        if (filter === 'unread') return s.unread > 0;
        return true;
      }),
    [matched, workspaceFilter, folderFilter, state.sessionFolders, state.detail, filter],
  );

  const groups = React.useMemo(() => {
    const running = filtered.filter((s) => s.status === 'running' || s.status === 'waiting_approval');
    const pinned = filtered.filter((s) => s.pinned === true && !running.includes(s));
    const today = filtered.filter(
      (s) => !running.includes(s) && !pinned.includes(s) && s.updatedAt >= startOfToday(),
    );
    const older = filtered.filter(
      (s) => !running.includes(s) && !pinned.includes(s) && s.updatedAt < startOfToday(),
    );
    return [
      { title: '置顶', items: pinned },
      { title: '运行中', items: running },
      { title: '今天', items: today },
      { title: '更早', items: older },
    ].filter((g) => g.items.length > 0);
  }, [filtered]);

  if (!mounted) return null;

  const toggleBatchSelect = (id: string): void => {
    hapticTap();
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const confirmBatchDelete = (): void => {
    if (selectedIds.length === 0) return;
    const targets = selectedIds.slice();
    showAppDialog({
      title: `批量删除 ${targets.length} 条会话`,
      message: '将删除选中的会话记录（不影响工作区已生成的文件），确定继续吗？',
      actions: [
        {
          text: `删除所选 (${targets.length})`,
          style: 'destructive',
          onPress: () => {
            void (async () => {
              for (const id of targets) {
                await store.deleteSession(id);
              }
              setSelectedIds([]);
              setBatchMode(false);
              showToast(`已删除 ${targets.length} 条会话`, { tone: 'success' });
            })();
          },
        },
        { text: '取消', style: 'cancel' },
      ],
    });
  };

  const renderRow = (s: SessionRow): React.ReactElement => {
    const preset = presets.find((p) => p.id === s.presetId);
    const link = state.links.find(
      (item) =>
        item.id === s.id || item.lightSessionId === s.id || item.fullSessionId === s.id,
    );
    const otherEngine = s.source !== currentSource;
    const isChecked = selectedIds.includes(s.id);
    return (
      <React.Fragment key={s.id}>
      <Pressable
        key={s.id}
        accessibilityRole="button"
        accessibilityLabel={`会话：${s.title}`}
        onPress={() => {
          if (batchMode) {
            if (!otherEngine) toggleBatchSelect(s.id);
            return;
          }
          Keyboard.dismiss();
          onClose();
          void store.openSessionRow(s.id, s.source, s);
        }}
        onLongPress={
          otherEngine || batchMode
            ? undefined
            : () => {
                setMenuFor(menuFor === s.id ? null : s.id);
                setRenameText(s.title);
              }
        }
        style={({ pressed }) => [styles.row, s.id === state.currentId && !batchMode && styles.rowActive, isChecked && styles.rowActive, pressed && styles.rowPressed]}
      >
        {batchMode && !otherEngine ? (
          <View style={[styles.batchCheck, isChecked && styles.batchCheckActive]}>
            {isChecked ? <Text style={styles.batchCheckMark}>✓</Text> : null}
          </View>
        ) : null}
        <View style={{ flex: 1, gap: 2 }}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {s.title}
            </Text>
            <Text style={styles.rowTime}>{relTime(s.updatedAt)}</Text>
          </View>
          <View style={styles.rowBottom}>
            <Text style={styles.rowPreview} numberOfLines={1}>
              {s.preview || preset?.name || ''}
            </Text>
            <SessionEngineBadge source={s.source} link={link} />
            <StatusTag s={s} />
            {state.sessionFolders[s.id] ? (
              <View style={styles.folderTag}>
                <Text style={styles.folderTagText}>{state.sessionFolders[s.id]}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>

      {menuFor === s.id ? (
        <View style={styles.menu}>
          {s.source !== 'computer' && state.remoteHost?.url ? (
            <Pressable
              onPress={() => {
                setMenuFor(null);
                onClose();
                showAppDialog({
                  title: '在电脑继续',
                  message: '会在电脑端新建一条会话，并把手机历史摘要带过去；两边之后各自独立。',
                  actions: [
                    {
                      text: '继续',
                      style: 'primary',
                      onPress: () => void store.pushSessionToComputer(s.id),
                    },
                    { text: '取消', style: 'cancel' },
                  ],
                });
              }}
            >
              <Text style={styles.menuItem}>在电脑继续（复制历史）</Text>
            </Pressable>
          ) : null}
          {link?.activeSide === 'full' && link.fullSessionId && s.source !== 'computer' ? (
            <Pressable
              onPress={() => {
                setMenuFor(null);
                onClose();
                if (currentSource === 'phone-proot') {
                  void store.continueFullInLight(link.fullSessionId ?? s.id);
                } else {
                  void store.continueFullInLightFromLight(link.fullSessionId ?? s.id);
                }
              }}
            >
              <Text style={styles.menuItem}>复制上下文以常规对话继续</Text>
            </Pressable>
          ) : null}
          {currentSource === 'computer' ? (
            <Pressable
              onPress={() => {
                setMenuFor(null);
                onClose();
                showAppDialog({
                  title: '在手机继续',
                  message: '把电脑会话的历史摘要复制到手机继续，之后两边各自独立；电脑侧不再回写。',
                  actions: [
                    {
                      text: '继续',
                      style: 'primary',
                      onPress: () => void store.continueComputerInPhone(s.id),
                    },
                    { text: '取消', style: 'cancel' },
                  ],
                });
              }}
            >
              <Text style={styles.menuItem}>在手机继续（摘要交接）</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => {
              setFolderPromptFor(s.id);
              setFolderText(state.sessionFolders[s.id] ?? '');
              setMenuFor(null);
            }}
          >
            <Text style={styles.menuItem}>移到文件夹…</Text>
          </Pressable>
          <Pressable onPress={() => { void store.setSessionPinned(s.id, true); setMenuFor(null); }}>
            <Text style={styles.menuItem}>置顶</Text>
          </Pressable>
          <Pressable onPress={() => { void store.setSessionPinned(s.id, false); setMenuFor(null); }}>
            <Text style={styles.menuItem}>取消置顶</Text>
          </Pressable>
          <Pressable onPress={() => { void store.archiveSession(s.id, true); setMenuFor(null); }}>
            <Text style={[styles.menuItem, { color: palette.danger }]}>归档</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setMenuFor(null);
              showAppDialog({
                title: '删除会话',
                message: `删除「${s.title}」？只删会话记录，不影响工作区文件。`,
                actions: [
                  {
                    text: '删除',
                    style: 'destructive',
                    onPress: () => {
                      void store.deleteSession(s.id);
                      showToast('已删除会话', { tone: 'info' });
                    },
                  },
                  { text: '取消', style: 'cancel' },
                ],
              });
            }}
          >
            <Text style={[styles.menuItem, { color: palette.danger }]}>删除</Text>
          </Pressable>
          <View style={styles.renameRow}>
            <TextInput
              style={styles.renameInput}
              value={renameText}
              onChangeText={setRenameText}
              placeholder="会话标题"
              placeholderTextColor={palette.textFaint}
            />
            <Pressable onPress={() => { void store.renameSession(s.id, renameText); setMenuFor(null); }}>
              <Text style={styles.menuItem}>保存</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      </React.Fragment>
    );
  };

  return (
    <View
      style={styles.overlay}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Animated.View style={[styles.backdrop, { opacity: anim }]}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="关闭会话抽屉" />
      </Animated.View>

      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.panel,
          {
            transform: [
              {
                translateX: anim.interpolate({ inputRange: [0, 1], outputRange: [-DRAWER_WIDTH, 0] }),
              },
            ],
          },
        ]}
      >
        {/* 长按菜单是行内展开的：点抽屉里任何非菜单区域都先收起它 */}
        <Pressable
          accessible={false}
          onPress={() => {
            if (menuFor) setMenuFor(null);
          }}
          style={{ flex: 1 }}
        >
        <View style={styles.panelHeader}>
          <Text style={styles.panelTitle}>{batchMode ? `已选 ${selectedIds.length} 条` : '会话'}</Text>
          <View style={styles.panelHeaderActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={batchMode ? '退出批量管理' : '批量管理会话'}
              onPress={() => {
                hapticTap();
                setMenuFor(null);
                setBatchMode((v) => !v);
                setSelectedIds([]);
              }}
              style={[styles.batchToggleBtn, batchMode && styles.batchToggleBtnActive]}
            >
              <Text style={[styles.batchToggleText, batchMode && styles.batchToggleTextActive]}>
                {batchMode ? '完成' : '管理'}
              </Text>
            </Pressable>
            <IconButton
              icon="settings"
              label="设置"
              size={32}
              onPress={() => {
                onClose();
                void store.openSettings();
              }}
            />
            <IconButton icon="close" label="关闭" onPress={onClose} size={32} />
          </View>
        </View>

        {state.engineKind === 'remote' && state.conn === 'connected' ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="已连接电脑主机，点击断开"
            onPress={() => {
              showAppDialog({
                title: '断开电脑连接',
                message: `当前已连接至电脑 (${state.remoteHost?.name || '电脑主机'})\n是否断开并切回手机本地对话？`,
                actions: [
                  {
                    text: '断开并切回手机',
                    style: 'destructive',
                    onPress: () => {
                      void store.disconnectAndSwitchToLight();
                      showToast('已切回手机本地对话', { tone: 'success' });
                    },
                  },
                  { text: '取消', style: 'cancel' },
                ],
              });
            }}
            style={({ pressed }) => [styles.hostBannerConnected, pressed && { opacity: 0.8 }]}
          >
            <View style={styles.hostBannerIconConnected}>
              <BrandIcon name="laptop" size={16} color={palette.blue} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={styles.hostBannerTitleConnected}>
                  已连电脑 {state.remoteHost?.name ? `(${state.remoteHost.name})` : ''}
                </Text>
                <View style={styles.onlineDot} />
              </View>
              <Text style={styles.hostBannerSubConnected} numberOfLines={1}>
                点击断开电脑 · 切回手机本地对话
              </Text>
            </View>
            <BrandIcon name="close" size={14} color={palette.textFaint} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="连接电脑主机"
            onPress={() => {
              onClose();
              store.openConnectModal();
            }}
            style={({ pressed }) => [styles.hostBanner, pressed && { opacity: 0.75 }]}
          >
            <View style={styles.hostBannerIcon}>
              <BrandIcon name="laptop" size={16} color={palette.blue} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.hostBannerTitle}>电脑主机 (Remote Host)</Text>
              <Text style={styles.hostBannerSub} numberOfLines={1}>同一局域网扫码或填 IP，连电脑 dsh</Text>
            </View>
            <BrandIcon name="external" size={13} color={palette.textFaint} />
          </Pressable>
        )}

        <View style={[styles.searchWrap, searchFocused && styles.searchWrapFocused]}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            style={styles.search}
            value={q}
            onChangeText={setQ}
            placeholder="搜索会话"
            placeholderTextColor={palette.textFaint}
            accessibilityLabel="搜索会话"
            onFocus={() => {
              setSearchFocused(true);
              setMenuFor(null);
            }}
            onBlur={() => setSearchFocused(false)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="搜索全部会话正文"
            hitSlop={6}
            onPress={() => {
              onClose();
              store.openSearch();
            }}
          >
            <Text style={styles.searchAll}>全文</Text>
          </Pressable>
        </View>

        <View style={styles.filters}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="手机会话"
            accessibilityState={{ selected: scope === 'phone' }}
            onPress={() => {
              setMenuFor(null);
              setScope('phone');
            }}
            style={[styles.filterPill, scope === 'phone' && styles.filterPillActive]}
          >
            <Text style={[styles.filterText, scope === 'phone' && styles.filterTextActive]}>
              手机 {phoneCount}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="电脑会话"
            accessibilityState={{ selected: scope === 'computer' }}
            onPress={() => {
              setMenuFor(null);
              setScope('computer');
            }}
            style={[styles.filterPill, scope === 'computer' && styles.filterPillActive]}
          >
            <Text style={[styles.filterText, scope === 'computer' && styles.filterTextActive]}>
              电脑 {computerCount}
            </Text>
          </Pressable>
        </View>

        <View style={styles.filters}>
          {FILTERS.map((item) => {
            const active = filter === item.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`筛选：${item.label}`}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setMenuFor(null);
                  setFilter(item.id);
                }}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {visibleWorkspaces.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.folderScroll}
            contentContainerStyle={styles.folderRow}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="全部工作区"
              onPress={() => {
                setMenuFor(null);
                setWorkspaceFilter(null);
              }}
              style={[styles.filterPill, workspaceFilter === null && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, workspaceFilter === null && styles.filterTextActive]}>
                全部工作区
              </Text>
            </Pressable>
            {visibleWorkspaces.map((ws) => {
              const active = workspaceFilter === ws.id;
              return (
                <Pressable
                  key={ws.id}
                  accessibilityRole="button"
                  accessibilityLabel={`工作区 ${ws.name}`}
                  onPress={() => {
                    setMenuFor(null);
                    setWorkspaceFilter(active ? null : ws.id);
                  }}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {state.workspaceMeta.pins[ws.id] ? '★ ' : ''}
                    {ws.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {folderNames.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.folderScroll}
            contentContainerStyle={styles.folderRow}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="全部文件夹"
              onPress={() => {
                setMenuFor(null);
                setFolderFilter(null);
              }}
              style={[styles.filterPill, folderFilter === null && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, folderFilter === null && styles.filterTextActive]}>
                全部文件夹
              </Text>
            </Pressable>
            {folderNames.map((name) => {
              const active = folderFilter === name;
              return (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityLabel={`文件夹 ${name}`}
                  onPress={() => {
                    setMenuFor(null);
                    setFolderFilter(active ? null : name);
                  }}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {folderPromptFor ? (
          <View style={styles.folderEditorTop}>
            <Text style={styles.folderLabel} numberOfLines={1}>
              移到文件夹：{sessions.find((s) => s.id === folderPromptFor)?.title ?? '会话'}
            </Text>
            <View style={styles.renameRow}>
              <TextInput
                style={styles.renameInput}
                value={folderText}
                onChangeText={setFolderText}
                placeholder="留空则移出文件夹"
                placeholderTextColor={palette.textFaint}
                autoFocus
                accessibilityLabel="文件夹名"
                onSubmitEditing={() => {
                  store.setSessionFolder(folderPromptFor, folderText);
                  setFolderPromptFor(null);
                }}
              />
              <Pressable
                hitSlop={10}
                onPress={() => {
                  store.setSessionFolder(folderPromptFor, folderText);
                  setFolderPromptFor(null);
                }}
              >
                <Text style={styles.menuItem}>保存</Text>
              </Pressable>
              <Pressable hitSlop={10} onPress={() => setFolderPromptFor(null)}>
                <Text style={styles.menuItem}>取消</Text>
              </Pressable>
            </View>
            {visibleWorkspaces.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.folderScroll}
            contentContainerStyle={styles.folderRow}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="全部工作区"
              onPress={() => {
                setMenuFor(null);
                setWorkspaceFilter(null);
              }}
              style={[styles.filterPill, workspaceFilter === null && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, workspaceFilter === null && styles.filterTextActive]}>
                全部工作区
              </Text>
            </Pressable>
            {visibleWorkspaces.map((ws) => {
              const active = workspaceFilter === ws.id;
              return (
                <Pressable
                  key={ws.id}
                  accessibilityRole="button"
                  accessibilityLabel={`工作区 ${ws.name}`}
                  onPress={() => {
                    setMenuFor(null);
                    setWorkspaceFilter(active ? null : ws.id);
                  }}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {state.workspaceMeta.pins[ws.id] ? '★ ' : ''}
                    {ws.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {folderNames.length > 0 ? (
              <View style={styles.folderQuick}>
                {folderNames.map((name) => (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    onPress={() => {
                      store.setSessionFolder(folderPromptFor, name);
                      setFolderPromptFor(null);
                    }}
                  >
                    <Text style={styles.folderQuickText}>{name}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={workspaceOpen ? '收起工作区' : '展开工作区'}
          accessibilityState={{ expanded: workspaceOpen }}
          onPress={() => {
            setMenuFor(null);
            setWorkspaceOpen((value) => !value);
          }}
          style={({ pressed }) => [styles.workspaceEntry, pressed && styles.workspaceEntryPressed]}
        >
          <Text style={styles.workspaceGlyph}>▢</Text>
          <View style={styles.workspaceTexts}>
            <Text style={styles.workspaceName}>工作区</Text>
            <Text style={styles.workspacePath} numberOfLines={1}>
              {visibleWorkspaces.length === 0
                ? '宿主未报告'
                : visibleWorkspaces.length === 1
                  ? visibleWorkspaces[0]?.name
                  : `${visibleWorkspaces.length} 个工作区`}
            </Text>
          </View>
          <AnimatedChevron
            open={workspaceOpen}
            size={15}
            color={palette.textFaint}
            closedDeg="-90deg"
            openDeg="0deg"
          />
        </Pressable>

        <SmoothCollapse open={workspaceOpen} defaultMaxHeight={320}>
          <ScrollView
            style={styles.workspacePanel}
            contentContainerStyle={styles.workspacePanelContent}
            keyboardShouldPersistTaps="handled"
          >
            {visibleWorkspaces.length === 0 ? (
              <Text style={styles.workspaceHint}>宿主没有报告工作区。</Text>
            ) : (
              visibleWorkspaces.map((ws) => {
                const selected =
                  state.draftWorkspaceId === ws.id ||
                  (state.draftWorkspaceId === null && visibleWorkspaces.length === 1);
                return (
                  <Pressable
                    key={ws.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`选择工作区 ${ws.name}`}
                    onPress={() => store.setDraftWorkspace(ws.id)}
                    style={({ pressed }) => [
                      styles.workspaceItem,
                      selected && styles.workspaceItemActive,
                      pressed && styles.workspaceEntryPressed,
                    ]}
                  >
                    <View style={styles.workspaceTexts}>
                      <Text style={styles.workspaceName} numberOfLines={1}>
                        {state.workspaceMeta.pins[ws.id] ? '★ ' : ''}
                        {ws.name}
                        {state.workspaceMeta.groups[ws.id] ? ` · ${state.workspaceMeta.groups[ws.id]}` : ''}
                      </Text>
                      <Text style={styles.workspacePath} numberOfLines={1}>
                        {ws.root}
                      </Text>
                    </View>
                    {selected ? <Text style={styles.workspaceCheck}>✓</Text> : null}
                  </Pressable>
                );
              })
            )}
            <Text style={styles.workspaceHint}>选中的工作区用于下一条新会话。</Text>

            <View style={styles.workspaceActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onClose();
                  store.openWorkspace();
                }}
                style={({ pressed }) => [styles.workspaceAction, pressed && { opacity: 0.65 }]}
              >
                <Text style={styles.workspaceActionText}>管理工作区</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onClose();
                  store.openFiles();
                }}
                style={({ pressed }) => [styles.workspaceAction, pressed && { opacity: 0.65 }]}
              >
                <Text style={styles.workspaceActionText}>浏览文件</Text>
              </Pressable>
              {state.engineKind !== 'light' ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setWorkspaceCreating((value) => !value)}
                  style={({ pressed }) => [styles.workspaceAction, pressed && { opacity: 0.65 }]}
                >
                  <Text style={styles.workspaceActionText}>
                    {workspaceCreating ? '取消新建' : '新建工作区'}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            <SmoothCollapse open={workspaceCreating} defaultMaxHeight={100}>
              <View style={styles.workspaceCreate}>
                <TextInput
                  style={styles.renameInput}
                  value={workspacePath}
                  onChangeText={setWorkspacePath}
                  placeholder="名称（如 notes）或绝对路径"
                  placeholderTextColor={palette.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="新工作区名称"
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    void store.createWorkspace(workspacePath).then((ok) => {
                      if (!ok) return;
                      setWorkspacePath('');
                      setWorkspaceCreating(false);
                    });
                  }}
                  style={({ pressed }) => [styles.workspaceAction, pressed && { opacity: 0.65 }]}
                >
                  <Text style={styles.workspaceActionText}>创建</Text>
                </Pressable>
              </View>
            </SmoothCollapse>
          </ScrollView>
        </SmoothCollapse>

        <ScrollView
          style={styles.listScroll}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => setMenuFor(null)}
        >
          {groups.length === 0 ? (
            <EmptyState
              glyph="🗂"
              title={
                keyword
                  ? '没有匹配的会话'
                  : filter !== 'all'
                    ? '没有符合条件的会话'
                    : '还没有会话'
              }
              description={
                keyword
                  ? '换个关键词试试。'
                  : filter !== 'all'
                    ? '换个筛选，或点「全部」看所有会话。'
                    : '发第一条消息，或从 Crabstack 里选一个预设开始。'
              }
              style={styles.emptyState}
            />
          ) : (
            groups.map((g) => (
              <View key={g.title} style={{ gap: 6 }}>
                <Text style={styles.groupTitle}>{g.title}</Text>
                {g.items.map(renderRow)}
              </View>
            ))
          )}
        </ScrollView>

        {batchMode ? (
          <View style={styles.batchBar}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                hapticTap();
                const selectable = filtered
                  .filter((s) => s.source === currentSource)
                  .map((s) => s.id);
                setSelectedIds((prev) =>
                  prev.length === selectable.length ? [] : selectable,
                );
              }}
              style={styles.batchBarBtn}
            >
              <Text style={styles.batchBarBtnText}>全选 / 反选</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={selectedIds.length === 0}
              onPress={confirmBatchDelete}
              style={[
                styles.batchDeleteBtn,
                selectedIds.length === 0 && { opacity: 0.4 },
              ]}
            >
              <Text style={styles.batchDeleteText}>
                删除所选 ({selectedIds.length})
              </Text>
            </Pressable>
          </View>
        ) : (
        <View>
          <View style={styles.extShortcutRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开技能与市场"
              onPress={() => {
                hapticTap();
                onClose();
                store.openSettingsPage('skills');
              }}
              style={({ pressed }) => [styles.extShortcutBtn, pressed && { opacity: 0.72 }]}
            >
              <Text style={styles.extShortcutLabel}>技能</Text>
              <Text style={styles.extShortcutCount}>
                {state.skills.filter((s) => s.enabled !== false).length}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开 MCP 连接器"
              onPress={() => {
                hapticTap();
                onClose();
                store.openSettingsPage('mcp');
              }}
              style={({ pressed }) => [styles.extShortcutBtn, pressed && { opacity: 0.72 }]}
            >
              <Text style={styles.extShortcutLabel}>MCP</Text>
              <Text style={styles.extShortcutCount}>
                {state.mcpServers.filter((m) => m.enabled).length} 已连
              </Text>
            </Pressable>
          </View>
          <Pressable
            onPress={() => {
              onClose();
              store.openSettingsPage('account');
            }}
            accessibilityRole="button"
            accessibilityLabel="账号与设置"
            style={({ pressed }) => [styles.account, pressed && styles.accountPressed]}
          >
            <View style={styles.accountInfo}>
              <Text style={styles.accountName}>{accountLabel}</Text>
              <Text style={styles.accountSub}>{accountSub}</Text>
            </View>
            <Text style={styles.accountGear}>⚙</Text>
          </Pressable>
        </View>
        )}
        </Pressable>
      </Animated.View>
    </View>
  );
}

const createStyles = ({ palette: c, semantic: s }: Theme) =>
  StyleSheet.create({
    overlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      justifyContent: 'flex-start',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: c.backdrop,
    },
    panel: {
      width: DRAWER_WIDTH,
      height: '100%',
      backgroundColor: s.sidebar,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: c.border,
      paddingTop: topInset + 12,
    },
    panelHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.lg,
      paddingTop: space.md,
      paddingBottom: space.sm,
    },
    panelTitle: { color: c.text, fontSize: 16, lineHeight: 28, fontWeight: '500', letterSpacing: 0.2 },
    panelHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    hostBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: space.md,
      marginBottom: space.sm,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.blueSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.blue,
    },
    hostBannerIcon: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hostBannerTitle: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.text,
    },
    hostBannerSub: {
      fontSize: 10.5,
      color: c.textDim,
      marginTop: 1,
    },
    hostBannerConnected: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: space.md,
      marginBottom: space.sm,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
      borderWidth: 1,
      borderColor: c.blue,
    },
    hostBannerIconConnected: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hostBannerTitleConnected: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.text,
    },
    hostBannerSubConnected: {
      fontSize: 10.5,
      color: c.blue,
      marginTop: 1,
    },
    onlineDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: c.blue,
    },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginHorizontal: space.md,
      paddingHorizontal: 12,
      height: 36,
      borderRadius: radius.sm,
      backgroundColor: c.glass,
      borderWidth: 1,
      borderColor: c.border,
    },
    searchWrapFocused: {
      borderColor: c.blue,
      backgroundColor: c.glass,
    },
    searchIcon: { color: c.textFaint, fontSize: 13 },
    search: { flex: 1, color: c.text, fontSize: 13, lineHeight: 20, paddingVertical: 0 },
    searchAll: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
    filters: {
      flexDirection: 'row',
      gap: 6,
      paddingHorizontal: space.md,
      paddingTop: space.sm,
    },
    filterPill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    filterPillActive: { backgroundColor: c.blueSoft, borderColor: c.blue },
    filterText: { color: c.textDim, fontSize: 11.5 },
    filterTextActive: { color: c.blue, fontWeight: '600' },
    folderScroll: { flexGrow: 0, flexShrink: 0, height: 42 },
    folderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: space.md,
      paddingVertical: 3,
    },
    folderEditorTop: {
      marginHorizontal: space.md,
      marginTop: 8,
      padding: 10,
      borderRadius: radius.sm,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 6,
    },
    folderEditor: {
      marginLeft: 46,
      marginBottom: 6,
      padding: 8,
      borderRadius: radius.sm,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 6,
    },
    folderLabel: { color: c.textFaint, fontSize: 11 },
    folderQuick: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    folderQuickText: {
      color: c.blue,
      fontSize: 11.5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    folderTag: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.xs,
      paddingHorizontal: 6,
      paddingVertical: 1,
    },
    folderTagText: { color: c.textDim, fontSize: 10 },
    listScroll: { flex: 1 },
    list: { padding: space.md, gap: space.lg, paddingBottom: space.xl },
    workspaceEntry: {
      marginTop: space.md,
      marginHorizontal: space.md,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      borderRadius: radius.sm,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    workspaceEntryPressed: { backgroundColor: c.glassStrong },
    workspacePanel: {
      marginHorizontal: space.md,
      marginTop: 4,
      padding: space.sm,
      borderRadius: radius.sm,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      maxHeight: 260,
      flexGrow: 0,
      flexShrink: 0,
    },
    workspacePanelContent: { gap: 4 },
    workspaceItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 8,
      paddingVertical: 7,
      borderRadius: radius.xs,
    },
    workspaceItemActive: { backgroundColor: c.blueSoft },
    workspaceCheck: { color: c.blue, fontSize: 13, fontWeight: '700' },
    workspaceActions: { flexDirection: 'row', gap: 12, marginTop: 4, paddingHorizontal: 4 },
    workspaceAction: { paddingVertical: 4 },
    workspaceActionText: { color: c.blue, fontSize: 12, fontWeight: '600' },
    workspaceCreate: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
    workspaceGlyph: { color: c.textFaint, fontSize: 14 },
    workspaceTexts: { flex: 1 },
    workspaceName: { color: c.text, fontSize: 13, lineHeight: 20, fontWeight: '500' },
    workspacePath: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
    workspaceHint: { color: c.textFaint, fontSize: 11, lineHeight: 16, paddingHorizontal: 4 },
    workspaceChevron: { color: c.textFaint, fontSize: 16 },
    autoRouteRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: space.md,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      borderRadius: radius.sm,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    autoRouteLabel: { color: c.text, fontSize: 13, lineHeight: 20, fontWeight: '500' },
    autoRouteHint: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
    autoRoutePill: {
      minWidth: 34,
      alignItems: 'center',
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    autoRoutePillOn: { backgroundColor: c.blueSoft },
    autoRouteValue: { color: c.textFaint, fontSize: 11, fontWeight: '600' },
    autoRouteValueOn: { color: c.blue },
    groupTitle: {
      color: s.textSecondary,
      fontSize: 12,
      lineHeight: 18,
      fontWeight: '500',
      letterSpacing: 0.2,
      marginLeft: 8,
      marginBottom: 4,
    },
    emptyState: { paddingTop: space.md },
    menu: {
      marginLeft: 46,
      marginBottom: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.sm,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 4,
    },
    menuItem: { color: c.blue, fontSize: 13, lineHeight: 20, paddingVertical: 5 },
    renameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
    renameInput: {
      flex: 1,
      color: c.text,
      fontSize: 12.5,
      backgroundColor: c.glassStrong,
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 8, borderRadius: radius.sm },
    rowActive: { backgroundColor: s.sidebarActive },
    rowPressed: { backgroundColor: s.sidebarHover },
    rowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowTitle: { color: c.text, fontSize: 13, lineHeight: 20, fontWeight: '500', flex: 1 },
    rowTime: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
    rowBottom: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    rowPreview: { color: c.textFaint, fontSize: 12, lineHeight: 18, flex: 1 },
    tag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.xs },
    tagText: { fontSize: 10, fontWeight: '500' },
    account: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: space.lg,
      paddingTop: space.md,
      paddingBottom: space.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      backgroundColor: s.sidebar,
    },
    accountPressed: { backgroundColor: s.sidebarHover },
    accountInfo: { flex: 1 },
    accountName: { color: c.text, fontSize: 13, lineHeight: 20, fontWeight: '500' },
    accountSub: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
    accountGear: { color: c.textFaint, fontSize: 16 },
    batchToggleBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    batchToggleBtnActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    batchToggleText: { color: c.textDim, fontSize: 12, fontWeight: '600' },
    batchToggleTextActive: { color: c.blue },
    batchCheck: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
      alignSelf: 'center',
    },
    batchCheckActive: {
      backgroundColor: c.blue,
      borderColor: c.blue,
    },
    batchCheckMark: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
    batchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: space.md,
      paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      backgroundColor: c.bgElevated,
    },
    batchBarBtn: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.md,
      backgroundColor: c.glass,
    },
    batchBarBtnText: { color: c.text, fontSize: 13, fontWeight: '600' },
    batchDeleteBtn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: radius.md,
      backgroundColor: c.dangerSoft,
    },
    batchDeleteText: { color: c.danger, fontSize: 13, fontWeight: '700' },
    extShortcutRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: space.md,
      paddingTop: 8,
      paddingBottom: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    extShortcutBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    extShortcutLabel: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.text,
    },
    extShortcutCount: {
      fontSize: 11.5,
      fontWeight: '600',
      color: c.blue,
    },
  });
