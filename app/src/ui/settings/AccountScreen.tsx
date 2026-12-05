import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

/** 登录尝试的阶段说明 */
function attemptText(phase: string | undefined, errorCode: string | undefined): string | null {
  if (!phase) return null;
  switch (phase) {
    case 'initializing':
      return '正在准备安全授权…';
    case 'waiting-browser':
      return '请在授权页完成登录，完成后回到 App 会自动同步生效';
    case 'exchanging':
    case 'committing':
      return '正在保存并同步登录凭据（轻/完整双引擎）…';
    case 'failed':
    case 'expired':
      return errorCode === 'network'
        ? '连不上 DeepSeek 服务器，请检查网络后重试'
        : errorCode === 'expired'
          ? '授权已超时，请重新点击登录'
          : '登录未能完成，请重试';
    case 'cancelled':
      return '已取消授权；需要时可随时重新登录';
    default:
      return null;
  }
}

/**
 * DeepSeek 账号管理页：
 * - 纯净设计：无需手动输入手机号（由平台凭据自动管理）
 * - 登录态仅保留清晰的「退出登录」与「查看用量」
 * - 凭据与权限对齐轻/完整双引擎，切模式不丢失
 */
export function AccountScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const account = state.account;
  const accountAttempt = account?.attempt;
  const signedIn = account?.status === 'credential-stored';
  const waiting = accountAttempt?.phase === 'waiting-browser' || accountAttempt?.phase === 'initializing';
  const accountNote = attemptText(accountAttempt?.phase, accountAttempt?.errorCode);
  const [busy, setBusy] = React.useState(false);
  const remote = state.engineKind === 'remote';

  React.useEffect(() => {
    void store.refreshAccount();
  }, []);

  React.useEffect(() => {
    if (!accountAttempt || !waiting) return;
    const timer = setInterval(() => void store.refreshAccount(), 1000);
    return () => clearInterval(timer);
  }, [accountAttempt?.id, waiting]);

  const handleSignIn = async () => {
    setBusy(true);
    try {
      await store.startAccountSignIn();
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await store.signOutAccount();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>DeepSeek 账号</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View>
                <Text style={styles.cardTitle}>平台授权</Text>
                <Text style={styles.cardSub}>DeepSeek Account Platform</Text>
              </View>
              <Pill>
                <Text style={[styles.status, signedIn && { color: palette.ok }]}>
                  {signedIn ? '已登录' : waiting ? '登录中' : '未登录'}
                </Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              使用 DeepSeek 账号登录，无需手动申请或配置 API Key。授权由内置安全环境完成，
              常规对话与本地运行环境自动共享凭据与配额。
            </Text>

            {accountNote ? (
              <View style={styles.noteBox}>
                <Text style={styles.noteText}>{accountNote}</Text>
              </View>
            ) : null}

            {remote ? (
              <View style={styles.remoteNotice}>
                <Text style={styles.hint}>
                  当前处于电脑宿主连接模式：账号状态已由电脑宿主同步管理。
                </Text>
              </View>
            ) : (
              <View style={styles.actions}>
                {signedIn ? (
                  <View style={styles.btnRow}>
                    <Btn
                      label="退出登录"
                      kind="ghost"
                      disabled={busy}
                      onPress={() => void handleSignOut()}
                      style={{ flex: 1 }}
                    />
                    <Btn
                      label="查看用量"
                      kind="primary"
                      onPress={() => {
                        const url = account?.links?.usageUrl || 'https://platform.deepseek.com/usage';
                        store.openInAppBrowser(url);
                      }}
                      style={{ flex: 1 }}
                    />
                  </View>
                ) : waiting ? (
                  <View style={styles.btnRow}>
                    <Btn
                      label="打开授权页"
                      kind="primary"
                      onPress={() => store.openAccountAuthPage()}
                      style={{ flex: 2 }}
                    />
                    <Btn
                      label="取消"
                      kind="ghost"
                      onPress={() => void store.cancelAccountSignIn()}
                      style={{ flex: 1 }}
                    />
                  </View>
                ) : (
                  <Btn
                    label={busy ? '正在打开授权…' : '用 DeepSeek 账号登录'}
                    kind="primary"
                    disabled={busy}
                    onPress={() => void handleSignIn()}
                  />
                )}
              </View>
            )}
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = (t: Theme) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: t.palette.bg,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: 1,
      borderBottomColor: t.palette.border,
    },
    title: {
      fontSize: 17,
      fontWeight: '600',
      color: t.palette.text,
    },
    body: {
      flex: 1,
    },
    scroll: {
      padding: space.md,
    },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: space.md,
    },
    rowTop: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    cardTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: t.palette.text,
    },
    cardSub: {
      fontSize: 12,
      color: t.palette.textFaint,
      marginTop: 2,
    },
    status: {
      fontSize: 12,
      fontWeight: '500',
      color: t.palette.textDim,
    },
    hint: {
      fontSize: 13,
      lineHeight: 18,
      color: t.palette.textDim,
    },
    noteBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
    },
    noteText: {
      fontSize: 13,
      color: t.palette.text,
      lineHeight: 18,
    },
    remoteNotice: {
      marginTop: space.xs,
    },
    actions: {
      marginTop: space.xs,
    },
    btnRow: {
      flexDirection: 'row',
      gap: space.sm,
    },
  });
