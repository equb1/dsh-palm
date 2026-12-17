import React from 'react';
import {
  AppState,
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { store, useStore } from './useStore';
import { fullModuleLeaseCount } from '../state/fullRuntimeModule';
import { IconButton } from './parts';
import { BottomSheet, BrandIcon } from './components';
import { SmoothKeyboardAvoid } from './SmoothKeyboardAvoid';
import { radius, space, THEME_LABELS, topInset, useTheme, useThemedStyles, type Theme } from './theme';
import {
  clearFullRuntimeCache,
  getFloatingPetStatus,
  getRuntimeStorageStats,
  getStorageBreakdown,
  hostAvailable,
  hostBackgroundHealth,
  hostBatteryWhitelisted,
  hostLogs,
  isOverlayPermissionGranted,
  openAppSettings,
  openHostBatterySettings,
  openHostNotificationSettings,
  openHostOemBackgroundSettings,
  openShortcutPermissionSettings,
  requestOverlayPermission,
  requestPinWidget,
  setFloatingPetEnabled,
  systemEntryStatus,
  type RuntimeStorageStats,
  type StorageBreakdown,
} from '../lib/host';
import { confirmAppDialog, showToast } from '../lib/uiDialog';
import {
  buildBackgroundHealthSummary,
  type BackgroundHealthSnapshot,
} from '../lib/backgroundHealth';
import { ensureNotificationPermission } from '../lib/notify';
import { PLUGIN_COMPAT_SNAPSHOT } from '../lib/pluginCatalog';
import { modelReadiness } from '../lib/readiness';
import { updateRuntimeInfo } from '../lib/updates';
import { EngineScreen } from './EngineScreen';
import { LightEngineScreen } from './LightEngineScreen';
import { AccountScreen } from './settings/AccountScreen';
import { VaultScreen } from './settings/VaultScreen';
import { HostScreen } from './settings/HostScreen';
import { LabScreen } from './settings/LabScreen';
import { ProvidersScreen } from './settings/ProvidersScreen';
import { VoiceSettingsScreen } from './settings/VoiceSettingsScreen';
import { ThemeScreen } from './settings/ThemeScreen';
import { UpdateScreen } from './settings/UpdateScreen';
import { MemoryScreen } from './settings/MemoryScreen';
import { SkillsScreen } from './settings/SkillsScreen';
import { McpScreen } from './settings/McpScreen';
import { formatStorageBytes, StorageScreen } from './settings/StorageScreen';
import { SettingsGroup, type SettingsRow } from './settings/SettingsTile';
import { ScreenStack } from './components/ScreenStack';
import { deepSeekVoiceLabel } from '../engine/light/speech';

/** U4：设置首页只做导航；每行点进独立二级页 */
type SettingsRoute =
  | 'account'
  | 'credentials'
  | 'providers'
  | 'voice'
  | 'host'
  | 'lab'
  | 'engine'
  | 'light'
  | 'vault'
  | 'storage'
  | 'memory'
  | 'skills'
  | 'mcp'
  | 'theme'
  | 'updates'
  | 'diagnostics';

/**
 * 设置首页。
 *
 * 五组 SettingsTile + 搜索（工作区 / 扩展 / 账号数据 / 引擎系统 / 外观关于）；
 * 具体控制都在二级页；工作区子页通过 viewReturn 回到设置首页。
 * 注意：Key 写给宿主，手机不保存——本机模式下宿主就是这台手机。
 */
export function SettingsScreen(): React.ReactElement {
  const state = useStore();
  const [widgetGuideOpen, setWidgetGuideOpen] = React.useState(false);
  const [widgetBusy, setWidgetBusy] = React.useState(false);
  const [widgetFeedback, setWidgetFeedback] = React.useState<string | null>(null);
  const [keepaliveModalOpen, setKeepaliveModalOpen] = React.useState(false);
  const [notifyModalOpen, setNotifyModalOpen] = React.useState(false);
  const [notifyFeedback, setNotifyFeedback] = React.useState<string | null>(null);
  const [petModalOpen, setPetModalOpen] = React.useState(false);
  const [petBusy, setPetBusy] = React.useState(false);
  const [petFeedback, setPetFeedback] = React.useState<string | null>(null);
  const [petStatus, setPetStatus] = React.useState<{
    isShowing: boolean;
    allowed: boolean;
    role: string;
    state: string;
  } | null>(null);
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  /** null = 问不到（非 Android / 老系统） */
  const [batteryOk, setBatteryOk] = React.useState<boolean | null>(null);
  const [bgHealth, setBgHealth] = React.useState<BackgroundHealthSnapshot | null>(null);
  const [routeStack, setRouteStack] = React.useState<SettingsRoute[]>([]);
  const pushRoute = React.useCallback(
    (next: SettingsRoute): void => {
      setRouteStack((prev) => {
        const base =
          prev.length === 0 && state.settingsRoute === 'diagnostics'
            ? (['diagnostics'] as SettingsRoute[])
            : prev;
        if (base[base.length - 1] === next) return base;
        return [...base, next];
      });
      if (state.settingsRoute === 'diagnostics') {
        store.closeSettingsPage();
      }
    },
    [state.settingsRoute],
  );
  const openSettingsSheet = React.useCallback(
    (which: 'widget' | 'notify' | 'pet' | 'keepalive'): void => {
      Keyboard.dismiss();
      setWidgetGuideOpen(which === 'widget');
      setNotifyModalOpen(which === 'notify');
      setPetModalOpen(which === 'pet');
      setKeepaliveModalOpen(which === 'keepalive');
    },
    [],
  );
  /** U4：设置首页搜索 */
  const [query, setQuery] = React.useState('');
  const [notice, setNotice] = React.useState<string | null>(null);
  const [entryStatus, setEntryStatus] = React.useState<{
    widgetCount: number;
    overlayAllowed: boolean;
    floatingPetActive?: boolean;
  } | null>(null);

  const refreshSystemEntries = React.useCallback(async () => {
    const [st, pet, health, whitelisted] = await Promise.all([
      systemEntryStatus().catch(() => null),
      getFloatingPetStatus().catch(() => null),
      hostBackgroundHealth().catch(() => null),
      hostBatteryWhitelisted().catch(() => null),
    ]);
    if (st) setEntryStatus(st);
    if (pet) setPetStatus(pet);
    if (health) {
      setBgHealth(health);
      setBatteryOk(health.batteryWhitelisted);
    } else if (whitelisted !== null) {
      setBatteryOk(whitelisted);
    }
  }, []);

  React.useEffect(() => {
    Keyboard.dismiss();
    void refreshSystemEntries();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshSystemEntries();
    });
    return () => sub.remove();
  }, [refreshSystemEntries]);

  // 本地运行环境状态：进设置页就每 2 秒拉一次（首页 tile 的右值要准）
  const host = state.host;
  const hostReady = host?.engine === 'ready' && host?.bridge === 'ready';
  const hostStarting = host?.engine === 'starting';
  const leaseCount = fullModuleLeaseCount(state.fullModule);
  const hostLabel = !hostAvailable
    ? '不支持'
    : hostReady
      ? leaseCount > 0
        ? '运行中'
        : state.prewarmTier === 'always'
          ? '常驻就绪'
          : '冷却待释放'
      : host?.engine === 'failed' || host?.bridge === 'failed'
        ? '出错'
        : hostStarting
          ? host && (host.progress ?? 0) > 0
            ? `加载中 ${host.progress}%`
            : '加载中'
          : '未加载（按需）';

  const [runtimeStorage, setRuntimeStorage] = React.useState<RuntimeStorageStats | null>(null);
  const [storageBreakdown, setStorageBreakdown] = React.useState<StorageBreakdown | null>(null);
  const [clearingCache, setClearingCache] = React.useState(false);

  const refreshRuntimeStorage = React.useCallback(async () => {
    if (!hostAvailable) return;
    const [stats, breakdown] = await Promise.all([
      getRuntimeStorageStats().catch(() => null),
      getStorageBreakdown().catch(() => null),
    ]);
    if (stats) setRuntimeStorage(stats);
    if (breakdown) setStorageBreakdown(breakdown);
  }, []);

  const handleClearRuntimeCache = React.useCallback(() => {
    if (clearingCache) return;
    const reclaimMb = Math.round((runtimeStorage?.reclaimableBytes ?? 0) / (1024 * 1024));
    void confirmAppDialog({
      title: '清理本地运行环境缓存',
      message:
        reclaimMb > 0
          ? `将清理可按需重新解压的本地工具与 Python 缓存（约 ${reclaimMb} MB），保留全部会话、工作区文件与个人长期记忆，且不影响日常对话。确认继续？`
          : '将检查并清理可按需重新解压的本地运行环境缓存，保留全部会话、工作区文件与个人长期记忆。确认继续？',
      confirmLabel: '清理释放',
      cancelLabel: '取消',
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setClearingCache(true);
      void clearFullRuntimeCache()
        .then((res) => {
          showToast(res.message || (res.ok ? '已清理本地运行环境缓存' : '清理失败'), {
            tone: res.ok ? 'success' : 'warn',
          });
          return refreshRuntimeStorage();
        })
        .finally(() => setClearingCache(false));
    });
  }, [clearingCache, refreshRuntimeStorage, runtimeStorage?.reclaimableBytes]);

  React.useEffect(() => {
    if (!hostAvailable) return;
    void refreshRuntimeStorage();
    void hostBatteryWhitelisted().then(setBatteryOk);
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void hostBatteryWhitelisted().then(setBatteryOk);
      }
    });
    void store.refreshHost();
    void store.loadHostCommands();
    // 首装解压只有 10 秒左右，启动时拉密一点才看得见进度
    const timer = setInterval(() => void store.refreshHost(), hostStarting ? 500 : 2000);
    return () => {
      appStateSub.remove();
      clearInterval(timer);
    };
  }, [hostStarting]);

  // 账号 tile 的当前值；账号页自己负责刷新账号状态
  const account = state.account;
  const signedIn = account?.status === 'credential-stored';
  const waiting =
    account?.attempt?.phase === 'waiting-browser' || account?.attempt?.phase === 'initializing';
  const readiness = modelReadiness({
    accountStatus: account?.status,
    credentials: state.credentials,
    providers: state.providers,
    engineKind: state.engineKind,
    lightReady: state.engine.lightReady,
  });

  // 首页也要读一次账号（账号页的 refresh 只在进账号页时跑，tile 不能一直是旧值）
  React.useEffect(() => {
    if (!state.caps) return;
    void store.refreshAccount();
  }, [state.caps]);

  // 二级/三级页打开时接管安卓返回键：逐级回退（如 调试实验室 → 开发者与诊断 → 设置首页）
  const anySheetOpen = widgetGuideOpen || notifyModalOpen || petModalOpen || keepaliveModalOpen;
  React.useEffect(() => {
    if (!anySheetOpen && routeStack.length === 0 && !state.settingsRoute && !state.lightSetupOpen) {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (widgetGuideOpen) {
        setWidgetGuideOpen(false);
        return true;
      }
      if (notifyModalOpen) {
        setNotifyModalOpen(false);
        return true;
      }
      if (petModalOpen) {
        setPetModalOpen(false);
        return true;
      }
      if (keepaliveModalOpen) {
        setKeepaliveModalOpen(false);
        return true;
      }
      if (routeStack.length > 0) {
        setRouteStack((prev) => prev.slice(0, -1));
        return true;
      }
      store.closeSettingsPage();
      return true;
    });
    return () => sub.remove();
  }, [
    anySheetOpen,
    widgetGuideOpen,
    notifyModalOpen,
    petModalOpen,
    keepaliveModalOpen,
    routeStack.length,
    state.settingsRoute,
    state.lightSetupOpen,
  ]);

  const flash = (message: string): void => {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), 2600);
  };

  const exportLogs = (): void => {
    void (async () => {
      const lines = await hostLogs();
      await Share.share({ message: lines.slice(-300).join('\n') || '（暂无日志）' }).catch(
        () => undefined,
      );
    })();
  };

  const lightModel = state.defaultModel?.model ?? '未配置';
  const providerCount = state.providers.length;
  const updateInfo = updateRuntimeInfo();
  const versionLabel = `${updateInfo.appVersion ?? '—'}${
    updateInfo.supported && updateInfo.enabled
      ? updateInfo.isEmbeddedLaunch
        ? ' · 内置包'
        : ' · 热更新'
      : ''
  }`;
  const handleTryPinWidget = React.useCallback(async (): Promise<void> => {
    if (widgetBusy) return;
    setWidgetBusy(true);
    setWidgetFeedback(null);
    const before = entryStatus?.widgetCount ?? 0;
    let systemDialogShown = false;
    const stateSub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') systemDialogShown = true;
    });
    try {
      const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000));
      const ok = await Promise.race([requestPinWidget(), timeout]);
      if (!ok) {
        setWidgetFeedback('当前系统拦截了一键添加，正在为你跳转「桌面快捷方式」权限页…');
        await openShortcutPermissionSettings();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 900));
      const next = await systemEntryStatus().catch(() => null);
      if (next) setEntryStatus(next);
      if ((next?.widgetCount ?? before) > before) {
        setWidgetFeedback('已成功添加到手机桌面！');
        return;
      }
      if (!systemDialogShown) {
        // ColorOS / HyperOS / OriginOS 在未开启「桌面快捷方式」权限时 requestPinAppWidget 仍返回 true 但静默吞掉弹窗：
        // 直接跳转到对应系统的权限管理页，不再停在原处没反应。
        setWidgetFeedback('系统静默拦截了添加弹窗，已为你打开权限页：请开启「桌面快捷方式」后返回再点一次。');
        await openShortcutPermissionSettings();
        return;
      }
      setWidgetFeedback('请在弹出的系统确认框中点击「添加」；若未看到小组件，可点左侧按钮检查「桌面快捷方式」权限。');
    } catch {
      setWidgetFeedback('发起添加失败，已为你打开系统权限设置页。');
      await openShortcutPermissionSettings();
    } finally {
      stateSub.remove();
      setWidgetBusy(false);
    }
  }, [entryStatus?.widgetCount, widgetBusy]);

  const handleRequestNotifyPermission = React.useCallback(async (): Promise<void> => {
    const granted = await ensureNotificationPermission();
    setNotifyFeedback(
      granted
        ? '通知权限已开启：后台完成回复、待确认审批与提问都将正常提醒。'
        : '系统未授予通知权限，请点击「前往系统通知设置」手动打开。',
    );
  }, []);

  const handleToggleFloatingPet = React.useCallback(async (): Promise<void> => {
    if (petBusy) return;
    setPetBusy(true);
    setPetFeedback(null);
    try {
      const active = Boolean(petStatus?.isShowing ?? entryStatus?.floatingPetActive);
      if (active) {
        await setFloatingPetEnabled(false);
        await refreshSystemEntries();
        setPetFeedback('已关闭桌面悬浮桌宠。');
        return;
      }
      const allowed = await isOverlayPermissionGranted();
      if (!allowed) {
        setPetFeedback('需要先授予「显示在其他应用上层（悬浮窗）」权限，已为你跳转系统设置；授权返回后再点开启。');
        void requestOverlayPermission();
        return;
      }
      const ok = await setFloatingPetEnabled(true, petStatus?.role || 'xiaoji', 'idle');
      await refreshSystemEntries();
      setPetFeedback(ok ? '桌面悬浮桌宠已开启，切到桌面即可看到。' : '未能拉起悬浮桌宠，请检查系统悬浮窗权限。');
    } finally {
      setPetBusy(false);
    }
  }, [entryStatus?.floatingPetActive, petBusy, petStatus?.isShowing, petStatus?.role, refreshSystemEntries]);

  const floatingPetActive = Boolean(petStatus?.isShowing ?? entryStatus?.floatingPetActive);
  const overlayAllowed = Boolean(petStatus?.allowed ?? entryStatus?.overlayAllowed);

  const hasDsKey =
    state.credentials.DEEPSEEK_API_KEY?.configured === true || state.hasDeepSeekKey;
  const modelsKeyValue =
    hasDsKey && providerCount > 0
      ? `DeepSeek Key · ${providerCount} 个第三方`
      : hasDsKey
        ? 'DeepSeek Key 已配置'
        : providerCount > 0
          ? `${providerCount} 个提供商`
          : '未配置';
  const voiceSummaryValue = state.voiceReadiness.tts.ready
    ? `朗读已就绪 · ${deepSeekVoiceLabel(state.ttsVoice)}`
    : state.offlineAsrStatus?.readyForUse
      ? '离线语音已启用'
      : state.speechConfig?.hasApiKey
        ? '云端语音已配置'
        : '系统语音';

  const enabledMemoryCount = state.memory.entries.filter((e) => e.enabled).length;
  const enabledMcpServers = state.mcpServers.filter((s) => s.enabled);
  const enabledMcpToolCount = enabledMcpServers.reduce((acc, s) => acc + s.tools.length, 0);

  const allGroups: Array<{ key: string; title: string; rows: SettingsRow[] }> = [
    {
      key: 'account-model',
      title: '账号与模型',
      rows: [
        {
          id: 'account',
          title: 'DeepSeek 账号',
          value: signedIn
            ? '已登录'
            : waiting
              ? '登录中'
              : readiness.modelReady
                ? '已配置模型渠道'
                : '未登录',
          icon: '人',
          tone: 'blue',
          warn: !signedIn && !readiness.modelReady,
          onPress: () => pushRoute('account'),
        },
        {
          id: 'providers',
          title: '模型与 API Key',
          value: modelsKeyValue,
          icon: '模',
          tone: 'blue',
          hint:
            lightModel !== '未配置'
              ? `当前 ${lightModel} · DeepSeek Key 与第三方模型全应用自动同步`
              : 'DeepSeek API Key 与第三方/自定义模型渠道',
          onPress: () => pushRoute('providers'),
        },
        {
          id: 'voice',
          title: '语音与朗读',
          value: voiceSummaryValue,
          icon: '声',
          tone: 'blue',
          hint: '朗读音色（女声/男声）、离线 SenseVoice 与语音转文字',
          onPress: () => pushRoute('voice'),
        },
      ],
    },
    {
      key: 'agent-extensions',
      title: '记忆、技能与外部工具',
      rows: [
        {
          id: 'memory',
          title: '个人长期记忆',
          value: !state.memory.enabled
            ? '已暂停'
            : enabledMemoryCount > 0
              ? `${enabledMemoryCount} 条生效`
              : '未添加',
          icon: '忆',
          tone: 'violet',
          hint: '保存于 /workspace/MEMORY.md · 随时可改可删，随备份带走',
          onPress: () => pushRoute('memory'),
        },
        {
          id: 'skills',
          title: '技能与市场',
          value: `${state.skills.length} 个技能`,
          icon: '技',
          tone: 'green',
          hint: '接入 SkillHub 在线市场、GitHub 链接直装与对话一句话安装',
          onPress: () => pushRoute('skills'),
        },
        {
          id: 'mcp',
          title: '连接器与 MCP',
          value:
            enabledMcpToolCount > 0
              ? `${enabledMcpServers.length} 已连 · ${enabledMcpToolCount} 工具`
              : state.mcpServers.length > 0
                ? `${state.mcpServers.length} 个已配置`
                : '逛市场',
          icon: '联',
          tone: 'blue',
          hint: '高频连接器与官方 MCP 市场，支持一键连接与 AI 自动接入',
          onPress: () => pushRoute('mcp'),
        },
      ],
    },
    {
      key: 'workspace-data',
      title: '工作区与数据',
      rows: [
        {
          id: 'files',
          title: '文件与工作区',
          value: state.workspaces.length > 1 ? `${state.workspaces.length} 个工作区` : '浏览文件',
          icon: '文',
          tone: 'violet',
          onPress: () => store.openFiles(true),
        },
        {
          id: 'vault',
          title: '会话备份与互通',
          value: '本地备份 · 卸载防丢',
          icon: '盒',
          tone: 'green',
          onPress: () => pushRoute('vault'),
        },
        {
          id: 'storage',
          title: '存储空间',
          value: storageBreakdown
            ? formatStorageBytes(storageBreakdown.cleanableTotalBytes)
            : '管理与清理',
          icon: '清',
          tone: 'blue',
          hint: '查看各模块占用，一键清理缓存与无用数据',
          onPress: () => pushRoute('storage'),
        },
        {
          id: 'remote-pc-host',
          title: '连接电脑主机',
          value: '局域网配对',
          icon: '脑',
          tone: 'blue',
          onPress: () => store.openConnectModal(),
        },
      ],
    },
    {
      key: 'appearance',
      title: '外观与系统',
      rows: [
        {
          id: 'theme',
          title: '主题与字号',
          value: `${THEME_LABELS[state.themeMode] ?? '跟随系统'} · ${
            state.chatFontScale >= 1.3 ? '特大' : state.chatFontScale >= 1.15 ? '大' : '标准'
          }`,
          icon: '◐',
          tone: 'violet',
          onPress: () => pushRoute('theme'),
        },
        {
          id: 'battery',
          title: '后台持续运行',
          value: !state.backgroundKeepalive
            ? '未开启'
            : bgHealth
              ? bgHealth.notificationsGranted && bgHealth.batteryWhitelisted
                ? '已开启 · 已就绪'
                : '已开启 · 待完成放行'
              : batteryOk === true
                ? '已开启 · 已放行'
                : batteryOk === false
                  ? '已开启 · 需放行白名单'
                  : '已开启',
          icon: '电',
          tone: 'amber',
          warn:
            state.backgroundKeepalive &&
            (bgHealth ? !(bgHealth.notificationsGranted && bgHealth.batteryWhitelisted) : batteryOk === false),
          hint: '切后台不中断 · 通知提醒与电池白名单体检',
          onPress: () => {
            void refreshSystemEntries();
            openSettingsSheet('keepalive');
          },
        },
      ],
    },
    {
      key: 'advanced-about',
      title: '高级与关于',
      rows: [
        {
          id: 'version',
          title: '版本与更新',
          value: versionLabel,
          icon: 'v',
          tone: 'slate',
          hint: '检查热更新与核心引擎版本',
          onPress: () => pushRoute('updates'),
        },
        {
          id: 'diagnostics',
          title: '开发者与诊断',
          value: hostAvailable ? hostLabel : '排错与实验室',
          icon: '诊',
          tone: 'slate',
          warn: host?.engine === 'failed' || host?.bridge === 'failed',
          hint: '高级运行环境、桌面插件、终端控制台、调试实验室与日志导出',
          onPress: () => pushRoute('diagnostics'),
        },
      ],
    },
  ];

  /** 二级页「开发者与诊断」分组（搜索设置首页时也会一并检索命中） */
  const diagnosticsGroups: Array<{ key: string; title: string; rows: SettingsRow[] }> = [
    {
      key: 'diag-desktop',
      title: '对话细节与桌面入口',
      rows: [
        {
          id: 'font',
          title: '对话字号',
          value:
            state.chatFontScale >= 1.3
              ? '特大'
              : state.chatFontScale >= 1.15
                ? '大'
                : '标准',
          icon: 'A',
          tone: 'violet',
          onPress: () => store.cycleChatFontScale(),
        },
        {
          id: 'collapse',
          title: '完成后收起过程',
          value: state.collapseProcess ? '开' : '关',
          icon: '▾',
          tone: 'violet',
          onPress: () => store.setCollapseProcess(!state.collapseProcess),
        },
        {
          id: 'notify',
          title: '通知提醒',
          value: '权限与提醒',
          icon: '铃',
          tone: 'amber',
          hint: '后台回复完成、审批确认与提问提醒',
          onPress: () => {
            setNotifyFeedback(null);
            openSettingsSheet('notify');
          },
        },
        {
          id: 'widget',
          title: '桌面搜索栏 (4×1)',
          value: entryStatus?.widgetCount ? `已添加 (${entryStatus.widgetCount})` : '去添加',
          icon: '▦',
          tone: 'amber',
          hint: '手机桌面直达提问与会话',
          onPress: () => {
            setWidgetFeedback(null);
            void refreshSystemEntries();
            openSettingsSheet('widget');
          },
        },
        {
          id: 'overlay',
          title: '悬浮球 / 桌宠',
          value: floatingPetActive ? '运行中' : overlayAllowed ? '权限已开' : '未开启',
          icon: '◎',
          tone: 'violet',
          hint: '桌面常驻伴侣桌宠与悬浮窗权限管理',
          onPress: () => {
            setPetFeedback(null);
            void refreshSystemEntries();
            openSettingsSheet('pet');
          },
        },
        {
          id: 'workspace',
          title: '多工作区管理',
          value: state.workspaces.length > 0 ? `${state.workspaces.length} 个 · 置顶/分组` : '未报告',
          icon: '区',
          tone: 'blue',
          onPress: () => store.openWorkspace(true, 'diagnostics'),
        },
        {
          id: 'search',
          title: '会话全局搜索',
          value: '全文检索',
          icon: '搜',
          tone: 'slate',
          onPress: () => store.openSearch(true, 'diagnostics'),
        },
      ],
    },
    {
      key: 'diag-engine',
      title: '运行环境与排错诊断',
      rows: [
        {
          id: 'full-engine',
          title: '高级运行环境（诊断）',
          value: hostAvailable ? hostLabel : '不支持',
          icon: '环',
          tone: 'slate',
          warn: host?.engine === 'failed' || host?.bridge === 'failed',
          hint: '按需加载的本地 Python/Linux 模块 · 内存释放、加载策略与日志',
          onPress: () => pushRoute('engine'),
        },
        {
          id: 'auto-approve',
          title: '自动批准命令',
          value: state.autoApproveCommands ? '开' : '关',
          icon: '盾',
          tone: 'amber',
          hint: '默认关；仅影响本地运行环境命令执行',
          onPress: () => store.setAutoApproveCommands(!state.autoApproveCommands),
        },
        {
          id: 'terminal',
          title: '终端控制台',
          value: '只读命令历史',
          icon: '终',
          tone: 'green',
          onPress: () => store.openTerminal(true, 'diagnostics'),
        },
        {
          id: 'host-info',
          title: '运行宿主信息',
          value: state.caps?.host.name ?? '未连接',
          icon: '宿',
          tone: 'slate',
          onPress: () => pushRoute('host'),
        },
        ...(hostAvailable
          ? [
              {
                id: 'clear-runtime-cache',
                title: '清理本地运行环境缓存',
                value: clearingCache
                  ? '清理中…'
                  : runtimeStorage
                    ? runtimeStorage.reclaimableBytes > 1024 * 1024
                      ? `可释放 ${Math.round(runtimeStorage.reclaimableBytes / (1024 * 1024))} MB`
                      : '已保持精简'
                    : '按需释放',
                icon: '清',
                tone: 'blue' as const,
                hint: runtimeStorage
                  ? `当前运行环境共占 ${Math.round(runtimeStorage.totalBytes / (1024 * 1024))} MB；清理保留会话、工作区与个人记忆`
                  : '释放 Python 与重型工具缓存，下次需要时自动重新解压',
                onPress: handleClearRuntimeCache,
              },
            ]
          : []),
        {
          id: 'plugins',
          title: '插件兼容库',
          value: `内核 ${PLUGIN_COMPAT_SNAPSHOT.dsh} · ${PLUGIN_COMPAT_SNAPSHOT.packages} 个包`,
          icon: '插',
          tone: 'amber',
          hint: '内置扩展与手机端兼容参考',
          onPress: () => store.openPlugins(true, 'diagnostics'),
        },
        {
          id: 'lab',
          title: '调试实验室',
          value: 'Web 界面 / 沙盒自检',
          icon: '验',
          tone: 'slate',
          onPress: () => pushRoute('lab'),
        },
        {
          id: 'export',
          title: '导出诊断日志',
          icon: '⇪',
          tone: 'slate',
          hint: '最近 300 行，走系统分享',
          onPress: exportLogs,
        },
      ],
    },
  ];

  const q = query.trim().toLowerCase();
  const searchableGroups = q ? [...allGroups, ...diagnosticsGroups] : allGroups;
  const groups = searchableGroups
    .map((group) => ({
      ...group,
      rows: q
        ? group.rows.filter((row) =>
            `${row.title} ${row.value ?? ''} ${row.hint ?? ''}`.toLowerCase().includes(q),
          )
        : group.rows,
    }))
    .filter((group) => group.rows.length > 0);

  // 二级/三级页走页面栈：支持「设置首页 → 开发者与诊断 → 实验室/宿主/运行环境」逐级返回
  const activeLocalRoute = routeStack[routeStack.length - 1] ?? null;
  const subKey = state.lightSetupOpen
    ? 'light-setup'
    : (activeLocalRoute ?? state.settingsRoute);
  const stackDepth = state.lightSetupOpen
    ? 1
    : routeStack.length > 0
      ? routeStack.length
      : state.settingsRoute
        ? 1
        : 0;
  React.useEffect(() => {
    Keyboard.dismiss();
  }, [subKey]);
  const closeSub = (): void => {
    if (routeStack.length > 0) {
      setRouteStack((prev) => prev.slice(0, -1));
      return;
    }
    store.closeSettingsPage();
  };
  let subScreen: React.ReactNode = null;
  if (subKey === 'light-setup' || subKey === 'light') {
    subScreen = <LightEngineScreen onClose={subKey === 'light-setup' ? () => { store.closeLightSetup(); store.closeSettings(); } : closeSub} />;
  } else if (subKey === 'theme') {
    subScreen = <ThemeScreen onClose={closeSub} />;
  } else if (subKey === 'engine') {
    subScreen = <EngineScreen onClose={closeSub} />;
  } else if (subKey === 'account') {
    subScreen = <AccountScreen onClose={closeSub} />;
  } else if (subKey === 'credentials' || subKey === 'providers') {
    subScreen = <ProvidersScreen onClose={closeSub} />;
  } else if (subKey === 'voice') {
    subScreen = <VoiceSettingsScreen onClose={closeSub} />;
  } else if (subKey === 'host') {
    subScreen = <HostScreen onClose={closeSub} />;
  } else if (subKey === 'lab') {
    subScreen = <LabScreen onClose={closeSub} />;
  } else if (subKey === 'vault') {
    subScreen = <VaultScreen onClose={closeSub} />;
  } else if (subKey === 'storage') {
    subScreen = (
      <StorageScreen
        onClose={() => {
          closeSub();
          void refreshRuntimeStorage();
        }}
      />
    );
  } else if (subKey === 'memory') {
    subScreen = <MemoryScreen onClose={closeSub} />;
  } else if (subKey === 'skills') {
    subScreen = <SkillsScreen onClose={closeSub} />;
  } else if (subKey === 'mcp') {
    subScreen = <McpScreen onClose={closeSub} />;
  } else if (subKey === 'updates') {
    subScreen = <UpdateScreen onClose={closeSub} />;
  } else if (subKey === 'diagnostics') {
    subScreen = (
      <View style={styles.root}>
        <View style={styles.header}>
          <IconButton icon="back" label="返回设置" onPress={closeSub} />
          <Text style={styles.title}>开发者与诊断</Text>
          <View style={{ width: 36 }} />
        </View>
        <ScrollView style={styles.bodyWrap} contentContainerStyle={styles.scroll}>
          {diagnosticsGroups.map((group) => (
            <SettingsGroup key={group.key} title={group.title} rows={group.rows} />
          ))}
        </ScrollView>
      </View>
    );
  }

  const homeScreen = (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={() => store.closeSettings()} />
        <Text style={styles.title}>设置</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.bodyWrap}>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.searchBox}>
            <Text style={styles.searchGlyph}>⌕</Text>
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="搜索设置"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="搜索设置"
            />
            {query.length > 0 ? (
              <Pressable accessibilityRole="button" onPress={() => setQuery('')} hitSlop={8}>
                <Text style={styles.searchClear}>×</Text>
              </Pressable>
            ) : null}
          </View>

          {groups.map((group) => (
            <SettingsGroup key={group.key} title={group.title} rows={group.rows} />
          ))}
          {groups.length === 0 ? <Text style={styles.hint}>没找到匹配的设置项。</Text> : null}

          {Boolean(state.error) ? (
            <Pressable onPress={() => store.clearError()}>
              <Text style={styles.error}>{state.error}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );

  // 所有设置弹层（桌面搜索栏 / 通知提醒 / 悬浮球 / 后台保活）必须挂载在 ScreenStack 之外，
  // 否则在「开发者与诊断」等二级页点击时底层 homeScreen 被冻结，弹窗不会渲染直到退回设置首页才集中弹出。
  const sharedModals = (
    <>
      {notice ? (
        <View style={styles.floatingNotice} pointerEvents="none">
          <Text style={styles.floatingNoticeText}>{notice}</Text>
        </View>
      ) : null}

      <BottomSheet
        visible={widgetGuideOpen}
        onClose={() => setWidgetGuideOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
        <View style={styles.widgetHead}>
          <Text style={styles.widgetHeadTitle}>桌面搜索栏（4×1）</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={() => setWidgetGuideOpen(false)}
            style={styles.widgetClose}
          >
            <BrandIcon name="close" size={16} color={palette.textDim} />
          </Pressable>
        </View>

        <View style={styles.widgetPreviewCard}>
          <View style={styles.widgetPreviewHeadRow}>
            <View style={styles.widgetPreviewBadge}>
              <Text style={styles.widgetPreviewBadgeText}>4 × 1</Text>
            </View>
            <Text style={styles.widgetStatusTag}>
              {entryStatus?.widgetCount ? `已添加 ${entryStatus.widgetCount} 个` : '尚未添加到桌面'}
            </Text>
          </View>
          <View style={styles.widgetMockBar}>
            <View style={styles.widgetMockLogo}>
              <BrandIcon name="sparkles" size={14} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.widgetMockTitle}>问问 Crabstack…</Text>
              <Text style={styles.widgetMockSub}>搜索或输入问题 · 一键直达会话</Text>
            </View>
            <View style={styles.widgetMockPlus}>
              <BrandIcon name="plus" size={14} color={palette.blue} />
            </View>
          </View>
        </View>

        <Text style={styles.widgetGuideText}>
          点击下方「一键添加到桌面」将向系统发起固定小部件请求。部分国产桌面若拦截了弹窗，可按以下方式手动添加：{'\n'}
          1. 在手机桌面双指捏合，或长按桌面空白处{'\n'}
          2. 打开「插件 / 小部件」，找到「Crabstack 搜索（4×1）」{'\n'}
          3. 拖放到桌面即可；若看不到可先去系统设置开启「桌面快捷方式」权限
        </Text>

        {widgetFeedback ? <Text style={styles.sheetFeedback}>{widgetFeedback}</Text> : null}

        <View style={styles.widgetActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => void openShortcutPermissionSettings()}
            style={styles.widgetSecondaryBtn}
          >
            <Text style={styles.widgetSecondaryText}>开启桌面快捷方式权限</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={widgetBusy}
            onPress={() => void handleTryPinWidget()}
            style={[styles.widgetPrimaryBtn, widgetBusy && { opacity: 0.65 }]}
          >
            <Text style={styles.widgetPrimaryText}>
              {widgetBusy ? '正在唤起…' : '一键添加到桌面'}
            </Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={notifyModalOpen}
        onClose={() => setNotifyModalOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
        <View style={styles.widgetHead}>
          <Text style={styles.widgetHeadTitle}>通知提醒设置</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={() => setNotifyModalOpen(false)}
            style={styles.widgetClose}
          >
            <BrandIcon name="close" size={16} color={palette.textDim} />
          </Pressable>
        </View>

        <View style={styles.widgetPreviewCard}>
          <Text style={styles.widgetMockTitle}>已接入 3 类原生系统通知</Text>
          <Text style={styles.widgetGuideText}>
            • 任务完成提醒：后台生成结束或出错时推送结果摘要{'\n'}
            • 待确认与提问提醒：本地运行环境需要批准命令或回答问题时立即通知{'\n'}
            • 后台保活进度条：开启后台持续运行后显示实时生成进度
          </Text>
        </View>

        {notifyFeedback ? <Text style={styles.sheetFeedback}>{notifyFeedback}</Text> : null}

        <View style={styles.widgetActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => void handleRequestNotifyPermission()}
            style={styles.widgetSecondaryBtn}
          >
            <Text style={styles.widgetSecondaryText}>申请通知权限</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setNotifyModalOpen(false);
              void openAppSettings();
            }}
            style={styles.widgetPrimaryBtn}
          >
            <Text style={styles.widgetPrimaryText}>前往系统通知设置</Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={petModalOpen}
        onClose={() => setPetModalOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
        <View style={styles.widgetHead}>
          <Text style={styles.widgetHeadTitle}>悬浮球 / 桌宠</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={() => setPetModalOpen(false)}
            style={styles.widgetClose}
          >
            <BrandIcon name="close" size={16} color={palette.textDim} />
          </Pressable>
        </View>

        <View style={styles.widgetPreviewCard}>
          <Text style={styles.widgetMockTitle}>
            桌面悬浮桌宠：{floatingPetActive ? '运行中' : '未开启'} · 悬浮窗权限：
            {overlayAllowed ? '已授予' : '未授权'}
          </Text>
          <Text style={styles.widgetGuideText}>
            开启桌面悬浮桌宠后，切到手机桌面或其他 App 时也能随时看到任务状态并一键唤回对话。
            {'\n'}
            应用内右下角也常驻有伴侣宠物（点击可切换形象、查看任务进度与快速开关悬浮窗）。
          </Text>
        </View>

        {petFeedback ? <Text style={styles.sheetFeedback}>{petFeedback}</Text> : null}

        <View style={styles.widgetActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => void requestOverlayPermission()}
            style={styles.widgetSecondaryBtn}
          >
            <Text style={styles.widgetSecondaryText}>悬浮窗权限设置</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={petBusy}
            onPress={() => void handleToggleFloatingPet()}
            style={[styles.widgetPrimaryBtn, petBusy && { opacity: 0.65 }]}
          >
            <Text style={styles.widgetPrimaryText}>
              {petBusy
                ? '处理中…'
                : floatingPetActive
                  ? '关闭桌面悬浮桌宠'
                  : overlayAllowed
                    ? '开启桌面悬浮桌宠'
                    : '去授权并开启'}
            </Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={keepaliveModalOpen}
        onClose={() => setKeepaliveModalOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
        {(() => {
          const healthSummary = buildBackgroundHealthSummary(state.backgroundKeepalive, bgHealth);
          const handleChecklistPress = async (id: 'notifications' | 'battery' | 'oem'): Promise<void> => {
            store.setBackgroundKeepalive(true);
            if (id === 'notifications') {
              const granted = await ensureNotificationPermission();
              if (!granted) {
                await openHostNotificationSettings();
              }
              void refreshSystemEntries();
              return;
            }
            if (id === 'battery') {
              await openHostBatterySettings();
              return;
            }
            await openHostOemBackgroundSettings();
          };
          return (
            <>
              <View style={styles.widgetHead}>
                <Text style={styles.widgetHeadTitle}>后台持续运行（不中断）</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭"
                  onPress={() => setKeepaliveModalOpen(false)}
                  style={styles.widgetClose}
                >
                  <BrandIcon name="close" size={16} color={palette.textDim} />
                </Pressable>
              </View>

              <View style={styles.widgetPreviewCard}>
                <Text style={styles.widgetMockTitle}>
                  应用开关：{state.backgroundKeepalive ? '已开启' : '未开启'} · 体检状态：{healthSummary.badge}
                </Text>
                <Text style={styles.widgetGuideText}>
                  零远端服务器、零静音/定位耗电：通过即时前台服务通知、WakeLock/Wi-Fi 锁与 OkHttp 心跳防断流。按下面 3 步完成系统放行后，切后台或锁屏也能稳稳跑完。
                </Text>
              </View>

              <View style={{ gap: 8 }}>
                {healthSummary.items.map((item) => (
                  <View key={item.id} style={styles.keepaliveRow}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.keepaliveRowTitle}>{item.title}</Text>
                      <Text style={styles.keepaliveRowDetail}>{item.detail}</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handleChecklistPress(item.id)}
                      style={({ pressed }) => [
                        styles.keepaliveActionBtn,
                        item.status === 'ok' && styles.keepaliveActionBtnOk,
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.keepaliveActionText,
                          item.status === 'ok' && styles.keepaliveActionTextOk,
                        ]}
                      >
                        {item.actionLabel}
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </View>

              <View style={styles.widgetActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    store.setBackgroundKeepalive(!state.backgroundKeepalive);
                  }}
                  style={styles.widgetSecondaryBtn}
                >
                  <Text style={styles.widgetSecondaryText}>
                    {state.backgroundKeepalive ? '关闭应用内保活' : '开启应用内保活'}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    store.setBackgroundKeepalive(true);
                    void openHostOemBackgroundSettings();
                  }}
                  style={styles.widgetPrimaryBtn}
                >
                  <Text style={styles.widgetPrimaryText}>{healthSummary.guide.buttonLabel}</Text>
                </Pressable>
              </View>
            </>
          );
        })()}
      </BottomSheet>
    </>
  );

  return (
    <View style={{ flex: 1 }}>
      <ScreenStack screenKey={subKey ?? 'settings-home'} depth={stackDepth}>
        {subKey ? subScreen : homeScreen}
      </ScreenStack>
      {sharedModals}
    </View>
  );
}

const createStyles = ({ palette: c, resolved }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: resolved === 'seaside' ? 'transparent' : c.bg, paddingTop: topInset },
    bodyWrap: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    scroll: { padding: space.lg, gap: 12, paddingBottom: space.xxl },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      height: 40,
      paddingHorizontal: 14,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    searchGlyph: { color: c.textFaint, fontSize: 15 },
    searchInput: { flex: 1, color: c.text, fontSize: 13, paddingVertical: 0 },
    searchClear: { color: c.textFaint, fontSize: 16, paddingHorizontal: 2 },
    notice: { color: c.textDim, fontSize: 12, lineHeight: 17, paddingHorizontal: space.xs },
    floatingNotice: {
      position: 'absolute',
      left: space.lg,
      right: space.lg,
      bottom: space.xl,
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingHorizontal: 14,
      paddingVertical: 10,
      shadowColor: '#000',
      shadowOpacity: 0.14,
      shadowRadius: 10,
      elevation: 4,
    },
    floatingNoticeText: { color: c.text, fontSize: 12.5, lineHeight: 18, textAlign: 'center' },
    widgetPreviewHeadRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    widgetStatusTag: { color: c.textFaint, fontSize: 11.5, fontWeight: '500' },
    sheetFeedback: {
      color: c.blue,
      fontSize: 12,
      lineHeight: 18,
      backgroundColor: c.blueSoft,
      borderRadius: radius.md,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    error: { color: c.danger, fontSize: 12, paddingHorizontal: space.xs },
    widgetSheet: { gap: 12 },
    widgetHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    widgetHeadTitle: { color: c.text, fontSize: 15, fontWeight: '700' },
    widgetClose: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    widgetPreviewCard: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: 12,
      gap: 8,
    },
    widgetPreviewBadge: {
      alignSelf: 'flex-start',
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    widgetPreviewBadgeText: { color: c.blue, fontSize: 10.5, fontWeight: '700' },
    widgetMockBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: c.glassStrong,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    widgetMockLogo: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.blue,
      alignItems: 'center',
      justifyContent: 'center',
    },
    widgetMockTitle: { color: c.text, fontSize: 12.5, fontWeight: '600' },
    widgetMockSub: { color: c.textFaint, fontSize: 10.5 },
    widgetMockPlus: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    widgetGuideText: { color: c.textDim, fontSize: 12, lineHeight: 19 },
    widgetActions: { flexDirection: 'row', gap: 10, marginTop: 2 },
    widgetSecondaryBtn: {
      flex: 1,
      paddingVertical: 11,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
    },
    widgetSecondaryText: { color: c.text, fontSize: 13, fontWeight: '600' },
    widgetPrimaryBtn: {
      flex: 1,
      paddingVertical: 11,
      borderRadius: radius.md,
      backgroundColor: c.blue,
      alignItems: 'center',
    },
    widgetPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
    keepaliveRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    keepaliveRowTitle: { color: c.text, fontSize: 13, fontWeight: '600' },
    keepaliveRowDetail: { color: c.textDim, fontSize: 11.5, lineHeight: 16.5 },
    keepaliveActionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    keepaliveActionBtnOk: {
      backgroundColor: c.glassStrong,
    },
    keepaliveActionText: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
    keepaliveActionTextOk: { color: c.ok },
  });
