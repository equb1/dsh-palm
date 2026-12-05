import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { humanizeError } from '../../lib/errors';
import type { WebFrontendTarget } from '../../lib/webFrontend';
import { Btn, IconButton } from '../parts';
import { JustBashProbe } from '../JustBashProbe';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { store, useStore } from '../useStore';
import { radius, space, topInset, useThemedStyles, type Theme } from '../theme';
import { WebSurface } from '../WebSurface';

/**
 * U4 二级页：调试实验室。
 *
 * 收纳在设置「高级与关于」下：官方 Web 界面（WebView）与 just-bash 沙盒自检。
 */
export function LabScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const state = useStore();
  /** 实验室：L0（WebView 官方前端）/ L1（just-bash 自检）两个调试工具 */
  const [lab, setLab] = React.useState<'none' | 'web' | 'bash'>('none');
  const [webTarget, setWebTarget] = React.useState<WebFrontendTarget | null>(null);
  const [openingWeb, setOpeningWeb] = React.useState(false);
  const [labNote, setLabNote] = React.useState<string | null>(null);

  const openWebSurface = async (withCurrentSession: boolean): Promise<void> => {
    setLabNote(null);
    setOpeningWeb(true);
    try {
      // 地址/token 由完整引擎的 web.session 下发；token 只在本机 loopback 可用
      const target = await store.getWebFrontendTarget({
        sessionId: withCurrentSession ? state.currentId : null,
      });
      setWebTarget(target);
      setLab('web');
    } catch (error) {
      setLabNote(`打不开官方前端：${humanizeError(error)}`);
    } finally {
      setOpeningWeb(false);
    }
  };

  if (lab === 'bash') {
    return <JustBashProbe onClose={() => setLab('none')} />;
  }
  if (lab === 'web' && webTarget) {
    return (
      <WebSurface
        target={webTarget}
        onClose={() => {
          setLab('none');
          setWebTarget(null);
        }}
        onReload={() =>
          store.getWebFrontendTarget({ sessionId: webTarget.sessionId ?? null })
        }
        onOpenSession={async (sessionId, engine) => {
          const result = await store.openSessionFromWebView(sessionId, engine);
          if (result.ok) {
            setLab('none');
            setWebTarget(null);
          }
          return result;
        }}
      />
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回设置" onPress={onClose} />
        <Text style={styles.title}>调试实验室</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <Text style={styles.cardTitle}>开发与进阶调试工具</Text>
            <Text style={styles.hint}>
              • 官方 Web 界面（WebView）：直接加载本地运行环境 / 电脑宿主的官方网页前端，可使用官方 L0 网页插件；在里面点选会话可切回 App。{'\n'}
              • just-bash 自检：检测内置轻量 JS 沙盒命令环境是否正常。
            </Text>
            {Platform.OS === 'web' ? (
              <Text style={styles.hint}>Web 端不支持 WebView 与 just-bash 自检，请在 Android 设备上使用。</Text>
            ) : (
              <>
                <View style={styles.actions}>
                  <Btn
                    label={openingWeb ? '获取地址…' : '打开官方 Web 界面'}
                    onPress={() => void openWebSurface(false)}
                    disabled={openingWeb}
                    style={{ flex: 1 }}
                  />
                  <Btn
                    label="当前会话（WebView）"
                    kind="ghost"
                    onPress={() => void openWebSurface(true)}
                    disabled={openingWeb}
                    style={{ flex: 1 }}
                  />
                </View>
                <View style={styles.actions}>
                  <Btn
                    label="just-bash 沙盒自检"
                    kind="ghost"
                    onPress={() => setLab('bash')}
                    disabled={openingWeb}
                    style={{ flex: 1 }}
                  />
                </View>
              </>
            )}
            {labNote ? <Text style={styles.hint}>{labNote}</Text> : null}
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
    body: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    scroll: { padding: space.lg, gap: 12, paddingBottom: space.xxl },
    card: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
      gap: space.sm,
    },
    cardTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
    hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: 4 },
  });
