import React from 'react';
import { Clipboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  discoverLanHosts,
  hostAvailable,
  requestLanPermission,
  type DiscoveredHost,
} from '../lib/host';
import { QrScannerModal, qrScannerAvailable } from '../lib/qrScanner';
import { parsePcConnectInput } from '../lib/pcConnect';
import { store, useStore } from './useStore';
import { Btn, IconButton, Pill } from './parts';
import { BrandIcon } from './components/BrandIcon';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from './SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';

type Tab = 'lan' | 'pair' | 'remote';

function parsePairInputToWs(text: string): { targetUrl: string; pairCode?: string; isDirectDsh?: boolean } {
  const parsed = parsePcConnectInput(text);
  if (!parsed) return { targetUrl: '' };
  if (parsed.kind === 'dsh-web') {
    return { targetUrl: text.trim(), isDirectDsh: true };
  }
  return {
    targetUrl: parsed.wsUrl,
    ...(parsed.pairCode ? { pairCode: parsed.pairCode } : {}),
  };
}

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
  const [pairCodeInput, setPairCodeInput] = React.useState(state.pairCode || '');

  // 扫码 / 快捷输入
  const [qrOpen, setQrOpen] = React.useState(false);
  const [manualIp, setManualIp] = React.useState('');
  const [manualPort, setManualPort] = React.useState('8787');
  const [pairInput, setPairInput] = React.useState('');

  // 异地穿透 / Termux SSH 隧道
  const [remoteUrlInput, setRemoteUrlInput] = React.useState('');
  const [sshHelperOpen, setSshHelperOpen] = React.useState(false);
  const [sshHost, setSshHost] = React.useState('');
  const [sshPort, setSshPort] = React.useState('22');
  const [sshUser, setSshUser] = React.useState('');
  const [sshRemotePort, setSshRemotePort] = React.useState('8787');
  const [copiedCmd, setCopiedCmd] = React.useState(false);

  const syncPairCode = (code?: string): void => {
    const next = (code ?? pairCodeInput).trim();
    store.setPairCode(next);
  };

  const scanLan = React.useCallback(async (): Promise<void> => {
    if (scanning) return;
    setScanning(true);
    setScanNote(null);
    try {
      await requestLanPermission();
      const rawList = await discoverLanHosts(5000);
      const desktopList = rawList.filter((item) => item.kind !== 'phone');
      setLanHosts(desktopList);
      if (desktopList.length === 0) {
        setScanNote(
          '暂未扫到同一 Wi-Fi 下的电脑。若电脑已装桌面插件请确认处在同一局域网，或直接点「扫码」扫桌面端连接二维码 / 粘贴带 ?token= 的 DSH 地址直连。',
        );
      }
    } finally {
      setScanning(false);
    }
  }, [scanning]);

  React.useEffect(() => {
    if (hostAvailable) void scanLan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickHost = (item: DiscoveredHost): void => {
    syncPairCode();
    const url = `ws://${item.host}:${item.port}/ws`;
    store.setUrl(url);
    setScanNote(`正在连接电脑宿主「${item.name}」(${item.host}:${item.port})…`);
    void store.connect(url);
  };

  const handleApplyPairLink = (text: string): void => {
    const parsed = parsePairInputToWs(text);
    if (!parsed.targetUrl) return;
    if (parsed.pairCode) setPairCodeInput(parsed.pairCode);
    syncPairCode(parsed.pairCode ?? pairCodeInput);
    store.setUrl(parsed.targetUrl);
    setScanNote(parsed.isDirectDsh ? '正在以原生免脚本模式直连电脑 DSH…' : `正在连接: ${parsed.targetUrl}`);
    void store.connect(parsed.targetUrl);
  };

  const handleQuickIpConnect = (): void => {
    const hostText = manualIp.trim();
    const portNum = manualPort.trim() || '8787';
    if (!hostText) return;
    const raw = hostText.includes(':') ? hostText : `${hostText}:${portNum}`;
    handleApplyPairLink(raw);
  };

  const pct = engine.progress;
  const bootText =
    engine.error ||
    ((engine.host ?? host)?.phase || '完整引擎启动中') + (pct > 0 && pct < 100 ? ` · ${pct}%` : '');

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
                <Text style={styles.subtitle}>跨端算力协同 · 历史同步托管</Text>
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
                <Text style={[styles.tabText, tab === 'pair' && styles.tabTextActive]}>扫码 / 直连</Text>
              </Pressable>
              <Pressable
                onPress={() => setTab('remote')}
                style={[styles.tabBtn, tab === 'remote' && styles.tabBtnActive]}
              >
                <BrandIcon name="terminal" size={13} color={tab === 'remote' ? palette.blue : palette.textDim} />
                <Text style={[styles.tabText, tab === 'remote' && styles.tabTextActive]}>异地 / 穿透</Text>
              </Pressable>
            </View>

            {/* 配对码输入（所有模式共用，可选） */}
            <View style={styles.pairCodeRow}>
              <Text style={styles.pairCodeLabel}>6 位配对码（若电脑控制台有提示则填写）：</Text>
              <TextInput
                style={styles.pairCodeInput}
                value={pairCodeInput}
                onChangeText={(val) => {
                  setPairCodeInput(val);
                  store.setPairCode(val.trim());
                }}
                placeholder="无配对码可留空"
                placeholderTextColor={palette.textFaint}
                keyboardType="number-pad"
                maxLength={8}
              />
            </View>

            {/* Tab 1: 局域网扫描 + 扫码一体优先 */}
            {tab === 'lan' && (
              <View style={styles.panelBox}>
                {qrScannerAvailable ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="扫电脑二维码一键直连"
                    onPress={() => setQrOpen(true)}
                    style={({ pressed }) => [styles.scanBtn, pressed && styles.scanBtnPressed]}
                  >
                    <BrandIcon name="search" size={15} color="#fff" />
                    <Text style={styles.scanText}>扫一扫电脑二维码（免输地址 / 配对码）</Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="扫描局域网宿主"
                  onPress={() => void scanLan()}
                  style={({ pressed }) => [
                    qrScannerAvailable ? styles.hostRow : styles.scanBtn,
                    { justifyContent: 'center' },
                    pressed && styles.scanBtnPressed,
                  ]}
                >
                  <BrandIcon
                    name={scanning ? 'loader' : 'orbit'}
                    size={15}
                    color={qrScannerAvailable ? palette.blue : '#fff'}
                  />
                  <Text
                    style={
                      qrScannerAvailable
                        ? [styles.scanText, { color: palette.blue }]
                        : styles.scanText
                    }
                  >
                    {scanning ? '正在自动搜寻同一 Wi-Fi 的电脑…' : '重新扫描附近电脑'}
                  </Text>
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
                            {item.fingerprint ? ` · ${item.fingerprint.slice(0, 8)}` : ''}
                          </Text>
                        </View>
                        <Pill>
                          <Text style={styles.connectPillText}>连接</Text>
                        </Pill>
                      </Pressable>
                    ))}
                  </View>
                ) : (
                  <View style={styles.guideCard}>
                    <Text style={styles.guideTitle}>不用每次手动开脚本的两种连法：</Text>
                    <Text style={styles.guideItem}>
                      • <Text style={{ fontWeight: '600' }}>方案 A（零安装直连）</Text>：切到「扫码 / 直连」，贴入或扫码电脑 DSH 自带的 <Text style={styles.mono}>http(s)://.../?token=...</Text> 地址，无需任何插件/脚本。
                    </Text>
                    <Text style={styles.guideItem}>
                      • <Text style={{ fontWeight: '600' }}>方案 B（装一次插件永久自动连）</Text>：在电脑运行一次插件安装脚本写入 <Text style={styles.mono}>~/.dsh/plugins/dsh-plugin-palm</Text>，之后打开桌面版 DeepSeek 即自动在上方列表现身。
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="复制电脑端插件一次安装命令"
                      onPress={() => {
                        const cmd =
                          '$d="$env:USERPROFILE\\.dsh-palm";mkdir $d -Force|Out-Null;irm https://github.com/equb1/dsh-palm/releases/latest/download/install-plugin.ps1 -OutFile "$d\\install-plugin.ps1";powershell -ExecutionPolicy Bypass -File "$d\\install-plugin.ps1"';
                        Clipboard.setString(cmd);
                        setCopiedCmd(true);
                        setTimeout(() => setCopiedCmd(false), 2000);
                      }}
                      style={({ pressed }) => [styles.copyCmdBtn, pressed && { opacity: 0.78 }]}
                    >
                      <BrandIcon
                        name={copiedCmd ? 'check' : 'copy'}
                        size={13}
                        color={copiedCmd ? palette.ok : palette.blue}
                      />
                      <Text style={[styles.copyCmdText, copiedCmd && { color: palette.ok }]}>
                        {copiedCmd ? '已复制桌面插件一次安装命令' : '复制 Windows 插件一次安装命令（装完免开终端）'}
                      </Text>
                    </Pressable>
                  </View>
                )}

                {scanNote ? <Text style={styles.scanNote}>{scanNote}</Text> : null}
              </View>
            )}

            {/* Tab 2: 扫码 / 直连 */}
            {tab === 'pair' && (
              <View style={styles.panelBox}>
                {qrScannerAvailable ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="打开相机扫描二维码"
                    onPress={() => setQrOpen(true)}
                    style={({ pressed }) => [styles.scanBtn, pressed && styles.scanBtnPressed]}
                  >
                    <BrandIcon name="search" size={15} color="#fff" />
                    <Text style={styles.scanText}>打开相机扫描电脑二维码</Text>
                  </Pressable>
                ) : (
                  <View style={styles.guideCard}>
                    <Text style={styles.guideTitle}>当前安装包未内置相机扫码模块</Text>
                    <Text style={styles.guideItem}>
                      请安装 0.2.9+ 原生安装包启用相机扫一扫；当前可直接使用下方「电脑 IP + 端口」或粘贴配对链接秒连。
                    </Text>
                  </View>
                )}

                <Text style={styles.inputTitle}>方法一：输入电脑局域网 IP + 端口</Text>
                <View style={styles.rowInputs}>
                  <TextInput
                    style={[styles.input, { flex: 3 }]}
                    value={manualIp}
                    onChangeText={setManualIp}
                    placeholder="电脑 IP，如 192.168.1.105"
                    placeholderTextColor={palette.textFaint}
                    autoCapitalize="none"
                    keyboardType="numbers-and-punctuation"
                  />
                  <TextInput
                    style={[styles.input, { flex: 1 }]}
                    value={manualPort}
                    onChangeText={setManualPort}
                    placeholder="8787"
                    placeholderTextColor={palette.textFaint}
                    keyboardType="number-pad"
                  />
                </View>
                <Btn
                  label="直接连接该电脑"
                  kind="primary"
                  onPress={handleQuickIpConnect}
                  disabled={!manualIp.trim()}
                />

                <Text style={[styles.inputTitle, { marginTop: 8 }]}>
                  方法二：粘贴原生 DSH 地址（/?token=...）或配对链接
                </Text>
                <TextInput
                  style={styles.input}
                  value={pairInput}
                  onChangeText={setPairInput}
                  placeholder="http(s)://.../?token=... 或 dshpalm://pair?..."
                  placeholderTextColor={palette.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Btn
                  label="解析链接并连接"
                  kind="ghost"
                  onPress={() => handleApplyPairLink(pairInput)}
                  disabled={!pairInput.trim()}
                />

                {scanNote ? <Text style={styles.scanNote}>{scanNote}</Text> : null}
              </View>
            )}

            {/* Tab 3: 异地 / 内网穿透（诚实方案） */}
            {tab === 'remote' && (
              <View style={styles.panelBox}>
                <Text style={styles.inputTitle}>异地直连（Tailscale / ZeroTier / 内网穿透地址）：</Text>
                <Text style={styles.hintText}>
                  在外网使用时，只需让电脑与手机同处 Tailscale/ZeroTier 组网，或用 Cloudflare Tunnel / FRP 映射电脑 8787 端口，把地址贴在下方即可。
                </Text>
                <TextInput
                  style={styles.input}
                  value={remoteUrlInput}
                  onChangeText={setRemoteUrlInput}
                  placeholder="如 100.64.0.8:8787 或 wss://my-pc.trycloudflare.com/ws"
                  placeholderTextColor={palette.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Btn
                  label="连接异地电脑宿主"
                  kind="primary"
                  onPress={() => handleApplyPairLink(remoteUrlInput)}
                  disabled={!remoteUrlInput.trim()}
                />

                <Pressable
                  onPress={() => setSshHelperOpen((v) => !v)}
                  style={styles.collapseToggle}
                >
                  <Text style={styles.collapseToggleText}>
                    {sshHelperOpen ? '▾ 收起 Termux SSH 端口转发助手（进阶）' : '▸ 进阶：通过 Termux SSH 隧道连接（展开）'}
                  </Text>
                </Pressable>

                {sshHelperOpen ? (
                  <View style={styles.sshCard}>
                    <Text style={styles.sshHintText}>
                      说明：App 本身未内置 SSH 客户端，以下参数仅用于帮你生成转发命令。请先在手机 Termux 安装 openssh 并执行生成的命令，再点击下方按钮连接本地转发端口。
                    </Text>
                    <View style={styles.rowInputs}>
                      <TextInput
                        style={[styles.input, { flex: 3 }]}
                        value={sshHost}
                        onChangeText={setSshHost}
                        placeholder="公网服务器 / 域名"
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
                    <View style={styles.rowInputs}>
                      <TextInput
                        style={[styles.input, { flex: 2 }]}
                        value={sshUser}
                        onChangeText={setSshUser}
                        placeholder="SSH 用户名"
                        placeholderTextColor={palette.textFaint}
                        autoCapitalize="none"
                      />
                      <TextInput
                        style={[styles.input, { flex: 1 }]}
                        value={sshRemotePort}
                        onChangeText={setSshRemotePort}
                        placeholder="8787"
                        keyboardType="number-pad"
                      />
                    </View>
                    <Text selectable style={styles.sshCmd}>
                      {`ssh -N -L ${sshRemotePort}:127.0.0.1:${sshRemotePort} ${sshUser || 'user'}@${sshHost || 'host'} -p ${sshPort || '22'}`}
                    </Text>
                    <Btn
                      label={`我已在 Termux 转发 · 连接 127.0.0.1:${sshRemotePort}`}
                      kind="ghost"
                      onPress={() => {
                        syncPairCode();
                        const ws = `ws://127.0.0.1:${sshRemotePort.trim() || '8787'}/ws`;
                        store.setUrl(ws);
                        void store.connect(ws, { allowLoopbackRemote: true });
                      }}
                    />
                  </View>
                ) : null}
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

      {qrOpen ? (
        <QrScannerModal
          onClose={() => setQrOpen(false)}
          onScanned={(data) => {
            setQrOpen(false);
            setPairInput(data);
            handleApplyPairLink(data);
          }}
        />
      ) : null}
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
    pairCodeRow: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: 6,
    },
    pairCodeLabel: {
      fontSize: 12,
      color: t.palette.textDim,
    },
    pairCodeInput: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.sm,
      paddingHorizontal: space.sm,
      paddingVertical: 8,
      fontSize: 14,
      fontFamily: font.mono,
      color: t.palette.text,
      borderWidth: 1,
      borderColor: t.palette.border,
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
      lineHeight: 17,
      textAlign: 'center',
      marginTop: space.xs,
    },
    guideCard: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: 4,
    },
    guideTitle: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.text,
    },
    guideItem: {
      fontSize: 12,
      color: t.palette.textDim,
      lineHeight: 17,
    },
    mono: {
      fontFamily: font.mono,
      color: t.palette.blue,
    },
    copyCmdBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      marginVertical: 4,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: radius.sm,
      backgroundColor: t.palette.blueSoft,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    copyCmdText: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.blue,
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
      lineHeight: 17,
    },
    collapseToggle: {
      marginTop: space.xs,
      paddingVertical: 6,
    },
    collapseToggleText: {
      fontSize: 12,
      fontWeight: '600',
      color: t.palette.blue,
    },
    sshCard: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
      gap: space.sm,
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
      lineHeight: 16,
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
