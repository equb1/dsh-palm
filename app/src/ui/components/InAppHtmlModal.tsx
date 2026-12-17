import React from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  ToastAndroid,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import {
  openWorkspaceFile,
  shareWorkspaceFile,
  writeWorkspaceTextFile,
} from '../../lib/fileActions';
import { extractHtmlTitle, suggestHtmlSaveName } from '../../lib/htmlPreview';
import { AnimatedModal } from './AnimatedModal';
import { BrandIcon } from './BrandIcon';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import { store, useStoreSelector } from '../useStore';

/**
 * 应用内 HTML 实时预览器：
 *  - 支持工作区 `.html` / `.htm` 文件与对话中任意 HTML 代码块直接在 App 内高保真渲染；
 *  - 顶部支持「预览 / 源码」切换、保存到工作区、分享及用系统应用打开；
 *  - 页面内点击 http(s) 外链时自动交由 InAppBrowserModal 打开，不覆盖当前 HTML 预览。
 */
export function InAppHtmlModal(): React.ReactElement | null {
  const payload = useStoreSelector((s) => s.htmlPreview);
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [viewMode, setViewMode] = React.useState<'preview' | 'source'>('preview');
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [savedRelPath, setSavedRelPath] = React.useState<string | null>(null);
  const [statusTip, setStatusTip] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!payload) return;
    setViewMode('preview');
    setLoading(true);
    setSaving(false);
    setSavedRelPath(payload.relPath ?? null);
    setStatusTip(null);
  }, [payload]);

  const handleClose = (): void => {
    store.closeHtmlPreview();
  };

  const displayTitle = payload ? extractHtmlTitle(payload.html, payload.title || 'HTML 预览') : 'HTML 预览';
  const effectiveRelPath = savedRelPath ?? payload?.relPath ?? null;

  const showToast = (msg: string): void => {
    if (Platform.OS === 'android') {
      ToastAndroid.show(msg, ToastAndroid.SHORT);
    }
    setStatusTip(msg);
  };

  const handleSaveToWorkspace = async (): Promise<void> => {
    if (saving || !payload) return;
    setSaving(true);
    try {
      const fileName = suggestHtmlSaveName(displayTitle);
      const targetRel = `docs/${fileName}`;
      const res = await writeWorkspaceTextFile(targetRel, payload.html);
      if (res.ok) {
        setSavedRelPath(targetRel);
        showToast(`已保存到工作区 /${targetRel}`);
      } else {
        showToast(res.message ?? '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleShare = async (): Promise<void> => {
    if (!payload) return;
    if (effectiveRelPath) {
      const res = await shareWorkspaceFile(effectiveRelPath, 'text/html');
      if (!res.ok) showToast(res.message ?? '分享失败');
      return;
    }
    try {
      await Share.share({
        title: displayTitle,
        message: payload.html,
      });
    } catch {
      // 用户取消分享
    }
  };

  const handleOpenExternal = async (): Promise<void> => {
    if (!effectiveRelPath) return;
    const res = await openWorkspaceFile(effectiveRelPath, 'text/html');
    if (!res.ok) showToast(res.message ?? '无法使用外部应用打开');
  };

  return (
    <AnimatedModal
      visible={Boolean(payload)}
      variant="page"
      onRequestClose={handleClose}
    >
      {payload ? (
      <View style={styles.container}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭 HTML 预览"
            onPress={handleClose}
            hitSlop={6}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
          >
            <BrandIcon name="close" size={18} color={palette.text} />
          </Pressable>

          <View style={styles.titleWrap}>
            <Text style={styles.titleText} numberOfLines={1}>
              {displayTitle}
            </Text>
            <Text style={styles.subText} numberOfLines={1}>
              {effectiveRelPath ? `/${effectiveRelPath}` : '应用内 HTML 实时预览'}
            </Text>
          </View>

          <View style={styles.modeSwitch}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="预览模式"
              onPress={() => setViewMode('preview')}
              style={[styles.modeBtn, viewMode === 'preview' && styles.modeBtnActive]}
            >
              <Text style={[styles.modeText, viewMode === 'preview' && styles.modeTextActive]}>
                预览
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="源码模式"
              onPress={() => setViewMode('source')}
              style={[styles.modeBtn, viewMode === 'source' && styles.modeBtnActive]}
            >
              <Text style={[styles.modeText, viewMode === 'source' && styles.modeTextActive]}>
                源码
              </Text>
            </Pressable>
          </View>

          {!effectiveRelPath ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="保存到工作区"
              disabled={saving}
              onPress={() => void handleSaveToWorkspace()}
              hitSlop={4}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
            >
              <BrandIcon name="download" size={16} color={palette.blue} />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="用系统应用打开"
              onPress={() => void handleOpenExternal()}
              hitSlop={4}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
            >
              <BrandIcon name="external" size={16} color={palette.textDim} />
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="分享 HTML"
            onPress={() => void handleShare()}
            hitSlop={4}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.btnPressed]}
          >
            <BrandIcon name="share" size={16} color={palette.text} />
          </Pressable>
        </View>

        {statusTip ? (
          <Pressable onPress={() => setStatusTip(null)} style={styles.tipBar}>
            <Text style={styles.tipText} numberOfLines={1}>
              {statusTip}
            </Text>
          </Pressable>
        ) : null}

        <View style={styles.body}>
          {viewMode === 'preview' ? (
            <>
              {Platform.OS === 'web' ? (
                <View style={styles.webFallback}>
                  <Text style={styles.webFallbackText}>
                    Web 预览环境请切至「源码」查看，或在 Android 手机上实时渲染 HTML 页面。
                  </Text>
                </View>
              ) : (
                <WebView
                  source={{ html: payload.html, baseUrl: payload.baseUrl || 'about:blank' }}
                  originWhitelist={['*']}
                  style={styles.webview}
                  javaScriptEnabled
                  domStorageEnabled
                  allowFileAccess
                  allowUniversalAccessFromFileURLs
                  mixedContentMode="compatibility"
                  setBuiltInZoomControls={false}
                  displayZoomControls={false}
                  onLoadStart={() => setLoading(true)}
                  onLoadEnd={() => setLoading(false)}
                  onError={() => setLoading(false)}
                  onShouldStartLoadWithRequest={(req) => {
                    const url = req.url ?? '';
                    if (/^https?:\/\//i.test(url)) {
                      store.openInAppBrowser(url);
                      return false;
                    }
                    return true;
                  }}
                />
              )}
              {loading && Platform.OS !== 'web' ? (
                <View style={styles.loadingMask} pointerEvents="none">
                  <ActivityIndicator size="small" color={palette.blue} />
                </View>
              ) : null}
            </>
          ) : (
            <ScrollView
              style={styles.sourceScroll}
              contentContainerStyle={styles.sourceContent}
            >
              <Text style={styles.sourceCode} selectable>
                {payload.html}
              </Text>
            </ScrollView>
          )}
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
      gap: 6,
      paddingHorizontal: space.sm,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      backgroundColor: c.bgElevated,
    },
    iconBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
    },
    btnPressed: {
      backgroundColor: c.pressedOverlay,
    },
    titleWrap: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    titleText: {
      color: c.text,
      fontSize: 14,
      fontWeight: '600',
    },
    subText: {
      color: c.textFaint,
      fontSize: 11,
    },
    modeSwitch: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.glassStrong,
      borderRadius: radius.pill,
      padding: 2,
    },
    modeBtn: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.pill,
    },
    modeBtnActive: {
      backgroundColor: c.bgElevated,
    },
    modeText: {
      color: c.textFaint,
      fontSize: 11.5,
      fontWeight: '600',
    },
    modeTextActive: {
      color: c.text,
    },
    tipBar: {
      paddingHorizontal: space.md,
      paddingVertical: 6,
      backgroundColor: c.blueSoft,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    tipText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '500',
    },
    body: {
      flex: 1,
      position: 'relative',
    },
    webview: {
      flex: 1,
      backgroundColor: '#ffffff',
    },
    loadingMask: {
      position: 'absolute',
      top: 12,
      right: 12,
      padding: 6,
      borderRadius: 999,
      backgroundColor: c.bgElevated,
    },
    sourceScroll: {
      flex: 1,
      backgroundColor: c.bg,
    },
    sourceContent: {
      padding: space.md,
      paddingBottom: space.xxl,
    },
    sourceCode: {
      color: c.text,
      fontFamily: font.mono,
      fontSize: 12,
      lineHeight: 18,
    },
    webFallback: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: space.xl,
    },
    webFallbackText: {
      color: c.textDim,
      fontSize: 13,
      lineHeight: 20,
      textAlign: 'center',
    },
  });
