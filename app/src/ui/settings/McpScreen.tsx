import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  isReadOnlyMcpTool,
  MCP_PRESET_TEMPLATES,
  validateMcpUrl,
  type McpServerConfig,
  type McpTransport,
} from '../../lib/mcpCore';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

export function McpScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [transport, setTransport] = React.useState<McpTransport>('streamable-http');
  const [token, setToken] = React.useState('');
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [testResult, setTestResult] = React.useState<{ key: string; ok: boolean; text: string } | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    void store.refreshMcpServers();
  }, []);

  const enabledServers = state.mcpServers.filter((s) => s.enabled);
  const totalTools = enabledServers.reduce((acc, s) => acc + s.tools.length, 0);

  const applyTemplate = (tpl: (typeof MCP_PRESET_TEMPLATES)[number]): void => {
    setEditingId(null);
    setName(tpl.name);
    setUrl(tpl.urlPlaceholder);
    setTransport(tpl.transport);
    setToken('');
    setNotice(`已填入「${tpl.name}」模板，请替换为你的真实端点与 Token 后点击保存并连接。`);
  };

  const resetForm = (): void => {
    setEditingId(null);
    setName('');
    setUrl('');
    setTransport('streamable-http');
    setToken('');
  };

  const handleSaveAndSync = async (): Promise<void> => {
    const cleanName = name.trim();
    const validUrl = validateMcpUrl(url);
    if (!cleanName) {
      setNotice('请填写服务名称。');
      return;
    }
    if (!validUrl) {
      setNotice('请输入有效的 http:// 或 https:// MCP 服务地址。');
      return;
    }
    const id = editingId ?? `mcp_${Date.now().toString(36)}`;
    const existing = state.mcpServers.find((s) => s.id === id);
    const server: McpServerConfig = {
      id,
      name: cleanName,
      url: validUrl,
      transport,
      enabled: existing?.enabled ?? true,
      ...(token.trim()
        ? { token: token.trim(), hasToken: true }
        : existing?.hasToken
          ? { hasToken: true }
          : {}),
      tools: existing?.tools ?? [],
    };
    setBusyId(id);
    setNotice('正在保存配置并连接远程 MCP Server 发现工具…');
    try {
      await store.upsertMcpServer(server);
      const sync = await store.syncMcpServerTools(id);
      if (sync.ok) {
        setNotice(`✅ 已连接「${cleanName}」，成功挂载 ${sync.count} 个外部工具！对话中可直接调用。`);
        resetForm();
        setExpandedId(id);
      } else {
        setNotice(`配置已保存，但连接发现失败：${sync.error ?? '未知错误'}（请核对 URL、协议与 Token）`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (server: McpServerConfig): Promise<void> => {
    setBusyId(server.id);
    setNotice(`正在刷新「${server.name}」工具列表…`);
    try {
      const res = await store.syncMcpServerTools(server.id);
      setNotice(
        res.ok
          ? `✅ 「${server.name}」已同步 ${res.count} 个工具。`
          : `连接失败：${res.error ?? '未知错误'}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleTestTool = async (server: McpServerConfig, toolName: string): Promise<void> => {
    const key = `${server.id}:${toolName}`;
    setBusyId(key);
    setTestResult(null);
    try {
      const res = await store.testCallMcpTool(server.id, toolName, {});
      setTestResult({ key, ok: res.ok, text: res.text.slice(0, 600) });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>MCP 工具服务</Text>
        <View style={{ width: 36 }} />
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {notice ? (
            <View style={styles.noticeBox}>
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>移动端 MCP Client</Text>
                <Text style={styles.cardSub}>
                  {totalTools > 0
                    ? `已启用 ${enabledServers.length} 个服务 · 挂载 ${totalTools} 个外部工具`
                    : '支持 Streamable HTTP 与 SSE · Token 加密存储于本机'}
                </Text>
              </View>
              <Pill>
                <Text style={[styles.pillText, totalTools > 0 && { color: palette.ok }]}>
                  {totalTools > 0 ? `${totalTools} 工具就绪` : '未连接'}
                </Text>
              </Pill>
            </View>
            <Text style={styles.hint}>
              连接任意支持 MCP 协议的远程服务（飞书、Notion、GitHub、Home Assistant 或私有 API）。
              只读查询自动执行，写入/变更类外部调用会按当前权限提示你确认。
            </Text>

            <Text style={styles.label}>快速填入模板</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tplRow}>
              {MCP_PRESET_TEMPLATES.map((tpl) => (
                <Pressable
                  key={tpl.id}
                  accessibilityRole="button"
                  onPress={() => applyTemplate(tpl)}
                  style={({ pressed }) => [styles.tplChip, pressed && { opacity: 0.7 }]}
                >
                  <Text style={styles.tplChipText}>{tpl.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>{editingId ? '编辑 MCP 服务' : '添加 MCP 服务'}</Text>
              {editingId ? (
                <Pressable onPress={resetForm}>
                  <Text style={styles.clearLink}>取消编辑</Text>
                </Pressable>
              ) : null}
            </View>

            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="服务名称，例如：飞书文档 / Notion / 家里 HA"
              placeholderTextColor={palette.textFaint}
            />
            <TextInput
              style={styles.input}
              value={url}
              onChangeText={setUrl}
              placeholder="MCP URL，例如：https://mcp.example.com/mcp"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <View style={styles.rowTop}>
              <Text style={styles.label}>传输协议</Text>
              <View style={styles.inlineRow}>
                {(['streamable-http', 'sse'] as const).map((tr) => (
                  <Pressable
                    key={tr}
                    accessibilityRole="button"
                    onPress={() => setTransport(tr)}
                    style={[
                      styles.modeChip,
                      transport === tr && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                    ]}
                  >
                    <Text
                      style={[
                        styles.modeChipText,
                        transport === tr && { color: palette.blue },
                      ]}
                    >
                      {tr === 'streamable-http' ? 'Streamable HTTP' : 'SSE'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <TextInput
              style={styles.input}
              value={token}
              onChangeText={setToken}
              placeholder={
                editingId
                  ? 'Bearer Token（留空则保持已加密保存的旧 Token）'
                  : 'Bearer Token / API Key（可选，加密存入 SecureStore）'
              }
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
            />

            <Btn
              label={busyId ? '正在连接同步…' : editingId ? '保存并重新同步工具' : '添加并连接同步'}
              kind="primary"
              disabled={Boolean(busyId)}
              onPress={() => void handleSaveAndSync()}
            />
          </View>

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>已配置服务</Text>
              <Pill>
                <Text style={styles.pillText}>{state.mcpServers.length} 个</Text>
              </Pill>
            </View>

            {state.mcpServers.length === 0 ? (
              <Text style={styles.hint}>还没有添加远程 MCP 服务；点上方模板或直接填写地址即可接入。</Text>
            ) : (
              state.mcpServers.map((server) => {
                const expanded = expandedId === server.id;
                const statusColor =
                  server.lastStatus === 'ok'
                    ? palette.ok
                    : server.lastStatus === 'error'
                      ? palette.danger
                      : palette.textFaint;
                return (
                  <View key={server.id} style={styles.serverItem}>
                    <View style={styles.rowTop}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.serverName}>{server.name}</Text>
                        <Text style={styles.serverUrl} numberOfLines={1}>
                          {server.url}
                        </Text>
                        <Text style={[styles.serverMeta, { color: statusColor }]}>
                          {server.transport === 'sse' ? 'SSE' : 'HTTP'} ·{' '}
                          {server.tools.length} 个工具
                          {server.hasToken ? ' · 已配 Token' : ''}
                          {server.lastError ? ` · ${server.lastError.slice(0, 60)}` : ''}
                        </Text>
                      </View>
                      <Pressable
                        accessibilityRole="switch"
                        accessibilityState={{ checked: server.enabled }}
                        onPress={() => void store.toggleMcpServer(server.id, !server.enabled)}
                        style={[
                          styles.modeChip,
                          server.enabled && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                        ]}
                      >
                        <Text
                          style={[
                            styles.modeChipText,
                            server.enabled && { color: palette.blue },
                          ]}
                        >
                          {server.enabled ? '已启用' : '已停用'}
                        </Text>
                      </Pressable>
                    </View>

                    <View style={styles.actionRow}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={Boolean(busyId)}
                        onPress={() => void handleSync(server)}
                        style={styles.actionBtn}
                      >
                        <Text style={styles.actionBtnText}>
                          {busyId === server.id ? '同步中…' : '同步工具'}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setExpandedId(expanded ? null : server.id)}
                        style={styles.actionBtn}
                      >
                        <Text style={styles.actionBtnText}>
                          {expanded ? '收起工具' : `查看工具 (${server.tools.length})`}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          setEditingId(server.id);
                          setName(server.name);
                          setUrl(server.url);
                          setTransport(server.transport);
                          setToken('');
                        }}
                        style={styles.actionBtn}
                      >
                        <Text style={styles.actionBtnText}>编辑</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => void store.removeMcpServer(server.id)}
                        style={styles.actionBtn}
                      >
                        <Text style={[styles.actionBtnText, { color: palette.danger }]}>删除</Text>
                      </Pressable>
                    </View>

                    {expanded ? (
                      <View style={styles.toolsWrap}>
                        {server.tools.length === 0 ? (
                          <Text style={styles.hint}>暂无缓存工具；请先点击「同步工具」。</Text>
                        ) : (
                          server.tools.map((tool) => {
                            const key = `${server.id}:${tool.name}`;
                            const readOnly = isReadOnlyMcpTool(tool.name);
                            const testing = busyId === key;
                            return (
                              <View key={tool.name} style={styles.toolRow}>
                                <View style={{ flex: 1, gap: 2 }}>
                                  <View style={styles.inlineRow}>
                                    <Text style={styles.toolName}>{tool.name}</Text>
                                    <Text style={styles.toolBadge}>
                                      {readOnly ? '只读' : '需审批'}
                                    </Text>
                                  </View>
                                  {tool.description ? (
                                    <Text style={styles.toolDesc} numberOfLines={2}>
                                      {tool.description}
                                    </Text>
                                  ) : null}
                                </View>
                                <Pressable
                                  accessibilityRole="button"
                                  disabled={Boolean(busyId)}
                                  onPress={() => void handleTestTool(server, tool.name)}
                                  style={styles.testBtn}
                                >
                                  <Text style={styles.testBtnText}>
                                    {testing ? '调用中…' : '试跑'}
                                  </Text>
                                </Pressable>
                              </View>
                            );
                          })
                        )}
                        {testResult && testResult.key.startsWith(`${server.id}:`) ? (
                          <View style={styles.testBox}>
                            <Text
                              style={[
                                styles.testTitle,
                                { color: testResult.ok ? palette.ok : palette.danger },
                              ]}
                            >
                              {testResult.ok ? '试跑返回：' : '试跑出错：'}
                            </Text>
                            <Text style={styles.testText} selectable>
                              {testResult.text}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = (t: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: t.palette.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    title: { fontSize: 17, fontWeight: '700', color: t.palette.text },
    body: { flex: 1 },
    scroll: { padding: space.md, gap: space.md, paddingBottom: space.xxl },
    noticeBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    noticeText: { fontSize: 12.5, color: t.palette.text, lineHeight: 18 },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      gap: space.sm,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    cardTitle: { fontSize: 15, fontWeight: '600', color: t.palette.text },
    cardSub: { fontSize: 12, color: t.palette.textFaint, marginTop: 2 },
    hint: { fontSize: 12.5, color: t.palette.textDim, lineHeight: 18 },
    label: { fontSize: 12, fontWeight: '600', color: t.palette.textDim },
    pillText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    clearLink: { fontSize: 12, color: t.palette.blue, fontWeight: '600' },
    tplRow: { gap: 6, paddingVertical: 2 },
    tplChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    tplChipText: { fontSize: 12, fontWeight: '600', color: t.palette.text },
    input: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: t.palette.text,
      fontSize: 13.5,
    },
    modeChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      backgroundColor: t.palette.glass,
    },
    modeChipText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    serverItem: {
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.palette.border,
      gap: 8,
    },
    serverName: { fontSize: 14, fontWeight: '600', color: t.palette.text },
    serverUrl: { fontSize: 11.5, fontFamily: font.mono, color: t.palette.textFaint },
    serverMeta: { fontSize: 11.5, lineHeight: 16 },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    actionBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glass,
    },
    actionBtnText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    toolsWrap: {
      backgroundColor: t.palette.glass,
      borderRadius: radius.md,
      padding: space.sm,
      gap: 8,
    },
    toolRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 4,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    toolName: { fontSize: 12.5, fontFamily: font.mono, fontWeight: '600', color: t.palette.text },
    toolBadge: { fontSize: 10, color: t.palette.textFaint },
    toolDesc: { fontSize: 11.5, color: t.palette.textDim, lineHeight: 16 },
    testBtn: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.sm,
      backgroundColor: t.palette.blueSoft,
    },
    testBtnText: { fontSize: 11, fontWeight: '600', color: t.palette.blue },
    testBox: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.sm,
      padding: 8,
      gap: 4,
    },
    testTitle: { fontSize: 11.5, fontWeight: '600' },
    testText: { fontSize: 11, fontFamily: font.mono, color: t.palette.textDim, lineHeight: 16 },
  });
