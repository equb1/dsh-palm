import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { store } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  getVaultSafUri,
  requestBindSafDirectory,
  setVaultSafUri,
  syncBackupToSaf,
  restoreFromSaf,
  exportZipBackup,
  collectLocalSessions,
} from '../../lib/vaultSync';

export function VaultScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [safUri, setSafUri] = React.useState<string | null>(null);
  const [localCount, setLocalCount] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    void getVaultSafUri().then(setSafUri);
    void collectLocalSessions().then((s) => setLocalCount(Object.keys(s).length));
  }, []);

  const handleBind = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const uri = await requestBindSafDirectory();
      if (uri) {
        setSafUri(uri);
        setMsg('已成功绑定外部持久化目录！');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnbind = async () => {
    await setVaultSafUri(null);
    setSafUri(null);
    setMsg('已解除持久化目录绑定');
  };

  const handleBackup = async () => {
    setBusy(true);
    setMsg('正在同步镜像到外部持久化目录…');
    try {
      const res = await syncBackupToSaf();
      if (res.error) setMsg(`备份失败: ${res.error}`);
      else setMsg(`✅ 成功镜像备份 ${res.count} 条会话！即使卸载 App，会话也安全保留。`);
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    setBusy(true);
    setMsg('正在从外部持久化目录还原…');
    try {
      const res = await restoreFromSaf();
      if (res.error) setMsg(`还原失败: ${res.error}`);
      else {
        setMsg(`✅ 成功还原 ${res.count} 条历史会话！`);
        void collectLocalSessions().then((s) => setLocalCount(Object.keys(s).length));
        void store.refreshSessions();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    setBusy(true);
    setMsg('正在打包并导出 ZIP 备份…');
    try {
      const res = await exportZipBackup();
      if (res.error) setMsg(`导出失败: ${res.error}`);
      else setMsg('✅ 备份包已生成并唤起系统保存/分享！');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>会话备份与互通</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll}>
          {msg ? (
            <View style={styles.msgBox}>
              <Text style={styles.msgText}>{msg}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View>
                <Text style={styles.cardTitle}>Android SAF 外部持久化</Text>
                <Text style={styles.cardSub}>卸载防丢 · 自动增量镜像</Text>
              </View>
              <Pill>
                <Text style={[styles.status, safUri ? { color: palette.ok } : null]}>
                  {safUri ? '已绑定目录' : '未绑定'}
                </Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              将公共目录（如手机的 Documents/CrabstackBackup）授权给 App。
              每条会话增量同步一份到该目录，即便手机卸载重装，也能秒级一键找回所有历史记录。
            </Text>

            <View style={styles.actions}>
              {safUri ? (
                <View style={styles.colGap}>
                  <View style={styles.btnRow}>
                    <Btn
                      label={busy ? '处理中…' : '立即增量镜像备份'}
                      kind="primary"
                      disabled={busy}
                      onPress={() => void handleBackup()}
                      style={{ flex: 1 }}
                    />
                    <Btn
                      label="从目录还原"
                      kind="ghost"
                      disabled={busy}
                      onPress={() => void handleRestore()}
                      style={{ flex: 1 }}
                    />
                  </View>
                  <Btn
                    label="解除绑定目录"
                    kind="ghost"
                    disabled={busy}
                    onPress={() => void handleUnbind()}
                  />
                </View>
              ) : (
                <Btn
                  label={busy ? '请在系统弹窗中授权…' : '选择并绑定持久化目录'}
                  kind="primary"
                  disabled={busy}
                  onPress={() => void handleBind()}
                />
              )}
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View>
                <Text style={styles.cardTitle}>离线 .zip 备份包</Text>
                <Text style={styles.cardSub}>跨设备迁移 · 本地存档</Text>
              </View>
              <Pill>
                <Text style={styles.status}>{localCount} 条会话</Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              将手机端全部会话打包压缩为标准 .zip 文件，可自由发送给电脑或存入网盘。
            </Text>

            <View style={styles.btnRow}>
              <Btn
                label="导出 .zip 备份包"
                kind="primary"
                disabled={busy}
                onPress={() => void handleExportZip()}
                style={{ flex: 1 }}
              />
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View>
                <Text style={styles.cardTitle}>电脑宿主 Vault 互通</Text>
                <Text style={styles.cardSub}>局域网连通时双向同步</Text>
              </View>
              <Pill>
                <Text style={styles.status}>自动托管</Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              当手机连接电脑宿主时，手机会话自动增量同步一份至电脑端的 ~/.dsh-palm/vault/
              目录，实现手机与电脑双端互备互通。
            </Text>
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
      gap: space.md,
    },
    msgBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    msgText: {
      fontSize: 13,
      color: t.palette.text,
      lineHeight: 18,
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
    actions: {
      marginTop: space.xs,
    },
    colGap: {
      gap: space.sm,
    },
    btnRow: {
      flexDirection: 'row',
      gap: space.sm,
    },
  });
