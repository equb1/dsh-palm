import React from 'react';
import { AppState, BackHandler, Linking, Platform, StatusBar, StyleSheet, View } from 'react-native';

import { ChatScreen } from './src/ui/ChatScreen';
import { ConnectScreen } from './src/ui/ConnectScreen';
import { HomeScreen } from './src/ui/HomeScreen';
import { LaunchOverlay } from './src/ui/LaunchOverlay';
import { SettingsScreen } from './src/ui/SettingsScreen';
import { FilesScreen } from './src/ui/FilesScreen';
import { SearchScreen } from './src/ui/SearchScreen';
import { WorkspaceScreen } from './src/ui/WorkspaceScreen';
import { TerminalScreen } from './src/ui/TerminalScreen';
import { PluginsScreen } from './src/ui/PluginsScreen';
import { ScreenStack } from './src/ui/components/ScreenStack';
import {
  TopNoticeBanner,
  ThemeBackdrop,
  InAppBrowserModal,
  InAppHtmlModal,
  AccountAuthModal,
  McpOAuthModal,
  WebViewSearchBridge,
  PopoverOverlayProvider,
} from './src/ui/components';
import { GlobalUpdateModalHost } from './src/ui/components/GlobalUpdateModalHost';
import { GlobalDialogHost } from './src/ui/components/GlobalDialogHost';
import { InAppFileViewerHost } from './src/ui/components/InAppFileViewerHost';
import { store, useStoreSelector } from './src/ui/useStore';
import { ThemeProvider, useTheme, useThemedStyles, type Theme } from './src/ui/theme';
import { hostAvailable, onScreenshotCaptured, setFloatingPetVisible } from './src/lib/host';
import { parseDeepLink } from './src/lib/lightLink';
import { parseWebSessionDeepLink } from './src/lib/webFrontend';
import type { AppState as DshAppState } from './src/state/store';

interface AppShellSlice {
  view: DshAppState['view'];
  connectModalOpen: boolean;
  hasDetail: boolean;
  hasCaps: boolean;
  inAppBrowserOpen: boolean;
  htmlPreviewOpen: boolean;
  startingProot: boolean;
}

function selectAppShellSlice(state: DshAppState): AppShellSlice {
  return {
    view: state.view,
    connectModalOpen: state.connectModalOpen,
    hasDetail: state.detail !== null,
    hasCaps: state.caps !== null,
    inAppBrowserOpen: Boolean(state.inAppBrowserUrl),
    htmlPreviewOpen: state.htmlPreview !== null,
    startingProot: state.engine.mode === 'starting-proot',
  };
}

function appShellSliceEqual(a: AppShellSlice, b: AppShellSlice): boolean {
  return (
    a.view === b.view &&
    a.connectModalOpen === b.connectModalOpen &&
    a.hasDetail === b.hasDetail &&
    a.hasCaps === b.hasCaps &&
    a.inAppBrowserOpen === b.inAppBrowserOpen &&
    a.htmlPreviewOpen === b.htmlPreviewOpen &&
    a.startingProot === b.startingProot
  );
}

export default function App(): React.ReactElement {
  const themeMode = useStoreSelector((s) => s.themeMode);
  return (
    <ThemeProvider mode={themeMode}>
      <AppShell />
    </ThemeProvider>
  );
}

function AppShell(): React.ReactElement {
  const shell = useStoreSelector(selectAppShellSlice, appShellSliceEqual);
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);

  // web 上把浏览器 color-scheme 和页面底色跟着主题走
  React.useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.documentElement.style.colorScheme = theme.resolved;
    document.body.style.backgroundColor = theme.palette.webOuter;
  }, [theme.resolved, theme.palette.webOuter]);

  // 冷启动：恢复本地缓存 → 连轻引擎（冷启动到可输入 <1s，proot 不自动连接）
  const autoStarted = React.useRef(false);
  React.useEffect(() => {
    if (autoStarted.current) return;
    autoStarted.current = true;
    void store.engineStart().catch(() => undefined);
  }, []);

  // dshpalm://pair?url=ws://192.168.1.7:8788/ws&code=246810 —— 扫码/外部唤起走这里
  // 冷启动及每次回到前台时：读系统分享内容 & 检查通知点击跳转
  React.useEffect(() => {
    void store.consumeShare();
    void store.checkNotificationNavigation();
    const unsubScreenshot = onScreenshotCaptured((shot) => {
      store.noteScreenshotCaptured(shot);
    });
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void setFloatingPetVisible(false);
        void store.consumeShare();
        void store.checkNotificationNavigation();
        void store.onAppForeground().catch(() => undefined);
      } else if (next === 'background') {
        void setFloatingPetVisible(true);
        // 后台期间无法点审批：完整引擎的活跃回合先自动放行 danger-full-access
        void store.onAppBackground().catch(() => undefined);
      }
    });
    return () => {
      unsubScreenshot();
      sub.remove();
    };
  }, []);

  React.useEffect(() => {
    const handle = (url: string | null): void => {
      if (url?.includes('source=widget') || url?.includes('source=shortcut') || url?.includes('source=pet_float')) {
        void store.handleWidgetDeepLink(url);
        return;
      }
      // dshpalm://session?id=…&engine=full —— WebView / 外部把官方会话带回 RN（M2.1）
      const webSession = parseWebSessionDeepLink(url);
      if (webSession) {
        void store.openSessionFromWebView(webSession.sessionId, webSession.engine);
        return;
      }
      const link = parseDeepLink(url);
      if (!link) return;
      if (link.kind === 'pair') {
        // dshpalm://pair?url=ws://192.168.1.7:8788/ws&code=246810
        if (link.url) store.setUrl(link.url);
        if (link.code) store.setPairCode(link.code);
        if (link.url) void store.connect(link.url);
        return;
      }
      // dshpalm://light?base=…&model=…&key=… —— 扫码/粘贴切换本机模型渠道
      void store.connectLight(link.setup).then(() => {
        store.closeSession();
        store.closeSettings();
        store.closeLightSetup();
      });
    };
    void Linking.getInitialURL()
      .then((url) => handle(url ?? null))
      .catch(() => undefined);
    const sub = Linking.addEventListener('url', (event) => handle(event.url));
    return () => sub.remove();
  }, []);

  React.useEffect(() => {
    const onBackPress = (): boolean => {
      // 0. 内置网页 / HTML 预览：优先关闭
      if (shell.inAppBrowserOpen) {
        store.closeInAppBrowser();
        return true;
      }
      if (shell.htmlPreviewOpen) {
        store.closeHtmlPreview();
        return true;
      }
      // 1. 如果在设置页，返回首页
      if (shell.view === 'settings') {
        store.closeSettings();
        return true;
      }
      // 1b. 文件页：返回设置或首页
      if (shell.view === 'files') {
        store.closeFiles();
        return true;
      }
      // 1d. 搜索页：返回首页
      if (shell.view === 'search') {
        store.closeSearch();
        return true;
      }
      // 1e. 工作区页：返回首页
      if (shell.view === 'workspace') {
        store.closeWorkspace();
        return true;
      }
      // 1f. 终端页：返回首页
      if (shell.view === 'terminal') {
        store.closeTerminal();
        return true;
      }
      // 1g. 插件兼容页：返回首页
      if (shell.view === 'plugins') {
        store.closePlugins();
        return true;
      }
      // 2. 如果打开了连接面板，关闭连接面板返回首页
      if (shell.connectModalOpen) {
        store.closeConnectModal();
        return true;
      }
      // 3. 如果在会话详情页，返回会话列表（首页）
      if (shell.hasDetail) {
        store.closeSession();
        return true;
      }
      // 4. 在首页时，交由系统默认退出 App
      return false;
    };

    const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
    return () => sub.remove();
  }, [
    shell.view,
    shell.connectModalOpen,
    shell.hasDetail,
    shell.inAppBrowserOpen,
    shell.htmlPreviewOpen,
  ]);

  const screen =
    shell.view === 'plugins' ? (
      <PluginsScreen />
    ) : shell.view === 'terminal' ? (
      <TerminalScreen />
    ) : shell.view === 'workspace' ? (
      <WorkspaceScreen />
    ) : shell.view === 'search' ? (
      <SearchScreen />
    ) : shell.view === 'files' ? (
      <FilesScreen />
    ) : shell.view === 'settings' ? (
      <SettingsScreen />
    ) : shell.connectModalOpen || (!hostAvailable && !shell.hasCaps) ? (
      <ConnectScreen />
    ) : shell.hasDetail ? (
      <ChatScreen />
    ) : (
      <HomeScreen />
    );

  // web 上收成一列手机宽度，两边留黑，看起来才像手机
  // 详情页只占栈里的一层：在聊天页里换会话不重复 push（否则越切越深）；
  // 从聊天页跳往设置 / MCP / 技能 / 文件等独立视图时必须生成独立 screenKey，走正常压栈动画，避免原地强拆 ChatScreen 与正在退场的 BottomSheet 造成闪烁。
  const screenKey =
    shell.view === 'main' && shell.hasDetail && !shell.connectModalOpen
      ? 'main:detail'
      : `${shell.view}:${shell.connectModalOpen ? 'connect' : ''}`;
  const screenDepth =
    shell.view === 'main'
      ? shell.hasDetail && !shell.connectModalOpen
        ? 1
        : 0
      : shell.hasDetail
        ? 2
        : 1;
  const shown = (
    <ScreenStack screenKey={screenKey} depth={screenDepth}>
      {screen}
    </ScreenStack>
  );

  const statusBar = <StatusBar barStyle={theme.isDark ? 'light-content' : 'dark-content'} />;

  if (Platform.OS === 'web') {
    return (
      <View style={styles.webOuter}>
        {statusBar}
        <View style={styles.webFrame}>
          <PopoverOverlayProvider>
            <ThemeBackdrop />
            {shown}
            <TopNoticeBanner />
            <GlobalDialogHost />
            <InAppFileViewerHost />
            {hostAvailable ? (
              <LaunchOverlay active={shell.startingProot && !shell.hasDetail} />
            ) : null}
          </PopoverOverlayProvider>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <PopoverOverlayProvider>
        {statusBar}
        <ThemeBackdrop />
        {shown}
        <TopNoticeBanner />
        <InAppBrowserModal />
        <InAppHtmlModal />
        <AccountAuthModal />
        <McpOAuthModal />
        <GlobalUpdateModalHost />
        <GlobalDialogHost />
        <InAppFileViewerHost />
        <WebViewSearchBridge />
        {hostAvailable ? (
          <LaunchOverlay active={shell.startingProot && !shell.hasDetail} />
        ) : null}
      </PopoverOverlayProvider>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.palette.bg },
    webOuter: {
      flex: 1,
      backgroundColor: theme.palette.webOuter,
      alignItems: 'center',
      justifyContent: 'center',
    },
    webFrame: {
      width: 430,
      maxWidth: '100%',
      height: '100%',
      maxHeight: 932,
      backgroundColor: theme.palette.bg,
      overflow: 'hidden',
    },
  });
