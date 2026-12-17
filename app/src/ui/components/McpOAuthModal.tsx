import React from 'react';
import {
  ActivityIndicator,
  AppState,
  Clipboard,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import {
  isTencentDocsMcpUrl,
  pollTencentDocsToken,
  shouldOpenExternalAuthScheme,
} from '../../lib/mcpOAuthCore';
import { hapticTap } from '../../lib/haptics';
import { showToast } from '../../lib/uiDialog';
import { AnimatedModal } from './AnimatedModal';
import { Btn, IconButton } from '../parts';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import { store, useStore } from '../useStore';
import { BrandIcon } from './BrandIcon';

const MOBILE_BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

/**
 * 远程 MCP 统一一键授权弹窗：
 *  1. `oauth-webview`：标准 MCP OAuth 2.1（RFC 9728 / 8414 / 7591 / PKCE），拦截 loopback 回调自动换取 Token；
 *     支持放行 weixin:// / mqqapi:// 等第三方 App 授权跳转。
 *  2. `tencent-docs-poll`：腾讯文档跨 App 微信/浏览器授权自动轮询回填，切回本 App 即自动拉取 Token 并连接，全程免复制粘贴。
 */
export function McpOAuthModal(): React.ReactElement | null {
  const state = useStore();
  const session = state.mcpOAuth;
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [webLoading, setWebLoading] = React.useState(true);
  const [inlinePollWeb, setInlinePollWeb] = React.useState(false);
  const [pollChecking, setPollChecking] = React.useState(false);
  const [pollHint, setPollHint] = React.useState<string | null>(null);
  const pollBusyRef = React.useRef(false);
  const pollSucceededRef = React.useRef(false);

  const sessionKey = session ? `${session.mode}:${session.serverId}:${session.pollCode ?? session.state ?? ''}` : '';

  React.useEffect(() => {
    setWebLoading(true);
    setInlinePollWeb(false);
    setPollHint(null);
    pollBusyRef.current = false;
    pollSucceededRef.current = false;
  }, [sessionKey]);

  const pollOnce = React.useCallback(
    async (manual = false) => {
      if (!session || session.mode !== 'tencent-docs-poll' || !session.pollCode) return;
      if (session.exchanging || pollBusyRef.current || pollSucceededRef.current) return;
      pollBusyRef.current = true;
      if (manual) setPollChecking(true);
      try {
        const res = await pollTencentDocsToken(session.pollCode);
        if (res.status === 'ready') {
          pollSucceededRef.current = true;
          setPollHint('已检测到授权完成，正在自动同步工具…');
          await store.completeTencentDocsPollToken(res.token);
        } else if (res.status === 'pending') {
          if (manual) {
            setPollHint('尚未检测到授权结果：请先在微信或浏览器中点「确认授权」，完成后切回本页面会自动同步。');
          }
        } else {
          setPollHint(res.message);
        }
      } finally {
        pollBusyRef.current = false;
        if (manual) setPollChecking(false);
      }
    },
    [session],
  );

  // 腾讯文档轮询模式：定时 2.5s 自动检查 + App 从微信/浏览器切回前台立刻检查
  React.useEffect(() => {
    if (!session || session.mode !== 'tencent-docs-poll' || !session.pollCode) return;
    const timer = setInterval(() => {
      void pollOnce(false);
    }, 2500);
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void pollOnce(false);
      }
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [pollOnce, session]);

  const isTencent = session ? isTencentDocsMcpUrl(session.serverUrl) : false;
  const showWebView = session ? session.mode === 'oauth-webview' || inlinePollWeb : false;

  const handleOpenExternalBrowser = async () => {
    if (!session) return;
    hapticTap();
    try {
      await Linking.openURL(session.authorizeUrl);
    } catch {
      showToast('无法拉起外部浏览器，可复制链接在微信中打开', { tone: 'warn' });
    }
  };

  const handleCopyAuthLinkForWeChat = () => {
    if (!session) return;
    hapticTap();
    Clipboard.setString(session.authorizeUrl);
    showToast('已复制授权链接，发到微信点开授权后切回本 App 即可自动同步', {
      tone: 'success',
      durationMs: 3600,
    });
  };

  const handleSwitchToWeChatPoll = () => {
    if (!session) return;
    hapticTap();
    void store.startMcpOAuth({
      serverId: session.serverId,
      serverName: session.serverName,
      serverUrl: session.serverUrl,
      transport: session.transport,
      enableOnSuccess: session.enableOnSuccess,
      preferTencentPoll: true,
    });
  };

  return (
    <AnimatedModal
      visible={Boolean(session)}
      variant="page"
      onRequestClose={() => store.cancelMcpOAuth()}
    >
      {session ? (
      <View style={styles.root}>
        <View style={styles.header}>
          <IconButton icon="back" label="取消授权" onPress={() => store.cancelMcpOAuth()} />
          <View style={styles.headerCenter}>
            <Text style={styles.title} numberOfLines={1}>
              授权 {session.serverName}
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {session.mode === 'tencent-docs-poll'
                ? '切回自动同步 · 免复制 Token'
                : '标准 MCP OAuth 2.1 · 自动回填'}
            </Text>
          </View>
          {session.mode === 'oauth-webview' && isTencent ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleSwitchToWeChatPoll}
              style={styles.headerPill}
            >
              <Text style={styles.headerPillText}>微信同步</Text>
            </Pressable>
          ) : session.mode === 'tencent-docs-poll' && inlinePollWeb ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setInlinePollWeb(false)}
              style={styles.headerPill}
            >
              <Text style={styles.headerPillText}>返回指引</Text>
            </Pressable>
          ) : (
            <View style={{ width: 36 }} />
          )}
        </View>

        {session.error ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{session.error}</Text>
          </View>
        ) : null}

        {showWebView ? (
          <View style={styles.webWrap}>
            <WebView
              source={{ uri: session.authorizeUrl }}
              userAgent={MOBILE_BROWSER_UA}
              style={styles.web}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              setSupportMultipleWindows={false}
              onLoadStart={() => setWebLoading(true)}
              onLoadEnd={() => setWebLoading(false)}
              onShouldStartLoadWithRequest={(req) => {
                if (
                  session.mode === 'oauth-webview' &&
                  session.redirectUri &&
                  req.url.startsWith(session.redirectUri)
                ) {
                  void store.completeMcpOAuthCallback(req.url);
                  return false;
                }
                if (shouldOpenExternalAuthScheme(req.url)) {
                  void Linking.openURL(req.url).catch(() => {
                    showToast('未检测到对应客户端，可切换「微信同步」或使用网页登录', {
                      tone: 'warn',
                    });
                  });
                  return false;
                }
                return true;
              }}
            />
            {webLoading ? (
              <View style={styles.loadingOverlay} pointerEvents="none">
                <ActivityIndicator size="large" color={palette.blue} />
                <Text style={styles.loadingText}>正在打开官方授权页…</Text>
              </View>
            ) : null}
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.pollScroll}>
            <View style={styles.pollCard}>
              <View style={styles.pollIconRow}>
                <View style={styles.pollIconBox}>
                  <BrandIcon name="shield" size={22} color={palette.blue} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={styles.pollTitle}>微信 / 浏览器授权，切回自动连接</Text>
                  <Text style={styles.pollSub}>
                    正在后台自动监听授权结果，无需手动复制粘贴 Token
                  </Text>
                </View>
                <ActivityIndicator size="small" color={palette.blue} />
              </View>

              <View style={styles.pollStepList}>
                <Text style={styles.pollStep}>
                  1. 点击下方「用系统浏览器打开」或「复制链接发到微信打开」，完成微信 / QQ 授权；
                </Text>
                <Text style={styles.pollStep}>
                  2. 授权页由腾讯文档官方托管（目前公开第三方入口使用 OpenClaw 授权页模板，属于正常官方页面）；
                </Text>
                <Text style={styles.pollStep}>
                  3. 点完「确认授权」后直接切回 Crabstack，App 会自动拉取 Token 并同步全部文档工具。
                </Text>
              </View>

              {pollHint ? (
                <View style={styles.hintBanner}>
                  <Text style={styles.hintBannerText}>{pollHint}</Text>
                </View>
              ) : null}

              <View style={styles.pollActions}>
                <Btn
                  label="用手机浏览器打开授权（可直跳微信）"
                  kind="primary"
                  onPress={() => void handleOpenExternalBrowser()}
                />
                <Btn
                  label="复制专属授权链接到微信打开"
                  kind="ghost"
                  onPress={handleCopyAuthLinkForWeChat}
                />
                <View style={styles.pollSubRow}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      hapticTap();
                      setInlinePollWeb(true);
                    }}
                    style={styles.subActionBtn}
                  >
                    <Text style={styles.subActionText}>在应用内网页打开</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={pollChecking}
                    onPress={() => void pollOnce(true)}
                    style={styles.subActionBtn}
                  >
                    <Text style={[styles.subActionText, { color: palette.blue }]}>
                      {pollChecking ? '正在检查…' : '我已授权，立即同步'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </ScrollView>
        )}

        {session.exchanging ? (
          <View style={styles.exchangingOverlay}>
            <View style={styles.exchangingCard}>
              <ActivityIndicator size="large" color={palette.blue} />
              <Text style={styles.exchangingText}>
                {session.statusMessage || '正在完成授权并同步 MCP 工具…'}
              </Text>
            </View>
          </View>
        ) : null}
      </View>
      ) : null}
    </AnimatedModal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.md,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      backgroundColor: c.bgElevated,
    },
    headerCenter: { flex: 1, minWidth: 0, alignItems: 'center' },
    title: { color: c.text, fontSize: 15.5, fontWeight: '700' },
    subtitle: { color: c.textFaint, fontSize: 11, marginTop: 1 },
    headerPill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    headerPillText: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
    errorBanner: {
      backgroundColor: c.dangerSoft,
      paddingHorizontal: space.md,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.danger,
    },
    errorText: { color: c.danger, fontSize: 12.5, lineHeight: 18 },
    webWrap: { flex: 1, position: 'relative' },
    web: { flex: 1, backgroundColor: '#FFFFFF' },
    loadingOverlay: {
      ...StyleSheet.absoluteFill,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      backgroundColor: c.bg,
    },
    loadingText: { color: c.textDim, fontSize: 12.5 },
    pollScroll: { padding: space.md, gap: 14 },
    pollCard: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: 16,
      gap: 14,
    },
    pollIconRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    pollIconBox: {
      width: 42,
      height: 42,
      borderRadius: radius.md,
      backgroundColor: c.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pollTitle: { color: c.text, fontSize: 15.5, fontWeight: '700' },
    pollSub: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    pollStepList: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      padding: 12,
      gap: 8,
    },
    pollStep: { color: c.text, fontSize: 12.5, lineHeight: 18.5 },
    hintBanner: {
      backgroundColor: c.blueSoft,
      borderRadius: radius.md,
      padding: 10,
    },
    hintBannerText: { color: c.blue, fontSize: 12, lineHeight: 17.5 },
    pollActions: { gap: 10 },
    pollSubRow: { flexDirection: 'row', gap: 8 },
    subActionBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    subActionText: { color: c.text, fontSize: 12.5, fontWeight: '600' },
    exchangingOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.45)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
    },
    exchangingCard: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.xl,
      paddingHorizontal: 22,
      paddingVertical: 20,
      alignItems: 'center',
      gap: 12,
      minWidth: 220,
    },
    exchangingText: { color: c.text, fontSize: 13.5, fontWeight: '600', textAlign: 'center' },
  });
