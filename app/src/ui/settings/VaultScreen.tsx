import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { store, useStore } from '../useStore';
import { validateMcpUrl, type VaultMcpServerBackup } from '../../lib/mcpCore';
import { hapticConfirm, hapticTap } from '../../lib/haptics';
import { showToast } from '../../lib/uiDialog';
import { BottomSheet, BrandIcon } from '../components';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';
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
  summarizeLocalWorkspaceFiles,
} from '../../lib/vaultSync';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function VaultScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const state = useStore();

  const [safUri, setSafUri] = React.useState<string | null>(null);
  const [lastBackupAt, setLastBackupAt] = React.useState<number | null>(null);
  const [localCount, setLocalCount] = React.useState(0);
  const [workspaceFilesCount, setWorkspaceFilesCount] = React.useState(0);
  const [workspaceBytes, setWorkspaceBytes] = React.useState(0);
  const [includeWorkspaceFiles, setIncludeWorkspaceFiles] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState<string | null>(null);
  const [pendingMcpBackups, setPendingMcpBackups] = React.useState<VaultMcpServerBackup[] | null>(null);
  const [selectedMcpIds, setSelectedMcpIds] = React.useState<Record<string, boolean>>({});
  const [mcpImporting, setMcpImporting] = React.useState(false);
  const [showTokenJumpBtn, setShowTokenJumpBtn] = React.useState(false);

  const promptImportedMcpIfAny = React.useCallback(
    (backups?: VaultMcpServerBackup[]) => {
      if (!Array.isArray(backups) || backups.length === 0) return;
      const existingUrls = new Set(
        state.mcpServers
          .map((s) => validateMcpUrl(s.url)?.toLowerCase())
          .filter((u): u is string => Boolean(u)),
      );
      const existingIds = new Set(state.mcpServers.map((s) => s.id));
      const initial: Record<string, boolean> = {};
      for (const b of backups) {
        const u = validateMcpUrl(b.url)?.toLowerCase();
        const exists = existingIds.has(b.id) || (u ? existingUrls.has(u) : false);
        initial[b.id] = !exists;
      }
      setSelectedMcpIds(initial);
      setPendingMcpBackups(backups);
    },
    [state.mcpServers],
  );

  const handleConfirmImportMcp = async () => {
    if (!pendingMcpBackups || mcpImporting) return;
    const ids = pendingMcpBackups.filter((b) => selectedMcpIds[b.id]).map((b) => b.id);
    if (ids.length === 0) {
      setPendingMcpBackups(null);
      return;
    }
    setMcpImporting(true);
    try {
      const res = await store.importVaultMcpServers(pendingMcpBackups, ids);
      hapticConfirm();
      setPendingMcpBackups(null);
      const parts = [`已导入 ${res.importedCount} 个 MCP 连接器`];
      if (res.syncedCount > 0) parts.push(`${res.syncedCount} 个免密服务已自动同步工具`);
      if (res.needsTokenCount > 0) {
        parts.push(`${res.needsTokenCount} 个含密钥服务已暂置停用，请前往「连接器」补填 Token`);
        setShowTokenJumpBtn(true);
      }
      const summaryText = `✅ ${parts.join('，')}。`;
      setMsg(summaryText);
      showToast(`已导入 ${res.importedCount} 个 MCP 连接器`, { tone: 'success' });
    } finally {
      setMcpImporting(false);
    }
  };

  const reloadStats = React.useCallback(async () => {
    const [uri, at, sessions, wsSummary] = await Promise.all([
      getVaultSafUri(),
      getLastVaultBackupAt(),
      collectLocalSessions(),
      summarizeLocalWorkspaceFiles(),
    ]);
    setSafUri(uri);
    setLastBackupAt(at);
    setLocalCount(Object.keys(sessions).length);
    setWorkspaceFilesCount(wsSummary.fileCount);
    setWorkspaceBytes(wsSummary.totalBytes);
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
      const res = await syncBackupToSaf({
        onlyDirty: false,
        meta: store.exportVaultMeta(),
        includeWorkspaceFiles,
      });
      await reloadStats();
      if (res.error) setMsg(`备份失败: ${res.error}`);
      else {
        const wsPart = res.workspaceCount ? `（含 ${res.workspaceCount} 个工作区文件）` : '';
        setMsg(`✅ 已镜像同步 ${res.count} 个条目${wsPart}！卸载重装也不会丢失。`);
      }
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
        await store.finishVaultRestore(res.meta);
        await reloadStats();
        const wsPart = res.workspaceCount ? `与 ${res.workspaceCount} 个生成文件` : '';
        setMsg(`✅ 成功还原 ${res.count} 个历史会话条目${wsPart}！`);
        promptImportedMcpIfAny(res.meta?.mcpServers);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportZip = async () => {
    setBusy(true);
    setMsg(
      includeWorkspaceFiles
        ? '正在打包会话与生成文件为 ZIP 备份…'
        : '正在打包会话记录为 ZIP 备份…',
    );
    try {
      const res = await exportZipBackup(store.exportVaultMeta(), { includeWorkspaceFiles });
      await reloadStats();
      if (res.error) {
        setMsg(`导出失败: ${res.error}`);
      } else {
        const wsPart =
          typeof res.workspaceCount === 'number' && res.workspaceCount > 0
            ? `、${res.workspaceCount} 个工作区文件`
            : '';
        const skipPart =
          typeof res.skippedWorkspaceCount === 'number' && res.skippedWorkspaceCount > 0
            ? `（跳过 ${res.skippedWorkspaceCount} 个超大/超预算文件）`
            : '';
        setMsg(
          `✅ 备份包已生成（${res.sessionCount ?? localCount} 条会话${wsPart}）${skipPart}，并唤起系统保存/分享！`,
        );
      }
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
        await store.finishVaultRestore(res.meta);
        await reloadStats();
        const wsPart = res.workspaceCount ? `与 ${res.workspaceCount} 个工作区文件` : '';
        const skipPart =
          res.skippedWorkspaceCount && res.skippedWorkspaceCount > 0
            ? `（原备份中有 ${res.skippedWorkspaceCount} 个超大文件未打包）`
            : '';
        setMsg(`✅ 成功从 .zip 备份包还原 ${res.count} 个历史会话条目${wsPart}${skipPart}！`);
        promptImportedMcpIfAny(res.meta?.mcpServers);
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
              {showTokenJumpBtn ? (
                <Pressable
                  onPress={() => {
                    hapticTap();
                    setShowTokenJumpBtn(false);
                    store.openSettingsPage('mcp');
                  }}
                  style={styles.tokenJumpBtn}
                >
                  <Text style={styles.tokenJumpText}>前往「连接器」补填 Token ›</Text>
                </Pressable>
              ) : null}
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
              都会自动增量备份本地会话及关联生成文件，卸载重装后选回该目录即可一键还原。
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
              完整打包本地会话、置顶/文件夹配置、长期记忆、个人技能及工作区生成文件为 .zip（单文件 ≤ 15 MB、总计 ≤ 60 MB）。
              {state.mcpServers.length > 0
                ? `同时附带 ${state.mcpServers.length} 个已脱敏的 MCP 连接器清单（不含 Token 密钥，还原时由你勾选导入）。`
                : '若配置了 MCP 连接器，导出时会自动附带脱敏清单并在还原时供你勾选导入。'}
            </Text>

            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: includeWorkspaceFiles }}
              accessibilityLabel="包含会话生成的文件"
              disabled={busy}
              onPress={() => setIncludeWorkspaceFiles((v) => !v)}
              style={({ pressed }) => [styles.toggleRow, pressed && { opacity: 0.75 }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleTitle}>包含会话生成的文件</Text>
                <Text style={styles.toggleSub}>
                  {workspaceFilesCount > 0
                    ? `当前可打包 ${workspaceFilesCount} 个工作区文件（约 ${formatBytes(workspaceBytes)}）`
                    : '当前工作区暂无可打包产物文件'}
                </Text>
              </View>
              <View
                style={[
                  styles.togglePill,
                  includeWorkspaceFiles && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                ]}
              >
                <Text
                  style={[
                    styles.togglePillText,
                    includeWorkspaceFiles && { color: palette.blue },
                  ]}
                >
                  {includeWorkspaceFiles ? '已开启' : '仅会话'}
                </Text>
              </View>
            </Pressable>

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

      {/* 导入备份中发现 MCP 连接器：先提示并让用户自由勾选 */}
      <BottomSheet
        visible={Boolean(pendingMcpBackups && pendingMcpBackups.length > 0)}
        onClose={() => {
          if (!mcpImporting) setPendingMcpBackups(null);
        }}
      >
        {pendingMcpBackups ? (
          <View style={styles.mcpSheetWrap}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.cardTitle}>发现备份中的 MCP 连接器</Text>
                <Text style={styles.cardSub}>
                  共 {pendingMcpBackups.length} 个 · 为保护隐私不含密钥，请勾选需要导入的服务
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  hapticTap();
                  const allSelected = pendingMcpBackups.every((b) => selectedMcpIds[b.id]);
                  const next: Record<string, boolean> = {};
                  for (const b of pendingMcpBackups) next[b.id] = !allSelected;
                  setSelectedMcpIds(next);
                }}
              >
                <Text style={styles.selectAllLink}>
                  {pendingMcpBackups.every((b) => selectedMcpIds[b.id]) ? '取消全选' : '全选'}
                </Text>
              </Pressable>
            </View>

            <ScrollView style={styles.mcpSheetList} contentContainerStyle={{ gap: 8 }}>
              {pendingMcpBackups.map((item) => {
                const checked = Boolean(selectedMcpIds[item.id]);
                const u = validateMcpUrl(item.url)?.toLowerCase();
                const exists = state.mcpServers.some(
                  (s) => s.id === item.id || (u && validateMcpUrl(s.url)?.toLowerCase() === u),
                );
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    onPress={() => {
                      hapticTap();
                      setSelectedMcpIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                    }}
                    style={[
                      styles.mcpCheckRow,
                      checked && { borderColor: palette.blue, backgroundColor: palette.blueSoft },
                    ]}
                  >
                    <View
                      style={[
                        styles.mcpCheckBox,
                        checked && { backgroundColor: palette.blue, borderColor: palette.blue },
                      ]}
                    >
                      {checked ? <BrandIcon name="check" size={12} color="#fff" strokeWidth={2.4} /> : null}
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <View style={styles.mcpTagRow}>
                        <Text style={styles.mcpItemName} numberOfLines={1}>
                          {item.name}
                        </Text>
                        <Text
                          style={[
                            styles.mcpStatusTag,
                            exists ? { color: palette.textFaint } : { color: palette.ok },
                          ]}
                        >
                          {exists ? '本机已有' : '新增'}
                        </Text>
                        {item.hasToken ? (
                          <Text style={[styles.mcpStatusTag, { color: palette.warn }]}>需补 Token</Text>
                        ) : null}
                      </View>
                      <Text style={styles.mcpItemUrl} numberOfLines={1}>
                        {item.transport === 'sse' ? 'SSE' : 'HTTP'} · {item.url}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.btnRow}>
              <Btn
                label="暂不导入"
                kind="ghost"
                disabled={mcpImporting}
                onPress={() => setPendingMcpBackups(null)}
                style={{ flex: 1 }}
              />
              <Btn
                label={
                  mcpImporting
                    ? '正在导入…'
                    : `导入所选 (${pendingMcpBackups.filter((b) => selectedMcpIds[b.id]).length})`
                }
                kind="primary"
                disabled={
                  mcpImporting || pendingMcpBackups.filter((b) => selectedMcpIds[b.id]).length === 0
                }
                onPress={() => void handleConfirmImportMcp()}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        ) : null}
      </BottomSheet>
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
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space.sm,
      paddingHorizontal: space.sm,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: t.palette.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    toggleTitle: {
      fontSize: 13.5,
      fontWeight: '600',
      color: t.palette.text,
    },
    toggleSub: {
      fontSize: 11.5,
      color: t.palette.textFaint,
      marginTop: 2,
    },
    togglePill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      backgroundColor: t.palette.bg,
    },
    togglePillText: {
      fontSize: 11.5,
      fontWeight: '600',
      color: t.palette.textDim,
    },
    tokenJumpBtn: {
      marginTop: 8,
      alignSelf: 'flex-start',
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.blueSoft,
    },
    tokenJumpText: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.blue,
    },
    mcpSheetWrap: {
      padding: space.md,
      gap: 12,
      paddingBottom: 22,
    },
    mcpSheetList: {
      maxHeight: 320,
    },
    selectAllLink: {
      color: t.palette.blue,
      fontSize: 13,
      fontWeight: '600',
    },
    mcpCheckRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 11,
      borderRadius: radius.md,
      backgroundColor: t.palette.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    mcpCheckBox: {
      width: 20,
      height: 20,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: t.palette.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.palette.bgElevated,
    },
    mcpTagRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    mcpItemName: {
      color: t.palette.text,
      fontSize: 14,
      fontWeight: '700',
      flexShrink: 1,
    },
    mcpStatusTag: {
      fontSize: 11,
      fontWeight: '600',
    },
    mcpItemUrl: {
      color: t.palette.textFaint,
      fontSize: 11,
      fontFamily: font.mono,
    },
  });
