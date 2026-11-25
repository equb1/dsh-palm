import React from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { store, useStore } from './useStore';
import { IconButton } from './parts';
import { BottomSheet, BrandIcon } from './components';
import { SmoothKeyboardAvoid } from './SmoothKeyboardAvoid';
import { radius, space, THEME_LABELS, topInset, useTheme, useThemedStyles, type Theme } from './theme';
import {
  hostAvailable,
  hostBatteryWhitelisted,
  hostLogs,
  openAppSettings,
  openHostBatterySettings,
  requestAddTile,
  requestPinShortcut,
  requestPinWidget,
  systemEntryStatus,
} from '../lib/host';
import { modelReadiness } from '../lib/readiness';
import { updateRuntimeInfo } from '../lib/updates';
import { EngineScreen } from './EngineScreen';
import { LightEngineScreen } from './LightEngineScreen';
import { AccountScreen } from './settings/AccountScreen';
import { VaultScreen } from './settings/VaultScreen';
import { CredentialsScreen } from './settings/CredentialsScreen';
import { HostScreen } from './settings/HostScreen';
import { LabScreen } from './settings/LabScreen';
import { ProvidersScreen } from './settings/ProvidersScreen';
import { ThemeScreen } from './settings/ThemeScreen';
import { UpdateScreen } from './settings/UpdateScreen';
import { SettingsGroup, type SettingsRow } from './settings/SettingsTile';
import { ScreenStack } from './components/ScreenStack';

/** U4：设置首页只做导航；每行点进独立二级页 */
type SettingsRoute =
  | 'account'
  | 'credentials'
  | 'providers'
  | 'host'
  | 'lab'
  | 'engine'
  | 'light'
  | 'vault'
  | 'theme'
  | 'updates';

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
  const [keepaliveModalOpen, setKeepaliveModalOpen] = React.useState(false);
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  /** null = 问不到（非 Android / 老系统） */
  const [batteryOk, setBatteryOk] = React.useState<boolean | null>(null);
  const [route, setRoute] = React.useState<SettingsRoute | null>(null);
  /** U4：设置首页搜索 */
  const [query, setQuery] = React.useState('');
  const [notice, setNotice] = React.useState<string | null>(null);
  const [entryStatus, setEntryStatus] = React.useState<{
    widgetCount: number;
    overlayAllowed: boolean;
    floatingPetActive?: boolean;
  } | null>(null);

  React.useEffect(() => {
    void systemEntryStatus().then(setEntryStatus).catch(() => undefined);
  }, []);

  // 本机引擎状态：进设置页就每 2 秒拉一次（首页 tile 的右值要准）
  const host = state.host;
  const hostReady = host?.engine === 'ready' && host?.bridge === 'ready';
  const hostStarting = host?.engine === 'starting';
  const hostLabel = !hostAvailable
    ? '不支持'
    : hostReady
      ? '运行中'
      : host?.engine === 'failed' || host?.bridge === 'failed'
        ? '出错'
        : hostStarting
          ? host && (host.progress ?? 0) > 0
            ? `启动中 ${host.progress}%`
            : '启动中'
          : '已停止';

  React.useEffect(() => {
    if (!hostAvailable) return;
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

  // 二级页打开时接管安卓返回键：先回设置首页，而不是整页关掉设置
  React.useEffect(() => {
    if (!route && !state.settingsRoute && !state.lightSetupOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setRoute(null);
      store.closeSettingsPage();
      return true;
    });
    return () => sub.remove();
  }, [route, state.settingsRoute, state.lightSetupOpen]);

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
  const allGroups: Array<{ key: string; title: string; rows: SettingsRow[] }> = [
    {
      key: 'workspace',
      title: '工作区',
      rows: [
        {
          id: 'files',
          title: '文件管理',
          value: '浏览 /workspace',
          icon: '文',
          tone: 'violet',
          onPress: () => store.openFiles(true),
        },
        {
          id: 'workspace',
          title: '工作区管理',
          value: state.workspaces.length > 0 ? `${state.workspaces.length} 个 · 置顶/分组` : '宿主未报告',
          icon: '区',
          tone: 'blue',
          onPress: () => store.openWorkspace(true),
        },
        {
          id: 'terminal',
          title: '终端控制台',
          value: '只读命令历史',
          icon: '终',
          tone: 'green',
          onPress: () => store.openTerminal(true),
        },
        {
          id: 'search',
          title: '会话全局搜索',
          value: '全文检索',
          icon: '搜',
          tone: 'slate',
          onPress: () => store.openSearch(true),
        },
        {
          id: 'plugins',
          title: '插件市场',
          value: '305 个扩展包',
          icon: '插',
          tone: 'amber',
          onPress: () => store.openPlugins(true),
        },
      ],
    },
    {
      key: 'extensions',
      title: '扩展',
      rows: [
        {
          id: 'remote-pc-host',
          title: '连接电脑主机',
          value: '局域网配对',
          icon: '脑',
          tone: 'blue',
          onPress: () => store.openConnectModal(),
        },
        {
          id: 'widget',
          title: '桌面搜索栏 (4×1)',
          value: entryStatus?.widgetCount ? `已添加 (${entryStatus.widgetCount})` : '添加',
          icon: '▦',
          tone: 'amber',
          onPress: () => {
            const before = entryStatus?.widgetCount ?? 0;
            // 监听从系统桌面/权限弹窗返回前台时刷新小组件计数
            let handled = false;
            const sub = AppState.addEventListener('change', (next) => {
              if (next !== 'active' || handled) return;
              handled = true;
              sub.remove();
              void systemEntryStatus()
                .then((st) => {
                  if (!st) return;
                  setEntryStatus(st);
                  if ((st.widgetCount ?? 0) > before) {
                    flash('已添加到桌面');
                  }
                })
                .catch(() => undefined);
            });
            setTimeout(() => {
              const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3500));
              void Promise.race([requestPinWidget(), timeout])
                .then(async (ok) => {
                  if (!ok) {
                    if (!handled) {
                      handled = true;
                      sub.remove();
                    }
                    setWidgetGuideOpen(true);
                    return;
                  }
                  // 某些桌面会延迟写入 widgetCount，做一次温和兜底刷新（不再弹抢焦点的 Alert）
                  await new Promise((resolve) => setTimeout(resolve, 1800));
                  const next = await systemEntryStatus().catch(() => null);
                  if (next) {
                    setEntryStatus(next);
                    if ((next.widgetCount ?? before) > before) {
                      flash('桌面搜索栏已添加');
                    }
                  }
                })
                .catch(() => {
                  if (!handled) {
                    handled = true;
                    sub.remove();
                  }
                  setWidgetGuideOpen(true);
                });
            }, 180);
          },
        },
        {
          id: 'tile',
          title: '快捷设置磁贴',
          value: '添加',
          icon: '◈',
          tone: 'amber',
          onPress: () => {
            void requestAddTile().then((ok) => {
              Alert.alert(
                '快捷设置磁贴',
                ok
                  ? '已将「Crabstack」添加到顶部快捷设置栏！下拉手机状态栏即可快速打开。'
                  : '当前系统版本或定制 ROM 需手动开启：下拉手机通知栏 -> 点击右上角「编辑/笔」图标 -> 将「Crabstack」磁贴拖动到常用区即可。',
                [{ text: '知道了' }],
              );
            });
          },
        },
        {
          id: 'overlay',
          title: '悬浮球 / 桌宠',
          value: entryStatus?.floatingPetActive
            ? '运行中'
            : entryStatus?.overlayAllowed
              ? '权限已开'
              : '未开启',
          icon: '◎',
          tone: 'slate',
          onPress: () => flash('桌宠/悬浮球在首页右下角「伴侣宠物」里开启；需要系统悬浮窗权限。'),
        },
      ],
    },
    {
      key: 'account-data',
      title: '账号数据',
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
          onPress: () => setRoute('account'),
        },
        {
          id: 'key',
          title: 'API Key（备选）',
          value: state.credentials.DEEPSEEK_API_KEY?.configured === true ? '已配置' : '未配置',
          icon: '钥',
          tone: 'blue',
          onPress: () => setRoute('credentials'),
        },
        {
          id: 'providers',
          title: '模型提供商',
          value: `${providerCount} 个`,
          icon: '模',
          tone: 'blue',
          hint: lightModel !== '未配置' ? `当前 ${lightModel}` : undefined,
          onPress: () => setRoute('providers'),
        },
        {
          id: 'vault',
          title: '会话备份与互通',
          value: 'SAF 增量镜像 · 卸载防丢',
          icon: '盒',
          tone: 'green',
          onPress: () => setRoute('vault'),
        },
      ],
    },
    {
      key: 'engine-system',
      title: '引擎系统',
      rows: [
        {
          id: 'light-engine',
          title: '快速模式渠道',
          value: lightModel,
          icon: '快',
          tone: 'green',
          onPress: () => setRoute('light'),
        },
        {
          id: 'full-engine',
          title: '完整模式',
          value: hostAvailable ? hostLabel : '不支持',
          icon: '全',
          tone: 'green',
          warn: host?.engine === 'failed' || host?.bridge === 'failed',
          onPress: () => setRoute('engine'),
        },
        {
          id: 'engine',
          title: '本机引擎',
          value: hostLabel,
          icon: '引',
          tone: 'slate',
          onPress: () => setRoute('engine'),
        },
        {
          id: 'host-info',
          title: '宿主',
          value: state.caps?.host.name ?? '未连接',
          icon: '宿',
          tone: 'slate',
          onPress: () => setRoute('host'),
        },
        {
          id: 'lab',
          title: '实验室',
          value: '3 个入口',
          icon: '验',
          tone: 'slate',
          onPress: () => setRoute('lab'),
        },
        {
          id: 'notify',
          title: '通知',
          value: '系统管理',
          icon: '铃',
          tone: 'amber',
          onPress: () => flash('通知权限由系统管理；会话完成/审批提醒已接原生通知。'),
        },
        {
          id: 'battery',
          title: '后台持续运行（不中断）',
          value: !state.backgroundKeepalive
            ? '未开启'
            : batteryOk === true
              ? '已开启 · 已放行'
              : batteryOk === false
                ? '已开启 · 需放行白名单'
                : '已开启',
          icon: '电',
          tone: 'amber',
          warn: state.backgroundKeepalive && batteryOk === false,
          hint: '切后台或息屏时持续接收输出，点击确认并前往系统设置',
          onPress: () => setKeepaliveModalOpen(true),
        },
        {
          id: 'auto-approve',
          title: '自动批准命令',
          value: state.autoApproveCommands ? '开' : '关',
          icon: '盾',
          tone: 'amber',
          hint: '默认关；只影响本机完整模式',
          onPress: () => store.setAutoApproveCommands(!state.autoApproveCommands),
        },
      ],
    },
    {
      key: 'appearance-about',
      title: '外观关于',
      rows: [
        {
          id: 'theme',
          title: '主题',
          value: THEME_LABELS[state.themeMode] ?? '跟随系统',
          icon: '◐',
          tone: 'violet',
          onPress: () => setRoute('theme'),
        },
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
          id: 'version',
          title: '版本与更新',
          value: versionLabel,
          icon: 'v',
          tone: 'slate',
          hint: '检查并安装热更新',
          onPress: () => setRoute('updates'),
        },
        {
          id: 'export',
          title: '导出宿主日志',
          icon: '⇪',
          tone: 'slate',
          hint: '最近 300 行，走系统分享',
          onPress: exportLogs,
        },
      ],
    },
  ];

  const q = query.trim().toLowerCase();
  const groups = allGroups
    .map((group) => ({
      ...group,
      rows: q
        ? group.rows.filter((row) =>
            `${row.title} ${row.value ?? ''} ${row.hint ?? ''}`.toLowerCase().includes(q),
          )
        : group.rows,
    }))
    .filter((group) => group.rows.length > 0);

  // 二级页也走页面栈：设置首页保留挂载/滚动位置，二级页从右侧推入。
  const subKey = state.lightSetupOpen ? 'light-setup' : (state.settingsRoute ?? route);
  const closeSub = (): void => {
    setRoute(null);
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
  } else if (subKey === 'credentials') {
    subScreen = <CredentialsScreen onClose={closeSub} />;
  } else if (subKey === 'providers') {
    subScreen = <ProvidersScreen onClose={closeSub} />;
  } else if (subKey === 'host') {
    subScreen = <HostScreen onClose={closeSub} />;
  } else if (subKey === 'lab') {
    subScreen = <LabScreen onClose={closeSub} />;
  } else if (subKey === 'vault') {
    subScreen = <VaultScreen onClose={closeSub} />;
  } else if (subKey === 'updates') {
    subScreen = <UpdateScreen onClose={closeSub} />;
  }

  const homeScreen = (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={() => store.closeSettings()} />
        <Text style={styles.title}>设置</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.bodyWrap}>
        <ScrollView contentContainerStyle={styles.scroll}>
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

          {notice ? <Text style={styles.notice}>{notice}</Text> : null}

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

      <BottomSheet
        visible={widgetGuideOpen}
        onClose={() => setWidgetGuideOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
        <View style={styles.widgetHead}>
          <Text style={styles.widgetHeadTitle}>添加桌面搜索栏（4×1）</Text>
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
          <View style={styles.widgetPreviewBadge}>
            <Text style={styles.widgetPreviewBadgeText}>4 × 1</Text>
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
          当前系统桌面拦截了应用内一键创建。你可以按以下步骤手动添加到桌面：{'\n'}
          1. 在手机桌面双指捏合，或长按桌面空白处{'\n'}
          2. 打开「插件 / 小部件」，找到「Crabstack 搜索（4×1）」{'\n'}
          3. 拖放到桌面即可使用；若找不到可先在系统权限中开启「桌面快捷方式」
        </Text>

        <View style={styles.widgetActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setWidgetGuideOpen(false);
              void openAppSettings();
            }}
            style={styles.widgetSecondaryBtn}
          >
            <Text style={styles.widgetSecondaryText}>去系统设置检查权限</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setWidgetGuideOpen(false)}
            style={styles.widgetPrimaryBtn}
          >
            <Text style={styles.widgetPrimaryText}>知道了</Text>
          </Pressable>
        </View>
      </BottomSheet>

      <BottomSheet
        visible={keepaliveModalOpen}
        onClose={() => setKeepaliveModalOpen(false)}
        sheetStyle={styles.widgetSheet}
      >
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
            应用开关：{state.backgroundKeepalive ? '已开启' : '未开启'} · 系统白名单：
            {batteryOk === true ? '已放行' : batteryOk === false ? '受限制（建议放行）' : '未知'}
          </Text>
          <Text style={styles.widgetGuideText}>
            开启后，发出消息瞬间将启动前台保活通知与原生后台网络流，防止切后台或锁屏后输出被系统冻结切断。
            {'\n'}
            国产系统可能仍会在息屏数分钟后强杀后台，建议在接下来的系统设置页中将 Crabstack 设为「不限制 / 允许后台运行」。
          </Text>
        </View>

        <View style={styles.widgetActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              store.setBackgroundKeepalive(!state.backgroundKeepalive);
              setKeepaliveModalOpen(false);
            }}
            style={styles.widgetSecondaryBtn}
          >
            <Text style={styles.widgetSecondaryText}>
              {state.backgroundKeepalive ? '关闭后台持续运行' : '仅开启应用内保活'}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              store.setBackgroundKeepalive(true);
              setKeepaliveModalOpen(false);
              void openHostBatterySettings();
            }}
            style={styles.widgetPrimaryBtn}
          >
            <Text style={styles.widgetPrimaryText}>
              {state.backgroundKeepalive ? '去系统设置放行' : '开启并前往系统设置'}
            </Text>
          </Pressable>
        </View>
      </BottomSheet>
    </View>
  );

  return (
    <ScreenStack screenKey={subKey ?? 'settings-home'} depth={subKey ? 1 : 0}>
      {subKey ? subScreen : homeScreen}
    </ScreenStack>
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
  });
