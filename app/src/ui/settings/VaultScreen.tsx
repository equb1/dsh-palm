import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  getVaultSafUri,
  getLastVaultBackupAt,
  requestBindSafDirectory,
  setVaultSafUri,
  syncBackupToSaf,
  restoreFromSaf,
  exportZipBackup,
  pickAndImportZipBackup,
  collectLocalSessions,
} from '../../lib/vaultSync';

export function VaultScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const state = useStore();

  const [safUri, setSafUri] = React.useState<string | null>(null);
  const [lastBackupAt, setLastBackupAt] = React.useState<number | null>(null);
  const [localCount, setLocalCount] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<string | null>(null);

  const reloadStats = React.useCallback(async () => {
    const [uri, at, sessions] = await Promise.all([
      getVaultSafUri(),
      getLastVaultBackupAt(),
      collectLocalSessions(),
    ]);
    setSafUri(uri);
    setLastBackupAt(at);
    setLocalCount(Object.keys(sessions).length);
  }, []);

  React.useEffect(() => {
    void reloadStats();
  }, [reloadStats]);

  const handleBind = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const uri = await requestBindSafDirectory();
      if (uri) {
        setSafUri(uri);
        const res = await syncBackupToSaf({ onlyDirty: false, meta: store.exportVaultMeta() });
        await reloadStats();
        setMsg(
          res.error
            ? `已绑定目录，但首次备份失败: ${res.error}`
            : `已绑定持久化目录，并立即镜像备份 ${res.count} 个条目！之后每次对话完成都会自动增量备份。`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnbind = async () => {
    await setVaultSafUri(null);
    setSafUri(null);
    setMsg('已解除持久化目录绑定（已导出的文件不会被删除）');
  };

  const handleBackup = async () => {
    setBusy(true);
    setMsg('正在全量校对并增量镜像到外部持久化目录…');
    try {
      const res = await syncBackupToSaf({ onlyDirty: false, meta: store.exportVaultMeta() });
      await reloadStats();
      if (res.error) setMsg(`备份失败: ${res.error}`);
      else setMsg(`✅ 已镜像同步 ${res.count} 个会话/元数据条目！卸载重装也不会丢失。`);
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    setBusy(true);
    setMsg('正在从外部持久化目录还原全部本地会话…');
    try {
      const res = await restoreFromSaf();
      if (res.error) {
        setMsg(`还原失败: ${res.error}`);
      } else {
        if (res.meta) await store.applyRestoredVaultMeta(res.meta);
        else await store.refreshSessions();
        await reloadStats();
        setMsg(`✅ 成功还原 ${res.count} 个历史条目！`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    setBusy(true);
    setMsg('正在打包并导出 ZIP 备份…');
    try {
      const res = await exportZipBackup(store.exportVaultMeta());
      await reloadStats();
      if (res.error) setMsg(`导出失败: ${res.error}`);
      else setMsg('✅ 备份包已生成并唤起系统保存/分享！');
    } finally {
      setBusy(false);
    }
  };

  const handleImportZip = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await pickAndImportZipBackup();
      if (res.canceled) {
        setMsg('已取消选择备份包');
      } else if (res.error) {
        setMsg(`导入失败: ${res.error}`);
      } else {
        if (res.meta) await store.applyRestoredVaultMeta(res.meta);
        else await store.refreshSessions();
        await reloadStats();
        setMsg(`✅ 成功从 .zip 备份包还原 ${res.count} 个历史条目！`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRemotePush = async () => {
    setBusy(true);
    setMsg('正在增量上传手机会话到电脑宿主 Vault…');
    try {
      const res = await store.syncPhoneVaultToRemote();
      setMsg(`✅ 已向电脑同步 ${res.pushed} 个更新条目（电脑现托管 ${res.remoteTotal} 条）。`);
    } finally {
      setBusy(false);
    }
  };

  const handleRemotePull = async () => {
    setBusy(true);
    setMsg('正在从电脑宿主 Vault 拉回手机历史会话…');
    try {
      const res = await store.pullPhoneVaultFromRemote();
      await reloadStats();
      if (res.error) setMsg(`还原失败: ${res.error}`);
      else setMsg(`✅ 已从电脑找回 ${res.count} 个手机历史会话条目！`);
    } finally {
      setBusy(false);
    }
  };

  const isRemoteConnected = state.engineKind === 'remote' && state.conn === 'connected';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>会话备份与互通</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {msg ? (
            <View style={styles.msgBox}>
              <Text style={styles.msgText}>{msg}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>Android SAF 外部持久化</Text>
                <Text style={styles.cardSub}>
                  {lastBackupAt
                    ? `上次备份: ${new Date(lastBackupAt).toLocaleString()}`
                    : '卸载防丢 · 绑定后对话结束自动增量镜像'}
                </Text>
              </View>
              <Pill>
                <Text style={[styles.status, safUri ? { color: palette.ok } : null]}>
                  {safUri ? '已绑定目录' : '未绑定'}
                </Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              授权一个公共目录（如手机 Documents/CrabstackVault）。绑定后每次对话结束、改名或删除，
              都会自动增量备份全部本地会话，卸载重装后选回该目录即可一键还原。
            </Text>

            <View style={styles.actions}>
              {safUri ? (
                <View style={styles.colGap}>
                  <View style={styles.btnRow}>
                    <Btn
                      label={busy ? '处理中…' : '立即镜像备份'}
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
                <Text style={styles.cardSub}>跨设备迁移 · 重装恢复</Text>
              </View>
              <Pill>
                <Text style={styles.status}>{localCount} 条本地会话</Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              完整打包全部本地会话及置顶/文件夹配置为 .zip；重装或换手机时可直接导入还原。
            </Text>

            <View style={styles.btnRow}>
              <Btn
                label="导出 .zip 备份"
                kind="primary"
                disabled={busy}
                onPress={() => void handleExportZip()}
                style={{ flex: 1 }}
              />
              <Btn
                label="导入 .zip 还原"
                kind="ghost"
                disabled={busy}
                onPress={() => void handleImportZip()}
                style={{ flex: 1 }}
              />
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>电脑宿主 Vault 互通</Text>
                <Text style={styles.cardSub}>
                  {isRemoteConnected
                    ? `已连接电脑 · 托管 ${state.remoteVaultCount} 个条目`
                    : '未连接电脑宿主（连接后自动增量托管）'}
                </Text>
              </View>
              <Pill>
                <Text style={[styles.status, isRemoteConnected ? { color: palette.ok } : null]}>
                  {isRemoteConnected ? '已连通' : '待连接'}
                </Text>
              </Pill>
            </View>

            <Text style={styles.hint}>
              连接电脑宿主时，手机会话会自动增量备份到电脑的 ~/.dsh-palm/vault/ 目录。
              即使忘记本地备份就卸载或换新手机，重新连上电脑即可一键拉回历史会话。
            </Text>

            {isRemoteConnected ? (
              <View style={styles.btnRow}>
                <Btn
                  label="立即同步到电脑"
                  kind="primary"
                  disabled={busy}
                  onPress={() => void handleRemotePush()}
                  style={{ flex: 1 }}
                />
                <Btn
                  label="从电脑还原历史"
                  kind="ghost"
                  disabled={busy}
                  onPress={() => void handleRemotePull()}
                  style={{ flex: 1 }}
                />
              </View>
            ) : null}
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
      gap: space.sm,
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
