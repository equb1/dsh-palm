import React from 'react';
import {
  Animated,
  BackHandler,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import type { SessionSummary } from '../protocol';
import type { AttachmentKind } from '../lib/attachments/types';
import { showAppDialog, showToast } from '../lib/uiDialog';
import { store, useStore } from './useStore';
import { IconButton } from './parts';
import {
  BrandIcon,
  BrandMark,
  EmptyState,
  RotatingHint,
  ScreenshotPromptBanner,
  TypewriterText,
} from './components';
import { VoiceFeedbackCard } from './components/VoiceFeedbackCard';
import { useStackPressRetentionOffset } from './components/ScreenStack';
import { SessionDrawer } from './SessionDrawer';
import { ModelSheet } from './ModelSheet';
import { SkillPickerSheet } from './SkillPickerSheet';
import { Composer } from './Composer';
import { findMatchingSkill } from '../lib/skillsCore';
import { shouldShowComposerPresets } from './composerPresets';
import { SmoothKeyboardAvoid } from './SmoothKeyboardAvoid';
import { modelReadiness } from '../lib/readiness';
import {
  HOME_COMMAND_HINT,
  looksLikeCommand,
  parseSlashCommand,
  UNKNOWN_COMMAND_HINT,
  type CommandDef,
} from '../lib/commands';
import { buildPlanPrompt, markNextStartPlan } from '../lib/planMode';
import {
  findHomeCapability,
  HOME_CAPABILITIES,
  visibleHomeCapabilities,
} from '../lib/homeSkills';
import { motion, radius, space, topInset, useTheme, useThemedStyles, type Palette, type Theme } from './theme';
import { DRAWER_WIDTH, drawerProgress, shouldOpenDrawer } from './drawerGeometry';

const HOME_HINTS = [
  '帮我把刚才的会议要点整理成一份周报…',
  '分析一下上传的表格，画张趋势图…',
  '写一段 Python 脚本处理工作区里的文件…',
  '或者直接从下面选一个预设开始',
] as const;

function relTime(ts: number): string {
  const min = Math.round((Date.now() - ts) / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.round(hour / 24);
  if (day === 1) return '昨天';
  if (day < 7) return `${day} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${d.getDate()}`;
}

function statusTones(c: Palette): Record<string, { label: string; color: string; bg: string }> {
  return {
    running: { label: '生成中', color: c.blue, bg: c.blueSoft },
    waiting_approval: { label: '待确认', color: c.warn, bg: c.warnSoft },
    error: { label: '出错', color: c.danger, bg: c.dangerSoft },
  };
}

function StatusTag({ s }: { s: SessionSummary }): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();
  const tone = statusTones(palette)[s.status];
  if (!tone) return null;
  return (
    <View style={[styles.tag, { backgroundColor: tone.bg }]}>
      <Text style={[styles.tagText, { color: tone.color }]}>{tone.label}</Text>
    </View>
  );
}

export function HomeScreen(): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();
  const [draft, setDraft] = React.useState('');
  const [planMode, setPlanMode] = React.useState(false);
  const [localRuntimeMode, setLocalRuntimeMode] = React.useState(false);
  const [skillSheetOpen, setSkillSheetOpen] = React.useState(false);
  const [capabilityPage, setCapabilityPage] = React.useState(0);
  const [activeCapabilityId, setActiveCapabilityId] = React.useState<string | null>(null);
  const [localFocusNonce, setLocalFocusNonce] = React.useState(0);
  const [drawer, setDrawer] = React.useState(false);
  const lastVoiceSeqRef = React.useRef(state.voiceResult?.seq ?? 0);

  React.useEffect(() => {
    const res = state.voiceResult;
    if (!res || res.seq <= lastVoiceSeqRef.current) return;
    lastVoiceSeqRef.current = res.seq;
    if (state.currentId) return;
    setDraft((prev) => (prev.trim() ? `${prev.trimEnd()} ${res.text}` : res.text));
  }, [state.voiceResult, state.currentId]);
  // 抽屉 0→1 进度；首页主体同步轻微右移，形成“推开”而不是一张死板的面板。
  const drawerAnim = React.useRef(new Animated.Value(0)).current;

  // 抽屉 0/1 的唯一动画 owner；SessionDrawer 只消费这个 progress。
  //
  // 不要用 stopAnimation(callback) 再起 spring：某些 RN/Android 组合下回调
  // 不触发，抽屉会正好停在松手时的宽度。这里直接起 spring，并挂一个兜底：
  // 700ms 后无条件 stopAnimation + setValue 到端点，保证绝不停在半开位置。
  const drawerWatchdog = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerAnimation = React.useRef<Animated.CompositeAnimation | null>(null);

  const animateDrawer = React.useCallback(
    (open: boolean) => {
      const target = open ? 1 : 0;
      if (drawerWatchdog.current) clearTimeout(drawerWatchdog.current);
      drawerAnimation.current?.stop();
      const animation = Animated.spring(drawerAnim, {
        toValue: target,
        ...motion.spring.sheet,
        useNativeDriver: true,
      });
      drawerAnimation.current = animation;
      animation.start();
      drawerWatchdog.current = setTimeout(() => {
        drawerWatchdog.current = null;
        // 硬收敛：即使 spring 被手势/子视图/原生驱动异常打断，也落到 0 或 1。
        drawerAnim.stopAnimation();
        drawerAnim.setValue(target);
      }, 700);
    },
    [drawerAnim],
  );

  // 松手/手势中断时无条件把抽屉送到 0 或 1：drawer 状态没翻转时 effect 不会
  // 重跑，只改状态会让面板停在任意宽度。
  const settleDrawer = animateDrawer;

  // 语音按住说话期间禁止首页侧滑抽屉抢占手势
  const recordingVoiceRef = React.useRef(state.recordingVoice);
  recordingVoiceRef.current = state.recordingVoice;

  // 左侧滑动手势唤出抽屉（采用 Capture 阶段优先拦截，不受 ScrollView 抢事件影响）
  const homePanResponder = React.useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (evt, gesture) =>
          !drawer &&
          !recordingVoiceRef.current &&
          gesture.dx > 14 &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.3,
        onMoveShouldSetPanResponder: (evt, gesture) =>
          !drawer &&
          !recordingVoiceRef.current &&
          gesture.dx > 14 &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.3,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          drawerAnim.stopAnimation();
        },
        onPanResponderMove: (_evt, gesture) => {
          drawerAnim.setValue(drawerProgress(gesture.dx, DRAWER_WIDTH));
        },
        onPanResponderRelease: (_evt, gesture) => {
          const next = drawerProgress(gesture.dx, DRAWER_WIDTH);
          const open = shouldOpenDrawer(next, gesture.vx);
          setDrawer(open);
          settleDrawer(open);
        },
        onPanResponderTerminate: () => {
          setDrawer(false);
          settleDrawer(false);
        },
      }),
    [drawer, drawerAnim, settleDrawer],
  );

  // 抽屉开/关状态变化时驱动同一个动画函数（含 700ms 硬收敛兜底）。
  React.useEffect(() => {
    animateDrawer(drawer);
  }, [drawer, animateDrawer]);

  React.useEffect(
    () => () => {
      if (drawerWatchdog.current) clearTimeout(drawerWatchdog.current);
      drawerAnimation.current?.stop();
    },
    [],
  );

  // 从系统分享菜单进来的文字：填进输入框（只填一次；回前台再分享也生效）
  React.useEffect(() => {
    const shared = store.takeShareText();
    if (shared) setDraft((d) => (d.trim().length > 0 ? d : shared));
  }, [state.pendingShare?.text]);

  React.useEffect(() => {
    if (!drawer) return;
    const onBackPress = (): boolean => {
      setDrawer(false);
      return true;
    };
    const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
    return () => sub.remove();
  }, [drawer]);

  const presets = state.caps?.presets ?? [];
  const preset = presets.find((p) => p.id === state.draftPresetId) ?? presets[0];
  const activeModel = state.defaultModel;
  const activeModelOption =
    state.models.find((m) => m.provider === activeModel?.provider && m.id === activeModel?.model) ??
    state.models.find((m) => activeModel?.model && m.id === activeModel.model);
  const rawEffortId = activeModel?.reasoningEffort ?? activeModelOption?.defaultEffort;
  const effortName =
    activeModelOption?.efforts?.find((e) => e.id === rawEffortId)?.name ??
    (rawEffortId ? rawEffortId.charAt(0).toUpperCase() + rawEffortId.slice(1) : undefined);
  const modelLabel = `${(activeModelOption?.name ?? activeModel?.model ?? '模型').replace(/^DeepSeek-?/i, '')}${
    effortName ? ' · ' + effortName : ''
  }`;
  const hasText = draft.trim().length > 0;

  // 首装解压 + 本地运行环境按需启动期间展示顶部状态胶囊；常规待机完全无感，不暴露模式切换
  const engine = state.engine;
  const booting = engine.mode === 'starting-proot';
  const bootHost = engine.host ?? state.host;
  const bootPct = engine.progress > 0 ? engine.progress : (bootHost?.progress ?? 0);
  const remoteLink = engine.link === 'remote';
  const runtimeActive = !remoteLink && engine.mode === 'full';
  const showRuntimePill = booting || remoteLink || runtimeActive;
  const runtimePillLabel = booting
    ? bootPct > 0 && bootPct < 100
      ? `本地运行环境 ${bootPct}%`
      : '加载本地运行环境'
    : remoteLink
      ? '电脑'
      : '本地运行环境';
  const readiness = modelReadiness({
    accountStatus: state.account?.status,
    credentials: state.credentials,
    providers: state.providers,
    engineKind: state.engineKind,
    lightReady: engine.lightReady,
  });
  /** 连上了但没有可用模型：状态点必须是橙的，不能假绿 */
  const connectedWithoutModel =
    state.conn === 'connected' && !readiness.modelReady && state.engineKind !== 'remote';
  const showModelSetup =
    !readiness.modelReady &&
    state.engineKind !== 'remote' &&
    (state.conn === 'connected' || Boolean(engine.error) || !engine.lightReady);
  const modelSetupText = readiness.providerName
    ? `当前渠道 ${readiness.providerName} 还没配好 · 点这里检查 ›`
    : state.conn === 'connected'
      ? '还没有可用模型：登录 DeepSeek 账号或配置第三方模型 · 点此设置 ›'
      : '尚未登录账号或配置模型 · 点此设置 ›';

  const connColor =
    state.conn === 'connected'
      ? connectedWithoutModel
        ? palette.warn
        : palette.ok
      : state.conn === 'reconnecting' || booting
        ? palette.warn
        : palette.danger;

  const executeHomeCommand = (command: CommandDef): void => {
    if (command.disabled) {
      store.setError(command.hint ?? '该命令暂不可用');
      return;
    }
    switch (command.id) {
      case 'plan':
        setPlanMode((v) => !v);
        return;
      case 'local':
        if (state.engine.mode === 'full' && !localRuntimeMode) {
          void store.exitLocalRuntimeForCurrent();
        } else {
          setLocalRuntimeMode((v) => !v);
        }
        return;
      case 'model':
        store.openModelSheet();
        return;
      case 'permission':
        store.setError('请点输入框上方的权限胶囊切换权限');
        return;
      case 'skill':
        setSkillSheetOpen(true);
        return;
      case 'compact':
      case 'export':
        store.setError(command.hint ?? HOME_COMMAND_HINT);
        return;
    }
  };

  const send = (overrideText?: string): void => {
    const rawDraft = typeof overrideText === 'string' ? overrideText : draft;
    const text = rawDraft.trim();
    const pendingSkill = state.activeSkill;
    if (!text && state.pendingAttachments.length === 0 && !pendingSkill) return;
    Keyboard.dismiss();
    if (pendingSkill && !looksLikeCommand(text)) {
      if (typeof overrideText !== 'string') setDraft('');
      store.setActiveSkill(null);
      void store.runSkill(pendingSkill, text);
      return;
    }
    const parsed = parseSlashCommand(text);
    if (parsed) {
      if (parsed.command.id === 'skill') {
        if (!parsed.args) {
          if (typeof overrideText !== 'string') setDraft('');
          setSkillSheetOpen(true);
          return;
        }
        const [firstToken, ...restTokens] = parsed.args.split(/\s+/);
        const matched =
          findMatchingSkill(state.skills, firstToken ?? '') ??
          findMatchingSkill(state.skills, parsed.args);
        if (matched) {
          const rest =
            matched === findMatchingSkill(state.skills, firstToken ?? '')
              ? restTokens.join(' ').trim()
              : '';
          if (typeof overrideText !== 'string') setDraft('');
          void store.runSkill(matched, rest);
          return;
        }
        if (typeof overrideText !== 'string') setDraft('');
        setSkillSheetOpen(true);
        return;
      }
      if (parsed.command.id === 'local' && parsed.args) {
        const localArgs = parsed.args;
        void store
          .startWith(localArgs, { forceFull: true })
          .then((ok) => {
            if (ok) {
              if (typeof overrideText !== 'string') {
                setDraft((current) => (current === draft ? '' : current));
              }
              setLocalRuntimeMode(false);
            } else {
              setDraft((current) => (current.trim().length > 0 ? current : localArgs));
            }
          });
        return;
      }
      if (parsed.command.id === 'plan' && parsed.args) {
        const isLight = state.engineKind === 'light';
        setPlanMode(true);
        if (isLight) markNextStartPlan(true);
        void store
          .startWith(parsed.args, {
            planOnly: isLight,
            planMode: true,
          })
          .then((ok) => {
            if (ok) {
              if (typeof overrideText !== 'string') {
                setDraft((current) => (current === draft ? '' : current));
              }
              setPlanMode(false);
            } else {
              if (isLight) markNextStartPlan(false);
              setDraft((current) => (current.trim().length > 0 ? current : parsed.args));
            }
          });
        return;
      }
      if (typeof overrideText !== 'string') setDraft('');
      executeHomeCommand(parsed.command);
      return;
    }
    if (looksLikeCommand(text)) {
      store.setError(UNKNOWN_COMMAND_HINT);
      return;
    }
    const activeCapability = findHomeCapability(activeCapabilityId);
    const effectivePlanMode = planMode || Boolean(activeCapability?.planMode);
    const markLegacyPlan = effectivePlanMode && state.engineKind === 'light';
    if (markLegacyPlan) markNextStartPlan(true);
    // 发送成功才清空草稿：引擎没连上/切完整引擎失败时，用户这句话不能丢
    void store
      .startWith(text, {
        ...(effectivePlanMode && state.engineKind === 'light' && !localRuntimeMode ? { planOnly: true } : {}),
        ...(effectivePlanMode ? { planMode: true } : {}),
        ...(localRuntimeMode ? { forceFull: true } : {}),
      })
      .then((ok) => {
        if (ok) {
          if (typeof overrideText !== 'string') {
            setDraft((current) => (current === draft ? '' : current));
          }
          if (planMode) setPlanMode(false);
          if (localRuntimeMode) setLocalRuntimeMode(false);
          setActiveCapabilityId(null);
        } else {
          if (markLegacyPlan) markNextStartPlan(false);
          setDraft((current) => (current.trim().length > 0 ? current : text));
        }
      });
  };

  const handlePickAttachment = (kind: AttachmentKind): void => {
    // 原生收件落盘 → store 里分类、去重；错误由 store 统一展示
    void store.attachFromPicker(kind);
  };

  return (
    <View style={styles.root} {...homePanResponder.panHandlers}>
      <Animated.View
        style={{
          flex: 1,
          transform: [
            {
              translateX: drawerAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 42] }),
            },
          ],
        }}
      >
      <View style={styles.header}>
        <IconButton icon="menu" label="打开会话列表" onPress={() => setDrawer(true)} />
        <View style={styles.brandBlock}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`模型：${modelLabel}`}
            pressRetentionOffset={pressRetentionOffset}
            onPress={() => store.openModelSheet()}
            style={({ pressed }) => [styles.modelChip, pressed && { opacity: 0.65 }]}
          >
            <Text style={styles.modelChipText} numberOfLines={1}>
              {modelLabel}
            </Text>
            <View style={{ transform: [{ rotate: '-90deg' }] }}>
              <BrandIcon name="back" size={11} color={palette.textFaint} strokeWidth={2} />
            </View>
          </Pressable>
        </View>
        <View style={styles.rightActions}>
          {showRuntimePill ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`当前环境：${runtimePillLabel}`}
              pressRetentionOffset={pressRetentionOffset}
              onPress={() => {
                Keyboard.dismiss();
                if (remoteLink) {
                  store.openConnectModal();
                } else if (runtimeActive) {
                  showAppDialog({
                    title: '本地运行环境',
                    message: '当前处于本地运行环境待命状态；未执行任务时会在 2 分钟后自动卸载释放内存。',
                    actions: [
                      {
                        text: '切回常规对话',
                        style: 'primary',
                        onPress: () => {
                          setLocalRuntimeMode(false);
                          void store.exitLocalRuntimeForCurrent();
                          showToast('已切回常规对话', { tone: 'success' });
                        },
                      },
                      {
                        text: '运行环境诊断与日志',
                        onPress: () => store.openSettingsPage('engine'),
                      },
                      { text: '取消', style: 'cancel' },
                    ],
                  });
                } else {
                  store.openSettingsPage('engine');
                }
              }}
              style={({ pressed }) => [styles.modePill, pressed && { opacity: 0.75 }]}
            >
              <View style={[styles.modeDot, { backgroundColor: connColor }]} />
              <BrandIcon
                name={booting ? 'loader' : remoteLink ? 'laptop' : 'box'}
                size={13}
                color={booting ? palette.blue : palette.text}
              />
              <Text style={[styles.modeText, !booting && { color: palette.text }]}>
                {runtimePillLabel}
              </Text>
            </Pressable>
          ) : null}
          <IconButton
            icon="settings"
            label="设置"
            onPress={() => {
              Keyboard.dismiss();
              void store.openSettings();
            }}
          />
        </View>
      </View>

      {showModelSetup ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="配置账号或模型"
          pressRetentionOffset={pressRetentionOffset}
          onPress={() => {
            Keyboard.dismiss();
            store.openSettingsPage(readiness.providerName ? 'providers' : 'account');
          }}
          style={styles.lightSetup}
        >
          <Text style={styles.lightSetupText}>{modelSetupText}</Text>
        </Pressable>
      ) : null}

      <SmoothKeyboardAvoid style={styles.bodyWrap}>
        {(() => {
          const activeCapability = findHomeCapability(activeCapabilityId);
          const visibleCaps = visibleHomeCapabilities(capabilityPage);
          const showSwap = HOME_CAPABILITIES.length > visibleCaps.length;
          return (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={[
                styles.scrollOuter,
                activeCapability ? styles.scrollOuterActiveCap : undefined,
              ]}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
            >
              {activeCapability ? (
                <View style={styles.starterList}>
                  {activeCapability.prompts.map((prompt, index) => (
                    <Pressable
                      key={`${activeCapability.id}-${index}`}
                      accessibilityRole="button"
                      accessibilityLabel={`填入示例提示词：${prompt}`}
                      onPress={() => {
                        setDraft(prompt);
                        setLocalFocusNonce((n) => n + 1);
                      }}
                      style={({ pressed }) => [
                        styles.starterRow,
                        index === activeCapability.prompts.length - 1 && styles.starterRowLast,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text numberOfLines={1} ellipsizeMode="tail" style={styles.starterText}>
                        {prompt}
                      </Text>
                      <BrandIcon name="cornerDownLeft" size={16} color={palette.textFaint} strokeWidth={1.8} />
                    </Pressable>
                  ))}
                </View>
              ) : (
                <View style={styles.hubWrap}>
                  <View style={styles.greeting}>
                    <TypewriterText text="需要我做点什么？" style={styles.greetingTitle} />
                    <RotatingHint items={HOME_HINTS} style={styles.greetingSub} />
                  </View>

                  <View style={styles.capList}>
                    {visibleCaps.map((cap) => (
                      <Pressable
                        key={cap.id}
                        accessibilityRole="button"
                        accessibilityLabel={`选择能力 ${cap.label}`}
                        pressRetentionOffset={pressRetentionOffset}
                        onPress={() => {
                          setActiveCapabilityId(cap.id);
                          setLocalFocusNonce((n) => n + 1);
                        }}
                        style={({ pressed }) => [styles.capPill, pressed && styles.pressed]}
                      >
                        <BrandIcon name={cap.icon} size={17} color={palette.text} strokeWidth={1.8} />
                        <Text style={styles.capLabel}>{cap.label}</Text>
                      </Pressable>
                    ))}
                    {showSwap ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="换一换"
                        pressRetentionOffset={pressRetentionOffset}
                        onPress={() => setCapabilityPage((p) => p + 1)}
                        style={({ pressed }) => [styles.swapPill, pressed && styles.pressed]}
                      >
                        <BrandIcon name="refresh" size={15} color={palette.textDim} strokeWidth={1.8} />
                        <Text style={styles.swapLabel}>换一换</Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {(() => {
                    const pinnedSkills = state.skills.filter((s) => s.pinnedHome);
                    if (pinnedSkills.length === 0) return null;
                    return (
                      <View style={styles.pinnedSkillsBlock}>
                        <View style={styles.pinnedSkillsHead}>
                          <Text style={styles.pinnedSkillsTitle}>我的技能</Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="打开全部技能"
                            onPress={() => {
                              Keyboard.dismiss();
                              setSkillSheetOpen(true);
                            }}
                          >
                            <Text style={styles.pinnedSkillsMore}>全部 /skill</Text>
                          </Pressable>
                        </View>
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={styles.pinnedSkillsRow}
                          keyboardShouldPersistTaps="handled"
                        >
                          {pinnedSkills.map((sk) => (
                            <Pressable
                              key={sk.slug}
                              accessibilityRole="button"
                              accessibilityLabel={`运行技能 ${sk.title}`}
                              onPress={() => {
                                if (draft.trim()) {
                                  Keyboard.dismiss();
                                  void store.runSkill(sk, draft.trim());
                                  setDraft('');
                                } else {
                                  store.setActiveSkill(sk);
                                  setLocalFocusNonce((n) => n + 1);
                                }
                              }}
                              style={({ pressed }) => [
                                styles.pinnedSkillChip,
                                pressed && styles.pressed,
                              ]}
                            >
                              <Text style={styles.pinnedSkillSlash}>/</Text>
                              <Text numberOfLines={1} style={styles.pinnedSkillTitle}>
                                {sk.title}
                              </Text>
                              {sk.script ? <Text style={styles.pinnedSkillPy}>Py</Text> : null}
                            </Pressable>
                          ))}
                        </ScrollView>
                      </View>
                    );
                  })()}
                </View>
              )}

              {state.voiceFeedback ? (
                <View style={{ marginTop: space.md }}>
                  <VoiceFeedbackCard
                    feedback={state.voiceFeedback}
                    onDismiss={() => store.dismissVoiceFeedback()}
                  />
                </View>
              ) : null}

              {Boolean(state.error) ? (
                <Pressable onPress={() => store.clearError()}>
                  <Text style={styles.error}>{state.error}</Text>
                </Pressable>
              ) : null}
            </ScrollView>
          );
        })()}

        <ScreenshotPromptBanner />

        <Composer
          draft={draft}
          onChangeDraft={setDraft}
          onSend={send}
          onCommand={executeHomeCommand}
          scope="home"
          planModeActive={planMode}
          onExitPlanMode={() => setPlanMode(false)}
          localRuntimeActive={localRuntimeMode || runtimeActive}
          onExitLocalRuntime={() => {
            setLocalRuntimeMode(false);
            if (runtimeActive) void store.exitLocalRuntimeForCurrent();
          }}
          placeholder={
            planMode
              ? '计划模式：描述任务，先调研并制定实施计划…'
              : localRuntimeMode || runtimeActive
                ? '本地运行环境：可运行 Python / Node / 终端脚本…'
                : '给 Crabstack 发消息…'
          }
          presets={presets}
          activePresetId={state.draftPresetId}
          showPresets={shouldShowComposerPresets(state.engineKind, presets)}
          onPickPreset={(id) => store.setDraftPreset(id)}
          permissions={state.permissions}
          activePermission={state.defaultPermission}
          onPickPermission={(value) => void store.setPermission(value)}
          attachments={state.pendingAttachments}
          attaching={state.attaching}
          onPickAttachment={handlePickAttachment}
          onRemoveAttachment={(id) => store.removeAttachment(id)}
          focusSignal={(state.composerFocusNonce ?? 0) + localFocusNonce}
          focusActive={!state.currentId && state.view === 'main' && !drawer}
          voiceTriggerSignal={state.composerVoiceNonce}
          activeCapability={findHomeCapability(activeCapabilityId) ?? null}
          onClearCapability={() => setActiveCapabilityId(null)}
          speechSupported={state.speechSupported}
          recordingVoice={state.recordingVoice}
          transcribingVoice={state.transcribingVoice}
          voicePartialText={state.voicePartialText}
          voiceHint={state.voiceHint}
          onToggleVoice={() => {
            void store.toggleVoiceRecording();
          }}
          onHoldVoiceStart={() => store.startHoldVoiceRecording()}
          onHoldVoiceCancel={() => store.cancelHoldVoiceRecording()}
          onHoldVoiceFinish={async () => {
            const recognized = await store.finishHoldVoiceRecording({ commitToDraft: false });
            if (recognized && recognized.trim().length > 0) {
              send(recognized);
            }
          }}
          onDismissVoiceHint={() => store.dismissVoiceHint()}
          onOpenVoiceSettings={() => store.openVoiceApiSettings()}
        />
      </SmoothKeyboardAvoid>
      </Animated.View>

      <SessionDrawer
        visible={drawer}
        onClose={() => setDrawer(false)}
        onSettle={(open) => settleDrawer(open)}
        progress={drawerAnim}
      />
      <ModelSheet />
      <SkillPickerSheet
        visible={skillSheetOpen}
        skills={state.skills}
        onClose={() => setSkillSheetOpen(false)}
        onRunSkill={(skill, extraInput) => {
          void store.runSkill(skill, extraInput);
        }}
        onManageSkills={() => store.openSettingsPage('skills')}
      />
    </View>
  );
}

const createStyles = ({ palette: c, resolved }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: resolved === 'seaside' ? 'transparent' : c.bg, paddingTop: topInset },
    bodyWrap: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.md,
      paddingHorizontal: space.lg,
      paddingTop: space.sm,
      paddingBottom: space.sm,
    },
    headerModel: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      height: 32,
      maxWidth: 172,
      paddingHorizontal: 10,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    headerModelText: { color: c.text, fontSize: 12, flexShrink: 1 },
    headerModelChevron: { color: c.textFaint, fontSize: 9 },
    brandBlock: { flex: 1, minWidth: 0, gap: 1 },
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    modelChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      alignSelf: 'flex-start',
      maxWidth: '100%',
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    modelChipText: { color: c.textFaint, fontSize: 11.5, lineHeight: 16, flexShrink: 1 },
    rightActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    modePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      height: 32,
      paddingHorizontal: 10,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      flexShrink: 0,
    },
    modeDot: { width: 5, height: 5, borderRadius: 3 },
    modeText: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
    modeSheet: {
      backgroundColor: c.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: space.lg,
      paddingTop: space.md,
      paddingBottom: 24,
      gap: 8,
    },
    modeSheetHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 4,
    },
    modeSheetTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
    modeSheetSub: { color: c.textFaint, fontSize: 11.5, marginTop: 2 },
    modeClose: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.glass,
    },
    modeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 10,
      paddingVertical: 10,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.glass,
    },
    modeRowActive: { borderColor: c.blue, backgroundColor: c.blueSoft },
    modeIcon: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modeName: { color: c.text, fontSize: 14, fontWeight: '600' },
    modeHint: { color: c.textFaint, fontSize: 11.5, lineHeight: 16 },
    brandMark: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.goldSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    brandGlyph: { color: c.gold, fontSize: 18, fontWeight: '700' },
    brand: { color: c.text, fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: 1.5 },
    subRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
    lightSetup: { alignItems: 'center', paddingVertical: 6, paddingHorizontal: 16 },
    lightSetupText: { color: c.blue, fontSize: 11.5, textAlign: 'center' },
    connRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    connText: { color: c.textFaint, fontSize: 11 },
    disconnect: { color: c.textDim, fontSize: 12 },

    scrollOuter: { paddingBottom: space.md, flexGrow: 1 },
    scrollOuterActiveCap: { justifyContent: 'flex-end', paddingBottom: space.sm },
    hubWrap: {
      paddingHorizontal: space.xl,
      paddingTop: 40,
      gap: 22,
    },
    capList: {
      alignItems: 'flex-start',
      gap: 11,
    },
    capPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 18,
      paddingVertical: 11,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      shadowColor: c.shadow,
      shadowOpacity: 0.04,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
      elevation: 1,
    },
    capLabel: {
      color: c.text,
      fontSize: 15,
      fontWeight: '500',
    },
    swapPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 9,
      marginTop: 4,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    pinnedSkillsBlock: {
      gap: 8,
      marginTop: 4,
    },
    pinnedSkillsHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    pinnedSkillsTitle: {
      color: c.textFaint,
      fontSize: 12,
      fontWeight: '600',
    },
    pinnedSkillsMore: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
    },
    pinnedSkillsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingRight: 8,
    },
    pinnedSkillChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      maxWidth: 180,
    },
    pinnedSkillSlash: {
      color: c.blue,
      fontSize: 13,
      fontWeight: '700',
    },
    pinnedSkillTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: '500',
      flexShrink: 1,
    },
    pinnedSkillPy: {
      color: c.gold,
      fontSize: 10,
      fontWeight: '700',
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: c.goldSoft,
      overflow: 'hidden',
    },
    swapLabel: {
      color: c.textDim,
      fontSize: 14,
      fontWeight: '500',
    },
    starterList: {
      paddingHorizontal: space.xl,
      paddingTop: space.lg,
    },
    starterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 15,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    starterRowLast: {
      borderBottomWidth: 0,
    },
    starterText: {
      flex: 1,
      minWidth: 0,
      color: c.textDim,
      fontSize: 15,
      lineHeight: 22,
    },
    pressed: { opacity: 0.68 },
    planBanner: {
      marginHorizontal: space.lg,
      marginBottom: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      backgroundColor: c.blueSoft,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    planBannerText: { flex: 1, color: c.blue, fontSize: 11.5, fontWeight: '600' },
    planBannerClose: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
    },
    planBannerCloseText: { color: c.textDim, fontSize: 11 },

    greeting: { alignItems: 'flex-start', gap: 6 },
    greetingTitle: {
      color: c.text,
      fontSize: 26,
      lineHeight: 34,
      minHeight: 34,
      fontWeight: '700',
      letterSpacing: 0.2,
      textAlign: 'left',
    },
    greetingSub: {
      color: c.textFaint,
      fontSize: 13,
      lineHeight: 20,
      minHeight: 20,
      textAlign: 'left',
    },

    list: { paddingHorizontal: space.lg, gap: 8 },
    sectionTitle: { color: c.textFaint, fontSize: 12, lineHeight: 18, letterSpacing: 0.2, marginBottom: 2 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.md,
      padding: 12,
      borderRadius: radius.lg,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    rowTitle: { color: c.text, fontSize: 14, lineHeight: 22, fontWeight: '500', flex: 1 },
    rowTime: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
    rowBottom: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    rowPreview: { color: c.textDim, fontSize: 13, lineHeight: 20, flex: 1 },
    engineTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: c.glassStrong,
    },
    engineTagFull: { backgroundColor: c.blueSoft },
    engineTagText: { color: c.textFaint, fontSize: 10, fontWeight: '600' },
    engineTagTextFull: { color: c.blue },
    tag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill },
    tagText: { fontSize: 10, fontWeight: '600' },

    error: { color: c.danger, fontSize: 12, paddingHorizontal: space.lg, marginTop: space.md },
  });
