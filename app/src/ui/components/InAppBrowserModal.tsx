import React from 'react';
import {
  ActivityIndicator,
  Animated,
  Clipboard,
  Easing,
  Pressable,
  Share,
  StyleSheet,
  Text,
  ToastAndroid,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import { getBottomInsetDp } from '../../lib/host';
import { hapticTap } from '../../lib/haptics';
import { AnimatedModal } from './AnimatedModal';
import { BrandIcon } from './BrandIcon';
import { radius, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import { store, useStore } from '../useStore';

const MOBILE_BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

export function InAppBrowserModal(): React.ReactElement | null {
  const storeState = useStore();
  const url = storeState.inAppBrowserUrl;
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [canGoBack, setCanGoBack] = React.useState(false);
  const [canGoForward, setCanGoForward] = React.useState(false);
  const [pageTitle, setPageTitle] = React.useState('');
  const [currentUrl, setCurrentUrl] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [progress, setProgress] = React.useState(0);
  const [bottomInset, setBottomInset] = React.useState(0);

  const webViewRef = React.useRef<React.ComponentRef<typeof WebView>>(null);
  const spinAnim = React.useRef(new Animated.Value(0)).current;
  const spinLoopRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    let alive = true;
    void getBottomInsetDp().then((inset) => {
      if (alive && inset > 0) setBottomInset(inset);
    });
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    setPageTitle('');
    setCurrentUrl(url ?? '');
    setCanGoBack(false);
    setCanGoForward(false);
  }, [url]);

  // 加载中平滑旋转刷新图标，加载完成后优雅停止归位
  React.useEffect(() => {
    if (loading) {
      spinLoopRef.current?.stop();
      spinAnim.setValue(0);
      const loop = Animated.loop(
        Animated.timing(spinAnim, {
          toValue: 1,
          duration: 850,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      spinLoopRef.current = loop;
      loop.start();
    } else {
      spinLoopRef.current?.stop();
      spinLoopRef.current = null;
      spinAnim.setValue(0);
    }
    return () => {
      spinLoopRef.current?.stop();
      spinLoopRef.current = null;
    };
  }, [loading, spinAnim]);

  const hasValidUrl = Boolean(url && /^https?:\/\//i.test(url));
  const activeUrl = currentUrl || url || '';

  // 提取域名用于安全显示
  let domain = '';
  try {
    const match = activeUrl.match(/^https?:\/\/([^/?#]+)(?:[/?#]|$)/i);
    domain = match?.[1] ?? activeUrl;
  } catch {
    domain = activeUrl;
  }

  const spinRotate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const handleClose = () => {
    hapticTap();
    store.closeInAppBrowser();
  };

  const handleReload = () => {
    hapticTap();
    setLoading(true);
    setProgress(0.15);
    webViewRef.current?.reload();
  };

  const handleCopy = () => {
    hapticTap();
    Clipboard.setString(activeUrl);
    ToastAndroid.show('已复制网址到剪贴板', ToastAndroid.SHORT);
  };

  const handleShare = async () => {
    hapticTap();
    try {
      await Share.share({
        message: activeUrl,
        title: pageTitle || '分享链接',
      });
    } catch {}
  };

  return (
    <AnimatedModal
      visible={hasValidUrl}
      variant="page"
      onRequestClose={handleClose}
    >
      {hasValidUrl && url ? (
      <View style={styles.container}>
        {/* 顶栏：关闭 + 宽敞胶囊地址栏 + 动态旋转刷新 */}
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭网页"
            onPress={handleClose}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
          >
            <BrandIcon name="close" size={18} color={palette.text} />
          </Pressable>

          <View style={styles.addressBar}>
            <BrandIcon
              name="shield"
              size={13}
              color={activeUrl.startsWith('https://') ? palette.ok : palette.textFaint}
            />
            <View style={styles.titleWrap}>
              <Text style={styles.titleText} numberOfLines={1}>
                {pageTitle || domain}
              </Text>
              {pageTitle ? (
                <Text style={styles.domainText} numberOfLines={1}>
                  {domain}
                </Text>
              ) : null}
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新页面"
            onPress={handleReload}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
          >
            <Animated.View style={{ transform: [{ rotate: spinRotate }] }}>
              <BrandIcon
                name="refresh"
                size={17}
                color={loading ? palette.blue : palette.text}
                strokeWidth={2}
              />
            </Animated.View>
          </Pressable>
        </View>

        {/* 顶部加载进度条 */}
        <View style={styles.progressTrack}>
          {loading && progress < 1 ? (
            <View style={[styles.progressBar, { width: `${Math.max(8, progress * 100)}%` }]} />
          ) : null}
        </View>

        {/* 网页核心视口 */}
        <View style={styles.webWrap}>
          <WebView
            ref={webViewRef}
            source={{ uri: url }}
            userAgent={MOBILE_BROWSER_UA}
            style={styles.webView}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            setSupportMultipleWindows={false}
            allowsBackForwardNavigationGestures
            onNavigationStateChange={(nav) => {
              setCanGoBack(nav.canGoBack);
              setCanGoForward(nav.canGoForward);
              if (nav.title) setPageTitle(nav.title);
              if (nav.url && /^https?:\/\//i.test(nav.url)) setCurrentUrl(nav.url);
            }}
            onLoadStart={() => {
              setLoading(true);
              setProgress(0.12);
            }}
            onLoadProgress={({ nativeEvent }) => {
              setProgress(nativeEvent.progress);
            }}
            onLoadEnd={() => {
              setLoading(false);
              setProgress(1);
            }}
            onError={() => {
              setLoading(false);
            }}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.loadingWrap}>
                <ActivityIndicator size="large" color={palette.blue} />
                <Text style={styles.loadingText}>正在载入网页…</Text>
              </View>
            )}
          />
        </View>

        {/* 底部清爽导航工具栏（后退 / 前进 / 刷新 / 复制 / 分享） */}
        <View style={[styles.bottomBar, { paddingBottom: Math.max(8, bottomInset) }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="后退"
            disabled={!canGoBack}
            onPress={() => {
              hapticTap();
              webViewRef.current?.goBack();
            }}
            style={({ pressed }) => [
              styles.bottomBtn,
              !canGoBack && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <BrandIcon
              name="back"
              size={18}
              color={canGoBack ? palette.text : palette.textFaint}
            />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="前进"
            disabled={!canGoForward}
            onPress={() => {
              hapticTap();
              webViewRef.current?.goForward();
            }}
            style={({ pressed }) => [
              styles.bottomBtn,
              !canGoForward && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <View style={{ transform: [{ rotate: '180deg' }] }}>
              <BrandIcon
                name="back"
                size={18}
                color={canGoForward ? palette.text : palette.textFaint}
              />
            </View>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新"
            onPress={handleReload}
            style={({ pressed }) => [styles.bottomBtn, pressed && styles.btnPressed]}
          >
            <Animated.View style={{ transform: [{ rotate: spinRotate }] }}>
              <BrandIcon
                name="refresh"
                size={17}
                color={loading ? palette.blue : palette.textDim}
              />
            </Animated.View>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="复制链接"
            onPress={handleCopy}
            style={({ pressed }) => [styles.bottomBtn, pressed && styles.btnPressed]}
          >
            <BrandIcon name="copy" size={17} color={palette.textDim} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="分享链接"
            onPress={handleShare}
            style={({ pressed }) => [styles.bottomBtn, pressed && styles.btnPressed]}
          >
            <BrandIcon name="share" size={17} color={palette.textDim} />
          </Pressable>
        </View>
      </View>
      ) : null}
    </AnimatedModal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.bg,
      paddingTop: topInset,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 10,
      paddingVertical: 8,
      backgroundColor: c.bgElevated,
      gap: 8,
    },
    addressBar: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      backgroundColor: c.glassStrong,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      minWidth: 0,
    },
    titleWrap: {
      flex: 1,
      minWidth: 0,
    },
    titleText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.text,
    },
    domainText: {
      fontSize: 10.5,
      color: c.textFaint,
    },
    iconBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bottomBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-around',
      paddingTop: 6,
      paddingHorizontal: 12,
      backgroundColor: c.bgElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    bottomBtn: {
      width: 44,
      height: 36,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    btnDisabled: {
      opacity: 0.3,
    },
    btnPressed: {
      opacity: 0.65,
      backgroundColor: c.glassStrong,
    },
    progressTrack: {
      height: 2,
      width: '100%',
      backgroundColor: c.border,
    },
    progressBar: {
      height: 2,
      backgroundColor: c.blue,
    },
    webWrap: {
      flex: 1,
    },
    webView: {
      flex: 1,
      backgroundColor: '#FFFFFF',
    },
    loadingWrap: {
      ...StyleSheet.absoluteFill,
      backgroundColor: c.bg,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
    },
    loadingText: {
      fontSize: 13,
      color: c.textDim,
    },
  });
