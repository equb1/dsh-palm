/**
 * M1 实验室 · 轻引擎。
 *
 * 两件事放在一个页面里，因为它们回答的是同一个问题：「不用 proot，
 * 手机自己能不能干活」。
 *
 *  1. 工作区自检：just-bash 通过 IFileSystem 适配器操作真实目录；
 *  2. 轻引擎：进程内的 agent loop，连上之后主界面完全一样。
 */
import React from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { loadAccountToken } from '../lib/accountToken';
import {
  loadLightConfig,
  runWorkspaceSelfCheck,
  saveLightConfig,
  type LightEngineSetup,
  type WorkspaceSelfCheck,
} from '../lib/light';
import { DEEPSEEK_DEFAULT, normalizeResponseFormat, normalizeSetup, setupProblem } from '../engine/light/config';
import type { ImageResponseFormat } from '../engine/light/types';
import { Btn, Card, IconButton, Mono, Pill } from './parts';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';
import { useStore, store } from './useStore';
import { SmoothKeyboardAvoid, useKeyboardScrollAssist } from './SmoothKeyboardAvoid';

const RESPONSE_FORMATS: Array<{ value: ImageResponseFormat; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'b64_json', label: 'Base64' },
  { value: 'url', label: '图片 URL' },
];

export function LightEngineScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const kbScroll = useKeyboardScrollAssist();
  const [baseURL, setBaseURL] = React.useState(DEEPSEEK_DEFAULT.baseURL);
  const [model, setModel] = React.useState(DEEPSEEK_DEFAULT.model);
  const [apiKey, setApiKey] = React.useState('');
  const [showKey, setShowKey] = React.useState(false);
  const [imageBaseURL, setImageBaseURL] = React.useState('');
  const [imageModel, setImageModel] = React.useState('');
  const [imageApiKey, setImageApiKey] = React.useState('');
  const [imageSize, setImageSize] = React.useState('1024x1024');
  const [imageResponseFormat, setImageResponseFormat] = React.useState<ImageResponseFormat>('auto');
  const [note, setNote] = React.useState<string | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [check, setCheck] = React.useState<WorkspaceSelfCheck | null>(null);
  const [connecting, setConnecting] = React.useState(false);
  const [accountToken, setAccountToken] = React.useState<string | null>(null);

  React.useEffect(() => {
    void loadAccountToken().then(setAccountToken);
    void loadLightConfig().then((config) => {
      if (!config) return;
      setBaseURL(config.baseURL);
      setModel(config.model);
      setApiKey(config.apiKey);
      if (config.imageBaseURL) setImageBaseURL(config.imageBaseURL);
      if (config.imageModel) setImageModel(config.imageModel);
      if (config.imageApiKey) setImageApiKey(config.imageApiKey);
      if (config.imageSize) setImageSize(config.imageSize);
      if (config.imageResponseFormat) {
        setImageResponseFormat(normalizeResponseFormat(config.imageResponseFormat));
      }
    });
  }, []);

  const setup: LightEngineSetup = normalizeSetup({
    baseURL,
    model,
    apiKey,
    providerName: DEEPSEEK_DEFAULT.providerName,
    imageBaseURL,
    imageModel,
    imageApiKey,
    imageSize,
    imageResponseFormat,
  });

  const runCheck = async (): Promise<void> => {
    if (checking) return;
    setChecking(true);
    setNote(null);
    try {
      const result = await runWorkspaceSelfCheck();
      setCheck(result);
      const failed = result.results.filter((item) => item.exitCode !== 0).length;
      setNote(
        failed === 0
          ? `${result.results.length} 条命令全部成功，共 ${result.totalMs}ms`
          : `${failed} 条命令失败，看下面的退出码`,
      );
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  const connect = async (): Promise<void> => {
    const problem = setupProblem(setup);
    if (problem) {
      setNote(problem);
      return;
    }
    setConnecting(true);
    setNote('正在创建工作区并连接…');
    await store.connectLight(setup);
    setConnecting(false);
    const snapshot = store.getSnapshot();
    if (snapshot.conn === 'connected' && snapshot.engineKind === 'light') {
      await saveLightConfig(setup);
      setNote('已连上快速模式，回到主界面开始聊。');
      onClose();
    } else {
      setNote(snapshot.error ?? '连接失败');
    }
  };

  const connectAccount = async (): Promise<void> => {
    if (!accountToken) return;
    setConnecting(true);
    setNote('正在用 DeepSeek 账号连接…');
    await store.connectLight({
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      providerName: 'DeepSeek 账号',
      authMode: 'account',
      authToken: accountToken,
    });
    setConnecting(false);
    const snapshot = store.getSnapshot();
    if (snapshot.conn === 'connected' && snapshot.engineKind === 'light') {
      await saveLightConfig({
        baseURL: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-chat',
        providerName: 'DeepSeek 账号',
        authMode: 'account',
      });
      setNote('已用 DeepSeek 账号连上快速模式。');
      onClose();
    } else {
      setNote(snapshot.error ?? '连接失败');
    }
  };

  const fillDefault = (): void => {
    setBaseURL(DEEPSEEK_DEFAULT.baseURL);
    setModel(DEEPSEEK_DEFAULT.model);
  };

  const connected = state.conn === 'connected' && state.engineKind === 'light';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回" onPress={onClose} />
        <Text style={styles.title}>快速模式渠道</Text>
        <Pill style={{ marginLeft: 'auto' }}>
          <Text style={[styles.status, connected && { color: palette.ok }]}>
            {connected ? '已连接' : state.conn === 'connecting' ? '连接中' : '未连接'}
          </Text>
        </Pill>
      </View>

      <SmoothKeyboardAvoid
        style={{ flex: 1 }}
        scrollRef={kbScroll.scrollRef}
        scrollOffsetY={kbScroll.scrollOffsetY}
      >
        <ScrollView
          ref={kbScroll.scrollRef}
          onScroll={kbScroll.onScroll}
          scrollEventThrottle={8}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {!connected ? (
            <Card>
              <View style={styles.rowTop}>
                <Text style={styles.cardTitle}>
                  {accountToken ? '用 DeepSeek 账号连接' : '先配一个模型渠道'}
                </Text>
                <Pill>
                  <Text style={styles.badge}>{accountToken ? '已登录' : '必填'}</Text>
                </Pill>
              </View>
              <Text style={styles.hint}>
                {accountToken
                  ? '检测到 dsh 账号已登录，快速模式可以直接复用账号 token，不需要再填 API Key。'
                  : '快速模式不依赖 dsh 账号，需要一个 OpenAI 兼容渠道：Base URL、模型、API Key。没有 Key 也可以先用完整模式。'}
              </Text>
              <View style={styles.actions}>
                {accountToken ? (
                  <Btn
                    label={connecting ? '连接中…' : '用账号连接'}
                    onPress={() => void connectAccount()}
                    disabled={connecting}
                    style={{ flex: 1.2 }}
                  />
                ) : (
                  <Btn
                    label="去登录 DeepSeek 账号"
                    kind="ghost"
                    onPress={() => store.openSettingsPage('account')}
                    style={{ flex: 1.2 }}
                  />
                )}
                <Btn
                  label="先用完整模式"
                  kind="ghost"
                  onPress={() => void store.skipLightSetup()}
                  style={{ flex: 1 }}
                />
              </View>
            </Card>
          ) : null}

          <Card>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>1 · 工作区自检</Text>
              <Pill>
                <Text style={styles.badge}>IFileSystem</Text>
              </Pill>
            </View>
            <Text style={styles.hint}>
              just-bash 通过 expo-file-system 适配器操作真实目录：建文件、读文件、递归 grep、再删掉。
              这就是 docs/25 里「下一步」那条 IFileSystem 适配。
            </Text>
            {check ? (
              <>
                <Mono style={styles.rootLabel}>{check.root}</Mono>
                <Text style={styles.hint}>
                  {check.kind} 后端 · {check.results.length} 条命令 · {check.totalMs}ms
                </Text>
              </>
            ) : null}
            <View style={styles.actions}>
              <Btn
                label={checking ? '运行中…' : '运行自检'}
                onPress={() => void runCheck()}
                disabled={checking}
                style={{ flex: 1 }}
              />
            </View>
            {check?.results.map((item, index) => (
              <View key={index} style={styles.result}>
                <Text style={styles.command}>{item.command}</Text>
                <View style={styles.kv}>
                  <Text style={styles.k}>{item.exitCode === 0 ? '成功' : '失败'}</Text>
                  <Text style={[styles.v, item.exitCode !== 0 && { color: palette.danger }]}>
                    {item.ms}ms · exit {item.exitCode}
                  </Text>
                </View>
                {item.out ? <Text style={styles.out}>{item.out}</Text> : null}
                {item.error ? <Text style={styles.errorText}>{item.error}</Text> : null}
              </View>
            ))}
          </Card>

          <Card>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>2 · 模型</Text>
              <Pill>
                <Text style={styles.badge}>OpenAI 兼容</Text>
              </Pill>
            </View>
            <Text style={styles.hint}>
              快速模式自带 agent loop：会话 / 流式 / 审批 / 提问，工具是 bash + 读写文件 + 提问。
              Key 只存本机 SecureStore，不经过宿主。
            </Text>

            <Text style={styles.label}>Base URL</Text>
            <TextInput
              style={styles.input}
              value={baseURL}
              onChangeText={setBaseURL}
              placeholder="https://api.deepseek.com/v1"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="模型 Base URL"
            />

            <Text style={styles.label}>模型</Text>
            <TextInput
              style={styles.input}
              value={model}
              onChangeText={setModel}
              placeholder="deepseek-chat"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="模型名"
            />

            <Text style={styles.label}>API Key</Text>
            <View style={styles.keyRow}>
              <TextInput
                style={[styles.input, styles.keyInput]}
                value={apiKey}
                onChangeText={setApiKey}
                placeholder="sk-…"
                placeholderTextColor={palette.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={!showKey}
                accessibilityLabel="API Key"
              />
              <Btn label={showKey ? '隐藏' : '显示'} kind="ghost" onPress={() => setShowKey((v) => !v)} />
            </View>

            <Text style={styles.hint}>
              手机端默认限额：单条命令 30s 超时、输出截断 24k 字符、循环/命令数有上限。
            </Text>
          </Card>

          <Card>
            <View style={styles.rowTop}>
              <Text style={styles.cardTitle}>3 · 生图（可选）</Text>
              <Pill>
                <Text style={styles.badge}>images/generations</Text>
              </Pill>
            </View>
            <Text style={styles.hint}>
              官方 DeepSeek 账号没有图像模型，要另配一个 OpenAI 兼容的生图渠道；不配的话
              generate_image 会直接说"没配置"，不会假装画了。三项要么全填，要么全空。
            </Text>

            <Text style={styles.label}>生图 Base URL</Text>
            <TextInput
              style={styles.input}
              value={imageBaseURL}
              onChangeText={setImageBaseURL}
              placeholder="https://api.openai.com/v1（可留空）"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="生图 Base URL"
            />

            <Text style={styles.label}>生图模型</Text>
            <TextInput
              style={styles.input}
              value={imageModel}
              onChangeText={setImageModel}
              placeholder="gpt-image-1 / flux-schnell …（可留空）"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="生图模型"
            />

            <Text style={styles.label}>生图 API Key</Text>
            <TextInput
              style={styles.input}
              value={imageApiKey}
              onChangeText={setImageApiKey}
              placeholder="sk-…（可留空）"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              accessibilityLabel="生图 API Key"
            />

            <Text style={styles.label}>尺寸</Text>
            <TextInput
              style={styles.input}
              value={imageSize}
              onChangeText={setImageSize}
              placeholder="1024x1024"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="生图尺寸"
            />

            <Text style={styles.label}>返回格式</Text>
            <View style={styles.formatRow}>
              {RESPONSE_FORMATS.map((format) => {
                const active = imageResponseFormat === format.value;
                return (
                  <Pressable
                    key={format.value}
                    accessibilityRole="button"
                    accessibilityLabel={`生图返回格式 ${format.label}`}
                    accessibilityState={{ selected: active }}
                    onPress={() => setImageResponseFormat(format.value)}
                    style={({ pressed }) => [
                      styles.format,
                      active && styles.formatActive,
                      pressed && { opacity: 0.75 },
                    ]}
                  >
                    <Text style={[styles.formatText, active && styles.formatTextActive]}>
                      {format.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.hint}>
              「自动」不传 response_format，b64 和 url 两种返回都接受；老网关不认这个字段时也选自动。
            </Text>
          </Card>

          <View style={styles.actions}>
            <Btn label="填入 DeepSeek 默认" kind="ghost" onPress={fillDefault} style={{ flex: 1 }} />
            <Btn
              label={connecting ? '连接中…' : '连接快速模式'}
              onPress={() => void connect()}
              disabled={connecting || Platform.OS === 'web'}
              style={{ flex: 1.2 }}
            />
          </View>
          {Platform.OS === 'web' ? (
            <Text style={styles.hint}>web 上没有真实工作区，请在 Android 真机上试。</Text>
          ) : null}

          {note ? <Text style={styles.note}>{note}</Text> : null}

          <Text style={styles.footer}>
            连接后主界面不变：会话、流式、审批、提问都走同一份协议。工具：bash / read_file /
            write_file / list_dir / create_docx / create_xlsx / read_docx / read_xlsx /
            generate_image / ask_user_question。
          </Text>
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
  status: { color: c.textDim, fontSize: 12, fontWeight: '600' },
  scroll: { padding: space.lg, gap: 12, paddingBottom: space.xxl },
  cardTitle: { color: c.text, fontSize: 15, fontWeight: '700', flex: 1 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badge: { color: c.textDim, fontSize: 11, fontWeight: '600' },
  hint: { color: c.textDim, fontSize: 12, lineHeight: 17 },
  label: { color: c.textDim, fontSize: 12, marginTop: 2 },
  input: {
    minHeight: 42,
    borderRadius: radius.md,
    backgroundColor: c.bgElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    paddingHorizontal: 12,
    color: c.text,
    fontSize: 14,
  },
  keyRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  keyInput: { flex: 1 },
  formatRow: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: radius.sm,
    backgroundColor: c.glassStrong,
  },
  format: {
    flex: 1,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.xs,
  },
  formatActive: { backgroundColor: c.bg },
  formatText: { color: c.textDim, fontSize: 13 },
  formatTextActive: { color: c.text, fontWeight: '600' },
  rootLabel: { color: c.textDim, fontFamily: font.mono, fontSize: 11 },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: 4 },
  result: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    backgroundColor: c.bgElevated,
    padding: space.sm,
    gap: 4,
  },
  command: { color: c.text, fontFamily: font.mono, fontSize: 11.5 },
  kv: { flexDirection: 'row', justifyContent: 'space-between' },
  k: { color: c.textDim, fontSize: 11 },
  v: { color: c.textDim, fontSize: 11, fontWeight: '600' },
  out: {
    color: c.textDim,
    fontFamily: font.mono,
    fontSize: 11,
    backgroundColor: c.glass,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  errorText: { color: c.danger, fontFamily: font.mono, fontSize: 11 },
  note: { color: c.textDim, fontSize: 12, paddingHorizontal: 2 },
  footer: { color: c.textFaint, fontSize: 11.5, lineHeight: 17, paddingHorizontal: 2 },
});
