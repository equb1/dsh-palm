import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  discoverLanHosts,
  hostAvailable,
  requestLanPermission,
  type DiscoveredHost,
} from '../lib/host';
import { store, useStore } from './useStore';
import { Btn, IconButton, Pill } from './parts';
import { BrandIcon, type BrandIconName } from './components/BrandIcon';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from './SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';

type Tab = 'lan' | 'pair' | 'ssh';

export function ConnectScreen(): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const state = useStore();
  const kbScroll = useKeyboardScrollAssist();
  const host = state.host;
  const engine = state.engine;
  const booting = hostAvailable && engine.mode === 'starting-proot';

  const [tab, setTab] = React.useState<Tab>('lan');
  const [scanning, setScanning] = React.useState(false);
  const [lanHosts, setLanHosts] = React.useState<DiscoveredHost[]>([]);
  const [scanNote, setScanNote] = React.useState<string | null>(null);

  // 扫码/链接配对
  const [pairInput, setPairInput] = React.useState('');

  // SSH 远程连接 (对标 dsh-Go 远程主机模式)
  const [sshHost, setSshHost] = React.useState('');
  const [sshPort, setSshPort] = React.useState('22');
  const [sshUser, setSshUser] = React.useState('');
  const [sshRemotePort, setSshRemotePort] = React.useState('8788');

  const pct = engine.progress;
  const bootText =
    engine.error ||
    ((engine.host ?? host)?.phase || '完整引擎启动中') + (pct > 0 && pct < 100 ? ` · ${pct}%` : '');

  const scanLan = async (): Promise<void> => {
    if (scanning) return;
    setScanning(true);
    setScanNote(null);
    try {
      await requestLanPermission();
      const list = await discoverLanHosts(8000);
      setLanHosts(list);
      if (list.length === 0) {
        setScanNote('未发现运行中的电脑宿主。请确认电脑已执行 npm run engine 且在同一 Wi-Fi。');
      }
    } finally {
      setScanning(false);
    }
  };

  const pickHost = (item: DiscoveredHost): void => {
    const url = `ws://${item.host}:${item.port}/ws`;
    store.setUrl(url);
    setScanNote(`正在连接电脑宿主「${item.name}」(${item.host}:${item.port})…`);
    void store.connect(url);
  };

  const handleApplyPairLink = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    let targetWs = trimmed;

    // 解析 dshpalm://pair?url=http://192.168.1.100:8788&id=xxx
    if (trimmed.startsWith('dshpalm://pair')) {
      try {
        const query = trimmed.split('?')[1] || '';
        const params = new URLSearchParams(query);
        const httpUrl = params.get('url');
        if (httpUrl) {
          const u = new URL(httpUrl);
          targetWs = `ws://${u.hostname}:${u.port || 8788}/ws`;
        }
      } catch {}
    } else if (trimmed.startsWith('http://')) {
      targetWs = trimmed.replace('http://', 'ws://');
      if (!targetWs.endsWith('/ws')) targetWs = targetWs.replace(/\/$/, '') + '/ws';
    } else if (!trimmed.startsWith('ws://') && !trimmed.startsWith('wss://')) {
      targetWs = `ws://${trimmed}/ws`;
    }

    store.setUrl(targetWs);
    setScanNote(`正在连接: ${targetWs}`);
    void store.connect(targetWs);
  };

  return (
    <View style={styles.root}>
      <SmoothKeyboardAvoid
        style={{ flex: 1 }}
        scrollRef={kbScroll.scrollRef}
        scrollOffsetY={kbScroll.scrollOffsetY}
      >
        <ScrollView
          ref={kbScroll.scrollRef}
          onScroll={kbScroll.onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={styles.scrollOuter}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.content}>
            <View style={styles.headerRow}>
              {state.connectModalOpen ? (
                <IconButton icon="back" label="返回" onPress={() => store.closeConnectModal()} />
              ) : (
                <View style={{ width: 36 }} />
              )}
              <View style={styles.brandTitleWrap}>
                <Text style={styles.title}>连接电脑宿主</Text>
                <Text style={styles.subtitle}>跨端算力协同 · 互联互通</Text>
              </View>
              <View style={{ width: 36 }} />
            </View>

            {booting ? (
              <View style={styles.bootBox}>
                <Text style={styles.bootText}>{bootText}</Text>
                <Text style={styles.bootHint}>
                  手机本地完整引擎正在冷启动中，启动完成后也可直接使用。
                </Text>
              </View>
            ) : null}

            {/* 顶部分栏选择卡片 */}
            <View style={styles.tabRow}>
              <Pressable
                onPress={() => setTab('lan')}
                style={[styles.tabBtn, tab === 'lan' && styles.tabBtnActive]}
              >
                <BrandIcon name="orbit" size={13} color={tab === 'lan' ? palette.blue : palette.textDim} />
                <Text style={[styles.tabText, tab === 'lan' && styles.tabTextActive]}>局域网扫描</Text>
              </Pressable>
              <Pressable
                onPress={() => setTab('pair')}
                style={[styles.tabBtn, tab === 'pair' && styles.tabBtnActive]}
              >
                <BrandIcon name="laptop" size={13} color={tab === 'pair' ? palette.blue : palette.textDim} />
                <Text style={[styles.tabText, tab === 'pair' && styles.tabTextActive]}>扫码 / 链接</Text>
              </Pressable>
              <Pressable
                onPress={() => setTab('ssh')}
                style={[styles.tabBtn, tab === 'ssh' && styles.tabBtnActive]}
              >
                <BrandIcon name="terminal" size={13} color={tab === 'ssh' ? palette.blue : palette.textDim} />
                <Text style={[styles.tabText, tab === 'ssh' && styles.tabTextActive]}>SSH 远程</Text>
              </Pressable>
            </View>

            {/* Tab 1: 局域网扫描 */}
            {tab === 'lan' && (
              <View style={styles.panelBox}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="扫描局域网宿主"
                  onPress={() => void scanLan()}
                  style={({ pressed }) => [styles.scanBtn, pressed && styles.scanBtnPressed]}
                >
                  <BrandIcon name={scanning ? 'loader' : 'search'} size={15} color="#fff" />
                  <Text style={styles.scanText}>{scanning ? '正在高速扫描局域网…' : '扫描附近的电脑宿主'}</Text>
                </Pressable>

                {lanHosts.length > 0 ? (
                  <View style={styles.hostList}>
                    <Text style={styles.sectionTitle}>发现的电脑宿主：</Text>
                    {lanHosts.map((item) => (
                      <Pressable
                        key={`${item.id}:${item.host}:${item.port}`}
                        accessibilityRole="button"
                        accessibilityLabel={`连接宿主 ${item.name}`}
                        onPress={() => pickHost(item)}
                        style={({ pressed }) => [styles.hostRow, pressed && styles.hostRowPressed]}
                      >
                        <View style={styles.hostRowIcon}>
                          <BrandIcon name="laptop" size={18} color={palette.blue} />
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={styles.hostName} numberOfLines={1}>{item.name}</Text>
                          <Text style={styles.hostMeta} numberOfLines={1}>
                            {item.host}:{item.port}
                          </Text>
                        </View>
                        <Pill>
                          <Text style={styles.connectPillText}>连接</Text>
                        </Pill>
                      </Pressable>
                    ))}
                  </View>
                ) : null}

                {scanNote ? <Text style={styles.scanNote}>{scanNote}</Text> : null}
              </View>
            )}

            {/* Tab 2: 扫码与粘贴链接 */}
            {tab === 'pair' && (
              <View style={styles.panelBox}>
                <Text style={styles.inputTitle}>配对链接或 WebSocket 地址：</Text>
                <View style={styles.inputWrap}>
                  <TextInput
                    style={styles.input}
                    value={pairInput}
                    onChangeText={setPairInput}
                    placeholder="粘贴 dshpalm://pair... 或 ws://192.168.x.x:8788/ws"
                    placeholderTextColor={palette.textFaint}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
                <Btn
                  label="解析并连接"
                  kind="primary"
                  onPress={() => handleApplyPairLink(pairInput)}
                  disabled={!pairInput.trim()}
                />
                <Text style={styles.hintText}>
                  💡 提示：在电脑终端运行 npm run engine，控制台会输出紧凑二维码与配对链接。
                </Text>
              </View>
            )}

            {/* Tab 3: SSH 远程连接 (对标 dsh-Go) */}
            {tab === 'ssh' && (
              <View style={styles.panelBox}>
                <Text style={styles.inputTitle}>远程服务器 / 穿透主机地址：</Text>
                <View style={styles.rowInputs}>
                  <TextInput
                    style={[styles.input, { flex: 3 }]}
                    value={sshHost}
                    onChangeText={setSshHost}
                    placeholder="例如: ssh.myhost.com"
                    placeholderTextColor={palette.textFaint}
                    autoCapitalize="none"
                  />
                  <TextInput
                    style={[styles.input, { flex: 1 }]}
                    value={sshPort}
                    onChangeText={setSshPort}
                    placeholder="22"
                    keyboardType="number-pad"
                  />
                </View>

                <Text style={styles.inputTitle}>SSH 用户名：</Text>
                <TextInput
                  style={styles.input}
                  value={sshUser}
                  onChangeText={setSshUser}
                  placeholder="例如: ubuntu 或 root"
                  placeholderTextColor={palette.textFaint}
                  autoCapitalize="none"
                />

                <Text style={styles.inputTitle}>远端 DeepSeek 桥端口：</Text>
                <TextInput
                  style={styles.input}
                  value={sshRemotePort}
                  onChangeText={setSshRemotePort}
                  placeholder="8788"
                  keyboardType="number-pad"
                />

                <View style={styles.sshHintCard}>
                  <Text style={styles.sshHintTitle}>SSH 隧道映射命令：</Text>
                  <Text style={styles.sshCmd}>
                    {`ssh -N -L ${sshRemotePort}:127.0.0.1:${sshRemotePort} ${sshUser || 'user'}@${sshHost || 'host'} -p ${sshPort}`}
                  </Text>
                  <Text style={styles.sshHintText}>
                    在电脑或手机 Termux 执行上述端口转发后，直接连接 ws://127.0.0.1:{sshRemotePort}/ws 即可安全穿透内网！
                  </Text>
                </View>

                <Btn
                  label="连接 SSH 映射端点"
                  kind="primary"
                  onPress={() => {
                    const ws = `ws://127.0.0.1:${sshRemotePort}/ws`;
                    store.setUrl(ws);
                    void store.connect(ws);
                  }}
                />
              </View>
            )}

            {/* 历史最近连接 */}
            {state.remoteHost ? (
              <View style={styles.lastHost}>
                <View style={styles.lastHostIcon}>
                  <BrandIcon name="laptop" size={16} color={palette.blue} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.hostName} numberOfLines={1}>
                    {state.remoteHost.name}
                  </Text>
                  <Text style={styles.hostMeta} numberOfLines={1}>
                    {state.conn === 'connected' && state.engineKind === 'remote'
                      ? '当前连接中'
                      : `上次连通: ${new Date(state.remoteHost.lastSeenAt).toLocaleTimeString()}`}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重连上次的宿主"
                  onPress={() => void store.connect(state.remoteHost?.url)}
                  style={({ pressed }) => [styles.reconnect, pressed && styles.scanBtnPressed]}
                >
                  <Text style={styles.reconnectText}>重连</Text>
                </Pressable>
              </View>
            ) : null}

            {Boolean(state.error) ? (
              <View style={styles.errorCard}>
                <View style={styles.errorHeader}>
                  <Text style={styles.errorTitle}>连接遇到问题</Text>
                  <Pressable onPress={() => store.clearError()} hitSlop={8}>
                    <Text style={styles.errorDismiss}>✕</Text>
                  </Pressable>
                </View>
                <Text style={styles.errorBody}>{state.error}</Text>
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
    scrollOuter: {
      flexGrow: 1,
      paddingTop: topInset + space.sm,
      paddingBottom: space.xl,
    },
    content: {
      paddingHorizontal: space.md,
      gap: space.md,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    brandTitleWrap: {
      alignItems: 'center',
    },
    title: {
      fontSize: 18,
      fontWeight: '700',
      color: t.palette.text,
    },
    subtitle: {
      fontSize: 12,
      color: t.palette.textDim,
      marginTop: 2,
    },
    bootBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: 4,
    },
    bootText: {
      fontSize: 13,
      fontWeight: '600',
      color: t.palette.warn,
    },
    bootHint: {
      fontSize: 12,
      color: t.palette.textDim,
      lineHeight: 16,
    },
    tabRow: {
      flexDirection: 'row',
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.md,
      padding: 3,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    tabBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: space.sm,
      borderRadius: radius.sm,
    },
    tabBtnActive: {
      backgroundColor: t.palette.glassStrong,
    },
    tabText: {
      fontSize: 13,
      fontWeight: '500',
      color: t.palette.textDim,
    },
    tabTextActive: {
      color: t.palette.blue,
      fontWeight: '600',
    },
    panelBox: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: space.sm,
    },
    scanBtn: {
      backgroundColor: t.palette.blue,
      borderRadius: radius.md,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    scanBtnPressed: {
      opacity: 0.8,
    },
    scanText: {
      fontSize: 14,
      fontWeight: '600',
      color: '#fff',
    },
    scanNote: {
      fontSize: 12,
      color: t.palette.textDim,
      lineHeight: 16,
      textAlign: 'center',
      marginTop: space.xs,
    },
    sectionTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: t.palette.textDim,
      marginTop: space.xs,
    },
    hostList: {
      gap: space.xs,
      marginTop: space.xs,
    },
    hostRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      gap: space.sm,
    },
    hostRowPressed: {
      opacity: 0.75,
    },
    hostRowIcon: {
      width: 32,
      height: 32,
      borderRadius: radius.sm,
      backgroundColor: t.palette.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    hostName: {
      fontSize: 14,
      fontWeight: '600',
      color: t.palette.text,
    },
    hostMeta: {
      fontSize: 11,
      color: t.palette.textDim,
    },
    connectPillText: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.blue,
    },
    inputTitle: {
      fontSize: 13,
      fontWeight: '500',
      color: t.palette.text,
      marginTop: 4,
    },
    inputWrap: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    input: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      paddingHorizontal: space.sm,
      paddingVertical: 10,
      fontSize: 13,
      color: t.palette.text,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    rowInputs: {
      flexDirection: 'row',
      gap: space.sm,
    },
    hintText: {
      fontSize: 12,
      color: t.palette.textDim,
      lineHeight: 16,
      marginTop: space.xs,
    },
    sshHintCard: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: 4,
    },
    sshHintTitle: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.textDim,
    },
    sshCmd: {
      fontSize: 12,
      fontFamily: font.mono,
      color: t.palette.blue,
      backgroundColor: t.palette.bg,
      padding: space.xs,
      borderRadius: radius.xs,
    },
    sshHintText: {
      fontSize: 11,
      color: t.palette.textFaint,
      lineHeight: 15,
    },
    lastHost: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: space.sm,
    },
    lastHostIcon: {
      width: 28,
      height: 28,
      borderRadius: radius.sm,
      backgroundColor: t.palette.blueSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    reconnect: {
      backgroundColor: t.palette.glassStrong,
      paddingHorizontal: space.md,
      paddingVertical: 6,
      borderRadius: radius.sm,
    },
    reconnectText: {
      fontSize: 13,
      fontWeight: '600',
      color: t.palette.blue,
    },
    errorCard: {
      backgroundColor: t.palette.dangerSoft,
      borderRadius: radius.md,
      padding: space.sm,
      gap: 4,
    },
    errorHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    errorTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: t.palette.danger,
    },
    errorDismiss: {
      fontSize: 14,
      color: t.palette.danger,
    },
    errorBody: {
      fontSize: 12,
      color: t.palette.danger,
      lineHeight: 16,
    },
  });
