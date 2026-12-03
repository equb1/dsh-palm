import React from 'react';
import {
  Alert,
  Animated,
  AppState,
  FlatList,
  Keyboard,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import type { Approval, Preset, SessionDetail, Turn } from '../protocol';
import type { AppState as StoreAppState } from '../state/store';
import { store, useStoreSelector } from './useStore';
import { IconButton, Pill } from './parts';
import { EngineBadge } from './EngineBadge';
import { badgeFor, canSwitch } from '../state/engineManager';
import { isConversationReadOnly, stripEngineNoticeTurns } from '../lib/handoff';
import { engineTagForLink } from '../state/sessionList';
import { Composer } from './Composer';
import { shouldShowComposerPresets } from './composerPresets';
import { ScreenshotPromptBanner } from './components';
import { VoiceFeedbackCard } from './components/VoiceFeedbackCard';
import { SmoothKeyboardAvoid } from './SmoothKeyboardAvoid';
import { ModelSheet } from './ModelSheet';
import { GeneratedFilesSheet } from './GeneratedFilesSheet';
import { SessionMetricsModal } from './chat/SessionMetricsModal';
import { TtsSetupModal } from './chat/TtsSetupModal';
import {
  nextSuppressAutoScrollUntil,
  shouldSuppressAutoScroll,
} from './chat/collapsibleMotion';
import {
  INITIAL_VISIBLE_TURNS,
  LOAD_OLDER_TURNS_STEP,
  SMOOTH_SEND_SCROLL_LOCK_MS,
  computeSendScrollPlan,
  shouldAnimateTurnEntrance,
  shouldDeferHardScroll,
  shouldUpdateJumpIndicator,
  sliceRecentTurnsWindow,
} from './chat/sendMotion';
import { CollapsibleReveal, useCollapsibleMotion } from './chat/useCollapsibleMotion';
import {
  AnimatedBannerSlot,
  CHAT_EASING,
  LivePulseDot,
  ShimmerLabel,
} from './chat/chatMotion';
import {
  CHAT_MOTION_DURATION,
  normalizeEngineProgress,
} from './chat/chatMotionLogic';
import {
  computeSessionMetrics,
  formatCompactNumber,
  formatHitRate,
  formatSpeed,
} from '../lib/usageMetrics';
import { looksLikeCommand, parseSlashCommand, UNKNOWN_COMMAND_HINT, type CommandDef } from '../lib/commands';
import {
  buildPlanPrompt,
  clearSessionPlanPending,
  consumeNextStartPlan,
  consumeSessionNextTurnPlan,
  findPendingPlanReviewApproval,
  isExplicitPlanExecutionCommand,
  isPlanReviewApprovalApproved,
  isPlanReviewApprovalKept,
  isWaitingOnlyForPlanReview,
  markPlanTurnApprovedId,
  markPlanTurnKeptId,
  PLAN_EXECUTE_PROMPT,
  PLAN_UNENFORCED_LABEL,
  recordPlanTurnId,
  resolvePlanModePermissionForEngine,
  resolvePlanTurnState,
  stripPlanPromptPrefix,
  summarizeExecutionWalkthrough,
} from '../lib/planMode';
import { buildChatTimelineMeta } from '../lib/chatTurnMeta';
import { buildTranscriptMarkdown, exportTranscriptZip } from '../lib/transcriptExport';
import {
  collectGeneratedFiles,
  generatedFilesFromWorkspace,
  workspaceRootLabel,
  type GeneratedFile,
} from '../lib/generatedFiles';
import { workspaceFileExists } from '../lib/fileActions';
import { TurnView, JumpButton, PlanReviewSheet } from './chat';
import { ChatSkeleton } from './Skeletons';
import type { AttachmentKind } from '../lib/attachments/types';
import { BrandIcon } from './components';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';

/* ------------------------------------------------------------------ *
 * 会话页
 * ------------------------------------------------------------------ */

const EMPTY_APPROVALS: Record<string, Approval> = {};
const EMPTY_PRESETS: Preset[] = [];

function selectChatScreenState(state: StoreAppState) {
  return {
    detail: state.detail,
    caps: state.caps,
    engine: state.engine,
    engineKind: state.engineKind,
    defaultModel: state.defaultModel,
    models: state.models,
    defaultPermission: state.defaultPermission,
    permissions: state.permissions,
    pendingAttachments: state.pendingAttachments,
    attaching: state.attaching,
    approvals: state.approvals,
    links: state.links,
    detailLoading: state.detailLoading,
    detailReadOnlyEngine: state.detailReadOnlyEngine,
    lastStreamActivityAt: state.lastStreamActivityAt,
    collapseProcess: state.collapseProcess,
    chatFontScale: state.chatFontScale,
    error: state.error,
    speechSupported: state.speechSupported,
    speakingTurnId: state.speakingTurnId,
    speakingPhase: state.speakingPhase,
    ttsSetupModalOpen: state.ttsSetupModalOpen,
    voiceFeedback: state.voiceFeedback,
    recordingVoice: state.recordingVoice,
    transcribingVoice: state.transcribingVoice,
    voicePartialText: state.voicePartialText,
    voiceResult: state.voiceResult,
    voiceHint: state.voiceHint,
    composerFocusNonce: state.composerFocusNonce,
    composerVoiceNonce: state.composerVoiceNonce,
  };
}

type ChatScreenSlice = ReturnType<typeof selectChatScreenState>;

function chatScreenStateEqual(a: ChatScreenSlice, b: ChatScreenSlice): boolean {
  return (
    a.detail === b.detail &&
    a.caps === b.caps &&
    a.engine === b.engine &&
    a.engineKind === b.engineKind &&
    a.defaultModel === b.defaultModel &&
    a.models === b.models &&
    a.defaultPermission === b.defaultPermission &&
    a.permissions === b.permissions &&
    a.pendingAttachments === b.pendingAttachments &&
    a.attaching === b.attaching &&
    a.approvals === b.approvals &&
    a.links === b.links &&
    a.detailLoading === b.detailLoading &&
    a.detailReadOnlyEngine === b.detailReadOnlyEngine &&
    a.lastStreamActivityAt === b.lastStreamActivityAt &&
    a.collapseProcess === b.collapseProcess &&
    a.chatFontScale === b.chatFontScale &&
    a.error === b.error &&
    a.speechSupported === b.speechSupported &&
    a.speakingTurnId === b.speakingTurnId &&
    a.speakingPhase === b.speakingPhase &&
    a.ttsSetupModalOpen === b.ttsSetupModalOpen &&
    a.voiceFeedback === b.voiceFeedback &&
    a.recordingVoice === b.recordingVoice &&
    a.transcribingVoice === b.transcribingVoice &&
    a.voicePartialText === b.voicePartialText &&
    a.voiceResult === b.voiceResult &&
    a.voiceHint === b.voiceHint &&
    a.composerFocusNonce === b.composerFocusNonce &&
    a.composerVoiceNonce === b.composerVoiceNonce
  );
}

interface ChatComposerHandle {
  getDraft: () => string;
  setDraft: (next: string) => void;
  restoreDraftIfEmpty: (text: string) => void;
}

type ChatComposerAreaProps = Omit<
  React.ComponentProps<typeof Composer>,
  'draft' | 'onChangeDraft' | 'onSend' | 'onToggleVoice'
> & {
  onSendDraft: (draftText: string, delivery?: 'steer' | 'queue') => void;
  voiceResult?: { seq: number; text: string } | null;
};

/** 将草稿输入态隔离在底部输入区，避免长会话每次按键重渲染整个 ChatScreen 与 FlatList */
const ChatComposerArea = React.memo(
  React.forwardRef<ChatComposerHandle, ChatComposerAreaProps>(function ChatComposerArea(
    { onSendDraft, voiceResult, ...composerProps },
    ref,
  ) {
    const [draft, setDraft] = React.useState('');
    const draftRef = React.useRef('');
    draftRef.current = draft;
    const lastVoiceSeqRef = React.useRef(voiceResult?.seq ?? 0);

    React.useEffect(() => {
      if (!voiceResult || voiceResult.seq <= lastVoiceSeqRef.current) return;
      lastVoiceSeqRef.current = voiceResult.seq;
      setDraft((prev) => (prev.trim() ? `${prev.trimEnd()} ${voiceResult.text}` : voiceResult.text));
    }, [voiceResult]);

    React.useImperativeHandle(
      ref,
      () => ({
        getDraft: () => draftRef.current,
        setDraft: (next: string) => {
          draftRef.current = next;
          setDraft(next);
        },
        restoreDraftIfEmpty: (text: string) => {
          setDraft((current) => {
            if (current.trim().length > 0) return current;
            draftRef.current = text;
            return text;
          });
        },
      }),
      [],
    );

    const handleSend = React.useCallback(
      (delivery?: 'steer' | 'queue') => {
        onSendDraft(draftRef.current, delivery);
      },
      [onSendDraft],
    );

    const handleToggleVoice = React.useCallback(() => {
      void store.toggleVoiceRecording();
    }, []);

    const handleHoldVoiceStart = React.useCallback(() => {
      return store.startHoldVoiceRecording();
    }, []);

    const handleHoldVoiceCancel = React.useCallback(() => {
      return store.cancelHoldVoiceRecording();
    }, []);

    const handleHoldVoiceFinish = React.useCallback(async () => {
      const recognized = await store.finishHoldVoiceRecording({ commitToDraft: false });
      if (recognized && recognized.trim().length > 0) {
        onSendDraft(recognized);
      }
    }, [onSendDraft]);

    const handleDismissVoiceHint = React.useCallback(() => {
      store.dismissVoiceHint();
    }, []);
    const handleOpenVoiceSettings = React.useCallback(() => {
      store.openVoiceApiSettings();
    }, []);

    return (
      <Composer
        {...composerProps}
        draft={draft}
        onChangeDraft={setDraft}
        onSend={handleSend}
        onToggleVoice={handleToggleVoice}
        onHoldVoiceStart={handleHoldVoiceStart}
        onHoldVoiceFinish={handleHoldVoiceFinish}
        onHoldVoiceCancel={handleHoldVoiceCancel}
        onDismissVoiceHint={handleDismissVoiceHint}
        onOpenVoiceSettings={handleOpenVoiceSettings}
      />
    );
  }),
);

const TurnSeparator = React.memo(function TurnSeparator(): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  return <View style={styles.turnSeparator} />;
});

export function ChatScreen({ session: propSession }: { session?: SessionDetail }): React.ReactElement | null {
  const state = useStoreSelector(selectChatScreenState, chatScreenStateEqual);
  const session = propSession ?? state.detail;
  if (!session) return null;
  return <ChatScreenInner session={session} state={state} />;
}

function ChatScreenInner({
  session,
  state,
}: {
  session: SessionDetail;
  state: ChatScreenSlice;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const composerRef = React.useRef<ChatComposerHandle>(null);
  const [showJump, setShowJump] = React.useState(false);
  const [filesOpen, setFilesOpen] = React.useState(false);
  const [sheetFiles, setSheetFiles] = React.useState<GeneratedFile[]>([]);
  const [sheetFallback, setSheetFallback] = React.useState(false);
  const [planMode, setPlanMode] = React.useState(false);
  /** 完整引擎计划模式是否真的被只读权限挡住；宿主没有 read-only 时只能靠 prompt */
  const [planEnforced, setPlanEnforced] = React.useState(true);
  /** 进入计划模式前的权限：退出/切会话/切引擎时恢复 */
  const planRestore = React.useRef<{ sessionId: string; permission: string } | null>(null);
  const [planTurnIds, setPlanTurnIds] = React.useState<Record<string, boolean>>({});
  const [approvedPlanTurnIds, setApprovedPlanTurnIds] = React.useState<Record<string, boolean>>({});
  const [keptPlanTurnIds, setKeptPlanTurnIds] = React.useState<Record<string, boolean>>({});
  const planTurnIdsRef = React.useRef(planTurnIds);
  const approvedPlanTurnIdsRef = React.useRef(approvedPlanTurnIds);
  const keptPlanTurnIdsRef = React.useRef(keptPlanTurnIds);
  planTurnIdsRef.current = planTurnIds;
  approvedPlanTurnIdsRef.current = approvedPlanTurnIds;
  keptPlanTurnIdsRef.current = keptPlanTurnIds;
  const [activePlanTurnId, setActivePlanTurnId] = React.useState<string | null>(null);
  const [activeWalkthroughTurnId, setActiveWalkthroughTurnId] = React.useState<string | null>(null);
  const [activeNativePlanApproval, setActiveNativePlanApproval] = React.useState<Approval | null>(null);
  const autoOpenedNativePlanIdsRef = React.useRef<Set<string>>(new Set());
  const autoOpenedPlanTurnsRef = React.useRef<Set<string>>(new Set());
  const planPendingAfterCountRef = React.useRef<number | null>(null);
  const approvingPlanRef = React.useRef(false);
  const [selectionResetKey, setSelectionResetKey] = React.useState(0);
  const [initialPositioned, setInitialPositioned] = React.useState(false);
  const [visibleTurnLimit, setVisibleTurnLimit] = React.useState(INITIAL_VISIBLE_TURNS);
  const footerLaidOutRef = React.useRef(false);
  const footerBottomRef = React.useRef(0);
  const trailingScrollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [skeletonMounted, setSkeletonMounted] = React.useState(false);
  const skeletonOpacity = React.useRef(new Animated.Value(1)).current;
  const positionSettleTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const positionFallbackTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // 浮动顶栏：先量高度给正文留位，列表滚起来再加底色/描边（玻璃感用半透明近似，不引原生 blur）
  // 先给顶栏一个稳定高度，避免首帧 onLayout 后列表整体下跳；实际高度仍以 onLayout 为准。
  const [headerH, setHeaderH] = React.useState(52);
  const [scrolled, setScrolled] = React.useState(false);
  const listRef = React.useRef<FlatList<Turn>>(null);
  const following = React.useRef(true);
  const scrollScheduled = React.useRef(false);
  const scrollFrame = React.useRef<number | null>(null);
  const keyboardScrollTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyboardVisibleRef = React.useRef(false);
  const sendScrollTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendScrollRafRef = React.useRef<number | null>(null);
  const [pinVisibleOnPrepend, setPinVisibleOnPrepend] = React.useState(false);
  const pinPrependTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleScrollTimers = React.useRef<ReturnType<typeof setTimeout>[]>([]);
  const viewportHeight = React.useRef(0);
  const contentHeight = React.useRef(0);
  const distanceFromAnswers = React.useRef(0);
  const touchActive = React.useRef(false);
  const userDragging = React.useRef(false);
  const programmaticUntil = React.useRef(0);
  const preset = state.caps?.presets.find((p) => p.id === session.presetId);
  const running = session.status === 'running' || session.status === 'waiting_approval';
  const engineBadge = badgeFor(state.engine);
  const engineSwitch = canSwitch(state.engine);
  const workspaceRoot = workspaceRootLabel(
    state.engineKind === 'proot' || state.engineKind === 'remote' || state.engine.mode === 'full'
      ? 'full'
      : 'light',
  );
  // M2.7：轻引擎 401（账号 token 过期）时给一条可行动的恢复路径
  const needsAuthRecovery =
    state.engineKind === 'light' &&
    Boolean(state.error) &&
    /(401|登录|API Key|凭据|token|模型|渠道)/i.test(state.error ?? '');
  // 逻辑会话按 activeSide 判断只读：完整侧链路断了就只读，绝不在轻引擎里重放
  const link = state.links.find(
    (item) =>
      item.id === session.id ||
      item.lightSessionId === session.id ||
      item.fullSessionId === session.id,
  );
  // 打开“另一个引擎”的会话时只读展示缓存正文，但当前引擎不切换
  const storedReadOnlyEngine = state.detailReadOnlyEngine;
  const foreignEngine =
    !link && storedReadOnlyEngine && storedReadOnlyEngine !== state.engine.mode
      ? storedReadOnlyEngine
      : null;
  const readOnly = link ? isConversationReadOnly(link, state.engine.mode) : foreignEngine !== null;
  // 轻出身在完整侧临时跑（或自动回轻失败）时要能一眼看出来；回轻后恢复「轻」。
  const linkTag = engineTagForLink(link);
  const pendingReturn = link?.pendingReturn;
  const readOnlyText = pendingReturn
    ? '自动切回快速没有完成，这一轮还留在完整会话里；点这里切到完整模式继续或重试切回 ›'
    : link?.activeSide === 'full' && state.engine.mode !== 'full'
      ? '完整模式已停止，这个会话只读；点这里切到完整模式继续 ›'
      : foreignEngine === 'light'
        ? '这个会话在快速模式里，完整模式只能只读查看；点这里切回快速模式，或点下方「用完整模式继续」 ›'
        : foreignEngine === 'full'
          ? state.engine.target === 'full'
            ? '完整模式正在启动恢复，就绪后会自动接管当前会话…'
            : '这个会话属于完整模式，当前快速模式只能只读查看；点这里切到完整模式继续 ›'
          : '已切换模式，这个会话只读；点这里切回原模式继续 ›';
  // M2.6：只读横幅一键回到会话所在的引擎并重开（完整侧会先起 proot）
  const resumeOnActiveSide = React.useCallback((): void => {
    if (!link) {
      if (!foreignEngine) {
        store.closeSession();
        return;
      }
      const target = foreignEngine;
      if (target === state.engine.mode) {
        void store.openSession(session.id);
        return;
      }
      void store.switchEngine(target).then((ok) => {
        if (ok) void store.openSession(session.id);
      });
      return;
    }
    const target = link.activeSide === 'full' ? 'full' : 'light';
    if (target === state.engine.mode) {
      void store.openSession(link.id);
      return;
    }
    void store.switchEngine(target).then((ok) => {
      if (ok) void store.openSession(link.id);
    });
  }, [link, foreignEngine, state.engine.mode, session.id]);
  /** 轻引擎会话 → 完整引擎：交接上下文后就在完整模式里继续，不再只读 */
  const continueInFull = React.useCallback((): void => {
    void store.continueCurrentInFull();
  }, []);
  // 完整引擎在切 approval policy 时会写一条 user 角色提示，原生完整会话也不显示（I9）
  const turns = React.useMemo(
    () => (state.engineKind === 'remote' ? stripEngineNoticeTurns(session.turns) : session.turns),
    [session.turns, state.engineKind],
  );
  // 尾窗优先渲染：默认挂载最近 16 轮，保证末条长助手回复首帧完整测量直接落底，更早历史按需展开
  const turnWindow = React.useMemo(
    () => sliceRecentTurnsWindow(turns, visibleTurnLimit),
    [turns, visibleTurnLimit],
  );
  const visibleTurns = turnWindow.items;
  const turnWindowStart = turnWindow.startIndex;
  const hiddenOlderTurns = turnWindow.hiddenCount;
  // 生成文件面板：打开时才算，避免每个 token 扫全历史工具结果，并校验文件是否仍存在。
  const openGeneratedFiles = React.useCallback((): void => {
    setFilesOpen(true);
    const parsed = collectGeneratedFiles(session.turns);
    if (parsed.length > 0) {
      setSheetFiles(parsed);
      setSheetFallback(false);
      void (async () => {
        if (state.engineKind !== 'remote') {
          const checked = await Promise.all(
            parsed.map(async (file) => ({
              ...file,
              deleted: !(await workspaceFileExists(file.relPath)),
            })),
          );
          setSheetFiles(checked);
          return;
        }
        // 远端电脑宿主按父目录查询实际存在性（失败时不误判为已删除）
        const dirCache = new Map<string, Set<string> | null>();
        const checked = await Promise.all(
          parsed.map(async (file) => {
            const slash = file.relPath.lastIndexOf('/');
            const dir = slash > 0 ? `/${file.relPath.slice(0, slash)}` : '/';
            const leaf = slash > 0 ? file.relPath.slice(slash + 1) : file.relPath;
            if (!dirCache.has(dir)) {
              try {
                const res = await store.listWorkspace(dir);
                dirCache.set(
                  dir,
                  new Set(res.entries.filter((e) => e.kind === 'file').map((e) => e.name)),
                );
              } catch {
                dirCache.set(dir, null);
              }
            }
            const names = dirCache.get(dir);
            return names ? { ...file, deleted: !names.has(leaf) } : file;
          }),
        );
        setSheetFiles(checked);
      })();
      return;
    }
    // 完整引擎的 /root/work 工具结果格式不固定：兜底列工作区最近文件，
    // 避免“工作区能看到、生成文件面板说没有”。
    setSheetFallback(true);
    void (async () => {
      const roots = ['/', '/docs', '/images', '/output', '/outputs'];
      const found = new Map<string, GeneratedFile>();
      for (const root of roots) {
        try {
          const result = await store.listWorkspace(root);
          for (const file of generatedFilesFromWorkspace(result.path, result.entries)) {
            found.set(file.relPath, file);
          }
        } catch {
          /* 目录不存在/宿主不支持时继续下一个 */
        }
        if (found.size >= 20) break;
      }
      const list = [...found.values()]
        .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
        .slice(0, 30);
      setSheetFiles(list);
    })();
  }, [session.turns, state.engineKind]);

  React.useEffect(() => {
    setSheetFiles([]);
    setSheetFallback(false);
    setPlanMode(false);
    setPlanEnforced(true);
    // 换会话 / 切引擎 / 卸载：计划模式退出，进门前权限回填到原会话
    return () => {
      const saved = planRestore.current;
      planRestore.current = null;
      if (saved?.permission) void store.setPermission(saved.permission, saved.sessionId);
    };
  }, [session.id, state.engine.mode]);

  const timelineMeta = React.useMemo(
    () => buildChatTimelineMeta(turns, { planTurnIds, approvedPlanTurnIds, keptPlanTurnIds }),
    [approvedPlanTurnIds, keptPlanTurnIds, planTurnIds, turns],
  );
  const { lastAssistantIndex } = timelineMeta;

  // 智能重型会话判定：轮数多、文字量巨大（如架构评审报告、长 Markdown）、或正在异步拉取详情
  const totalCharacters = React.useMemo(() => {
    let count = 0;
    for (const t of turns) {
      if (Array.isArray(t.blocks)) {
        for (const b of t.blocks) {
          if ('text' in b && typeof b.text === 'string') count += b.text.length;
        }
      }
    }
    return count;
    // 只在会话/轮数变化时判断“重型会话”；流式增长不需要每 token 重扫全文。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, turns.length]);

  const isHeavySession = turns.length > 4 || totalCharacters > 1200 || state.detailLoading;
  const isHeavyRef = React.useRef(isHeavySession);
  isHeavyRef.current = isHeavySession;
  const prevSessionIdRef = React.useRef<string | null>(null);
  const hadPositionedTurnsRef = React.useRef(false);
  const linksRef = React.useRef(state.links);
  linksRef.current = state.links;
  const [transitionReady, setTransitionReady] = React.useState(!isHeavySession);
  const [metricsModalOpen, setMetricsModalOpen] = React.useState(false);
  const sessionMetrics = React.useMemo(() => computeSessionMetrics(session), [session]);
  const headerMetricLabel = React.useMemo(() => {
    const parts: string[] = [];
    const speed = formatSpeed(sessionMetrics.tokensPerSec);
    if (speed) parts.push(speed);
    const hit = formatHitRate(sessionMetrics.cacheHitRate);
    if (hit) parts.push(`缓存 ${hit}`);
    if (parts.length === 0 && sessionMetrics.tokenUsage?.outputTokens) {
      parts.push(`${formatCompactNumber(sessionMetrics.tokenUsage.outputTokens)} tok`);
    }
    return parts.join(' · ');
  }, [sessionMetrics]);

  // 仅在切换到「全新的独立会话」时才走重型会话延后挂载，
  // 同一会话增长超过阈值或同一逻辑对话跨引擎交接/切换时绝不卸载 FlatList 闪骨架屏
  React.useEffect(() => {
    const prevId = prevSessionIdRef.current;
    const sameLogical =
      prevId !== null &&
      (prevId === session.id ||
        linksRef.current.some((l) => {
          const ids = [l.id, l.lightSessionId, l.fullSessionId];
          return ids.includes(prevId) && ids.includes(session.id);
        }));
    if (sameLogical && hadPositionedTurnsRef.current) {
      setTransitionReady(true);
      return;
    }
    if (!isHeavyRef.current) {
      setTransitionReady(true);
      return;
    }
    setTransitionReady(false);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        if (active) setTransitionReady(true);
      }, 120);
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }, [session.id]);

  // 头部模型徽标：优先会话自己选的，其次宿主默认；名字太长就把 DeepSeek- 前缀砍掉
  const activeModel = session.model ?? state.defaultModel;
  const shortModelName = React.useMemo(() => {
    if (!activeModel) return null;
    const found = state.models.find((m) => m.provider === activeModel.provider && m.id === activeModel.model);
    return (found?.name ?? activeModel.model).replace(/^DeepSeek-?/i, '') || activeModel.model;
  }, [activeModel, state.models]);
  const effortName = React.useMemo(() => {
    if (!activeModel) return null;
    const found = state.models.find((m) => m.provider === activeModel.provider && m.id === activeModel.model);
    const id = activeModel.reasoningEffort ?? found?.defaultEffort;
    return found?.efforts?.find((e) => e.id === id)?.name ?? null;
  }, [activeModel, state.models]);

  const lastAutoScrollAt = React.useRef(0);
  const pendingScrollForce = React.useRef(false);
  const pendingScrollAnimated = React.useRef(false);
  const suppressAutoScrollUntilRef = React.useRef(0);
  const smoothScrollUntilRef = React.useRef(0);
  const initialTurnIdsRef = React.useRef<Set<string>>(new Set());
  const initialTurnsCapturedRef = React.useRef(false);
  const [errorExpanded, setErrorExpanded] = React.useState(false);
  const lastErrorRef = React.useRef<string | null>(state.error);
  if (state.error) lastErrorRef.current = state.error;
  const displayError = state.error ?? lastErrorRef.current ?? '';
  React.useEffect(() => {
    setErrorExpanded(false);
  }, [state.error]);
  const canExpandError = Boolean(
    displayError && (displayError.length > 52 || displayError.includes('\n')),
  );
  const errorMotion = useCollapsibleMotion(errorExpanded && canExpandError, 110);

  const scrollToLatest = React.useCallback((animated = false, force = false): void => {
    const nowCheck = Date.now();
    if (shouldSuppressAutoScroll(nowCheck, suppressAutoScrollUntilRef.current, force)) return;
    if (!animated && !force && shouldDeferHardScroll(nowCheck, smoothScrollUntilRef.current)) return;
    if (!force && !following.current) return;
    if (force) pendingScrollForce.current = true;
    if (animated) pendingScrollAnimated.current = true;
    if (scrollScheduled.current) return;
    scrollScheduled.current = true;
    scrollFrame.current = requestAnimationFrame(() => {
      const nextForce = pendingScrollForce.current;
      const nextAnimated = pendingScrollAnimated.current;
      pendingScrollForce.current = false;
      pendingScrollAnimated.current = false;
      scrollScheduled.current = false;
      scrollFrame.current = null;
      const now = Date.now();
      if (shouldSuppressAutoScroll(now, suppressAutoScrollUntilRef.current, nextForce)) return;
      if (!nextAnimated && !nextForce && shouldDeferHardScroll(now, smoothScrollUntilRef.current)) return;
      if (!nextForce && !following.current) return;
      // 流式阶段节流改为尾随补帧而非直接丢弃，避免重开后 sessions.get 补齐高度时吞掉最后一次滚底
      const sinceLast = now - lastAutoScrollAt.current;
      if (!nextForce && !nextAnimated && sinceLast < 90) {
        if (!trailingScrollTimerRef.current) {
          trailingScrollTimerRef.current = setTimeout(() => {
            trailingScrollTimerRef.current = null;
            scrollToLatest(false, false);
          }, 90 - sinceLast);
        }
        return;
      }
      lastAutoScrollAt.current = now;
      programmaticUntil.current = now + (nextAnimated ? 700 : 150);
      // 绕开 FlatList.scrollToEnd 内部的 getCellMetricsApprox 估算误差，优先按真实内容高度滚到底
      const targetHeight = Math.max(contentHeight.current, footerBottomRef.current);
      if (targetHeight > 0 && viewportHeight.current > 0) {
        listRef.current?.scrollToOffset({
          offset: Math.max(0, targetHeight - viewportHeight.current),
          animated: nextAnimated,
        });
      } else {
        listRef.current?.scrollToEnd({ animated: nextAnimated });
      }
    });
  }, []);

  const scheduleSettleScroll = React.useCallback(
    (delays: number[], animated = false, force = false): void => {
      for (const timer of settleScrollTimers.current) clearTimeout(timer);
      settleScrollTimers.current = delays.map((ms) =>
        setTimeout(() => {
          if (!following.current) return;
          scrollToLatest(animated, force);
        }, ms),
      );
    },
    [scrollToLatest],
  );

  const runSmoothGlideToBottom = React.useCallback((): void => {
    const now = Date.now();
    programmaticUntil.current = now + 750;
    lastAutoScrollAt.current = now;
    const targetHeight = Math.max(contentHeight.current, footerBottomRef.current);
    const viewport = viewportHeight.current;
    if (targetHeight <= 0 || viewport <= 0) {
      listRef.current?.scrollToEnd({ animated: true });
      return;
    }
    const plan = computeSendScrollPlan({
      distance: distanceFromAnswers.current,
      viewportHeight: viewport,
      contentHeight: targetHeight,
    });
    if (plan.shouldPreJump && plan.preJumpOffset !== null) {
      listRef.current?.scrollToOffset({
        offset: plan.preJumpOffset,
        animated: false,
      });
      if (sendScrollRafRef.current !== null) cancelAnimationFrame(sendScrollRafRef.current);
      sendScrollRafRef.current = requestAnimationFrame(() => {
        sendScrollRafRef.current = null;
        const latestH = Math.max(contentHeight.current, footerBottomRef.current);
        const finalY = Math.max(0, latestH - viewportHeight.current);
        listRef.current?.scrollToOffset({ offset: finalY, animated: true });
      });
      return;
    }
    listRef.current?.scrollToOffset({ offset: plan.finalOffset, animated: true });
  }, []);

  const snapToBottomAfterSend = React.useCallback((keyboardWasOpen = false): void => {
    following.current = true;
    userDragging.current = false;
    touchActive.current = false;
    setShowJump(false);
    const now = Date.now();
    // 锁住程序滚底窗口，避免收键盘与新回合落盘期间触发无动画硬跳或 mid-scroll 重渲染
    programmaticUntil.current = now + 850;
    smoothScrollUntilRef.current = now + SMOOTH_SEND_SCROLL_LOCK_MS;
    for (const timer of settleScrollTimers.current) clearTimeout(timer);
    settleScrollTimers.current = [];
    if (sendScrollTimerRef.current) {
      clearTimeout(sendScrollTimerRef.current);
      sendScrollTimerRef.current = null;
    }
    if (sendScrollRafRef.current !== null) {
      cancelAnimationFrame(sendScrollRafRef.current);
      sendScrollRafRef.current = null;
    }
    // 合并等待一次：让 Keyboard.dismiss() 窗口回弹 + 新用户气泡挂载完成，再发起唯一一次丝滑滚底
    const coalesceMs = keyboardWasOpen || keyboardVisibleRef.current ? 115 : 32;
    sendScrollTimerRef.current = setTimeout(() => {
      sendScrollTimerRef.current = null;
      runSmoothGlideToBottom();
    }, coalesceMs);
  }, [runSmoothGlideToBottom]);

  React.useEffect(() => {
    return () => {
      if (trailingScrollTimerRef.current) {
        clearTimeout(trailingScrollTimerRef.current);
        trailingScrollTimerRef.current = null;
      }
      if (sendScrollTimerRef.current) {
        clearTimeout(sendScrollTimerRef.current);
        sendScrollTimerRef.current = null;
      }
      if (sendScrollRafRef.current !== null) {
        cancelAnimationFrame(sendScrollRafRef.current);
        sendScrollRafRef.current = null;
      }
      if (pinPrependTimerRef.current) {
        clearTimeout(pinPrependTimerRef.current);
        pinPrependTimerRef.current = null;
      }
      for (const timer of settleScrollTimers.current) clearTimeout(timer);
      settleScrollTimers.current = [];
    };
  }, []);

  const prevRunning = React.useRef(running);
  React.useEffect(() => {
    const wasRunning = prevRunning.current;
    prevRunning.current = running;
    if (wasRunning && !running && following.current) {
      // 回合刚结束时 TurnFooterMorph 在 ~240ms 内接棒滑展完毕，随后仅做一次静默贴底校验
      scheduleSettleScroll([280], false);
    }
  }, [running, scheduleSettleScroll]);

  // 新审批卡到达时 CardEntrance 会在 ~230-300ms 内平滑长高，由 handleContentSizeChange
  // 顺着高度增长自然贴底；展开收尾后再做一次静默贴底校验，避免 45ms 时抢滚动二次抖动。
  const approvalCount = Object.keys(state.approvals).length;
  const prevApprovalCountRef = React.useRef(approvalCount);
  React.useEffect(() => {
    const prev = prevApprovalCountRef.current;
    prevApprovalCountRef.current = approvalCount;
    if (approvalCount > prev && following.current) {
      scheduleSettleScroll([320], false);
    }
  }, [approvalCount, scheduleSettleScroll]);

  // 打开会话时先由骨架遮罩接管并在底层完成贴底定位，避免 160ms/420ms 在可见状态下二次抢跳
  React.useEffect(() => {
    following.current = true;
    distanceFromAnswers.current = 0;
    contentHeight.current = 0;
    viewportHeight.current = 0;
    footerLaidOutRef.current = false;
    footerBottomRef.current = 0;
    setVisibleTurnLimit(INITIAL_VISIBLE_TURNS);
    setShowJump(false);
  }, [session.id]);

  // App 从后台回来时，如果原本就在追底，再贴一次
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      scheduleSettleScroll([80, 320], true);
    });
    return () => sub.remove();
  }, [scheduleSettleScroll]);

  React.useEffect(() => {
    const onShow = (): void => {
      keyboardVisibleRef.current = true;
      // 键盘弹出时若处于底部追底状态，用平滑滚动跟进而不是硬跳
      if (keyboardScrollTimer.current) clearTimeout(keyboardScrollTimer.current);
      keyboardScrollTimer.current = setTimeout(() => {
        keyboardScrollTimer.current = null;
        if (following.current) scrollToLatest(true);
      }, 60);
    };
    const onHide = (): void => {
      keyboardVisibleRef.current = false;
    };
    const didShowSub = Keyboard.addListener('keyboardDidShow', onShow);
    const didHideSub = Keyboard.addListener('keyboardDidHide', onHide);
    return () => {
      didShowSub.remove();
      didHideSub.remove();
      if (keyboardScrollTimer.current) {
        clearTimeout(keyboardScrollTimer.current);
        keyboardScrollTimer.current = null;
      }
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    };
  }, [scrollToLatest]);

  React.useEffect(() => {
    if (initialPositioned && turns.length > 0) {
      hadPositionedTurnsRef.current = true;
    }
  }, [initialPositioned, turns.length]);

  React.useEffect(() => {
    const prevId = prevSessionIdRef.current;
    prevSessionIdRef.current = session.id;
    const sameLogical =
      prevId !== null &&
      (prevId === session.id ||
        linksRef.current.some((l) => {
          const ids = [l.id, l.lightSessionId, l.fullSessionId];
          return ids.includes(prevId) && ids.includes(session.id);
        }));
    if (sameLogical && hadPositionedTurnsRef.current && turns.length > 0) {
      // 会话详情页内切换引擎 / 复制上下文到轻引擎时保持原位展示，绝不重置骨架屏闪屏
      return;
    }
    hadPositionedTurnsRef.current = false;
    setInitialPositioned(false);
    smoothScrollUntilRef.current = 0;
    initialTurnIdsRef.current = new Set();
    initialTurnsCapturedRef.current = false;
    if (positionSettleTimer.current) {
      clearTimeout(positionSettleTimer.current);
      positionSettleTimer.current = null;
    }
    if (positionFallbackTimer.current) {
      clearTimeout(positionFallbackTimer.current);
      positionFallbackTimer.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // 会话首次就位后快照已有回合 ID，之后新追加的回合（续聊发送/新回复）才播轻柔入场动画
  React.useEffect(() => {
    if (initialTurnsCapturedRef.current) return;
    if (state.detailLoading) return;
    if (turns.length === 0 || initialPositioned) {
      initialTurnIdsRef.current = new Set(turns.map((t) => t.id));
      initialTurnsCapturedRef.current = true;
    }
  }, [initialPositioned, state.detailLoading, turns]);

  const schedulePositionCommit = React.useCallback((): void => {
    if (initialPositioned || !transitionReady || state.detailLoading || turns.length === 0) return;
    if (contentHeight.current <= 0 || viewportHeight.current <= 0) return;
    const snapBottom = (): void => {
      const targetHeight = Math.max(contentHeight.current, footerBottomRef.current);
      if (targetHeight > 0 && viewportHeight.current > 0) {
        listRef.current?.scrollToOffset({
          offset: Math.max(0, targetHeight - viewportHeight.current),
          animated: false,
        });
      } else {
        listRef.current?.scrollToEnd({ animated: false });
      }
    };
    snapBottom();
    // 等 ListFooterComponent 真实布局完成（确保末条助手回复已完整测量进树）再稳定 80ms 揭开骨架
    if (!footerLaidOutRef.current) return;
    if (positionSettleTimer.current) clearTimeout(positionSettleTimer.current);
    positionSettleTimer.current = setTimeout(() => {
      positionSettleTimer.current = null;
      snapBottom();
      setInitialPositioned(true);
    }, 80);
  }, [initialPositioned, transitionReady, state.detailLoading, turns.length]);

  // 仅在 FlatList 已真实挂载且不再 detailLoading 后才启动兜底超时，彻底消除挂载瞬间抢跑闪烁
  React.useEffect(() => {
    if (initialPositioned || !transitionReady || state.detailLoading || turns.length === 0) return;
    schedulePositionCommit();
    positionFallbackTimer.current = setTimeout(() => {
      positionFallbackTimer.current = null;
      if (positionSettleTimer.current) {
        clearTimeout(positionSettleTimer.current);
        positionSettleTimer.current = null;
      }
      const targetHeight = Math.max(contentHeight.current, footerBottomRef.current);
      if (targetHeight > 0 && viewportHeight.current > 0) {
        listRef.current?.scrollToOffset({
          offset: Math.max(0, targetHeight - viewportHeight.current),
          animated: false,
        });
      } else {
        listRef.current?.scrollToEnd({ animated: false });
      }
      setInitialPositioned(true);
    }, 450);
    return () => {
      if (positionFallbackTimer.current) {
        clearTimeout(positionFallbackTimer.current);
        positionFallbackTimer.current = null;
      }
      if (positionSettleTimer.current) {
        clearTimeout(positionSettleTimer.current);
        positionSettleTimer.current = null;
      }
    };
  }, [initialPositioned, transitionReady, session.id, state.detailLoading, turns.length, schedulePositionCommit]);

  const skeletonShouldCover =
    !transitionReady ||
    (state.detailLoading && turns.length === 0) ||
    (turns.length > 0 && !initialPositioned);

  React.useEffect(() => {
    if (skeletonShouldCover) {
      skeletonOpacity.stopAnimation();
      skeletonOpacity.setValue(1);
      setSkeletonMounted(true);
      return;
    }
    if (!skeletonMounted) return;
    const anim = Animated.timing(skeletonOpacity, {
      toValue: 0,
      duration: 130,
      useNativeDriver: true,
    });
    anim.start(({ finished }) => {
      if (finished) setSkeletonMounted(false);
    });
    return () => anim.stop();
  }, [skeletonShouldCover, skeletonMounted, skeletonOpacity]);

  const handleListLayout = React.useCallback(
    (event: LayoutChangeEvent): void => {
      viewportHeight.current = event.nativeEvent.layout.height;
      if (!initialPositioned) {
        schedulePositionCommit();
      } else {
        scrollToLatest(false);
      }
    },
    [initialPositioned, schedulePositionCommit, scrollToLatest],
  );

  const handleContentSizeChange = React.useCallback(
    (_width: number, height: number): void => {
      const prev = contentHeight.current;
      contentHeight.current = height;
      // 内容收缩（例如回合完成过程块收起）时同步收紧 footerBottomRef，防止残留旧高度导致过滚回弹
      if (height < prev && footerBottomRef.current > height) {
        footerBottomRef.current = height;
      }
      if (!initialPositioned) {
        schedulePositionCommit();
      } else {
        scrollToLatest(false);
      }
    },
    [initialPositioned, schedulePositionCommit, scrollToLatest],
  );

  const handleScroll = React.useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const distance = Math.max(
        0,
        contentSize.height - contentOffset.y - layoutMeasurement.height,
      );
      distanceFromAnswers.current = distance;
      // 只有列表真实收到触摸后才认拖拽，避免测量修正/程序滚动误冻结追底。
      if (userDragging.current && distance > 24) following.current = false;
      const nextJump = distance > 220;
      if (shouldUpdateJumpIndicator(nextJump, Date.now(), programmaticUntil.current)) {
        setShowJump((current) => (current === nextJump ? current : nextJump));
      }
      const nextScrolled = contentOffset.y > 8;
      setScrolled((current) => (current === nextScrolled ? current : nextScrolled));
    },
    [],
  );

  const handleTouchStart = React.useCallback((): void => {
    touchActive.current = true;
    programmaticUntil.current = 0;
  }, []);

  const handleTouchEnd = React.useCallback((): void => {
    touchActive.current = false;
  }, []);

  const handleScrollBeginDrag = React.useCallback((): void => {
    if (!touchActive.current) return;
    userDragging.current = true;
    if (distanceFromAnswers.current > 24) following.current = false;
  }, []);

  const handleMomentumBegin = React.useCallback((): void => {
    if (Date.now() < programmaticUntil.current) return;
    userDragging.current = true;
  }, []);

  const handleScrollSettled = React.useCallback((): void => {
    userDragging.current = false;
    if (distanceFromAnswers.current <= 24) {
      following.current = true;
      setShowJump(false);
    }
  }, []);

  const handleToggleThinking = React.useCallback((): void => {
    suppressAutoScrollUntilRef.current = nextSuppressAutoScrollUntil(Date.now());
  }, []);

  const pendingRewind = React.useRef<{ turnId: string } | null>(null);

  const handlePressUserTurn = React.useCallback(
    (turn: Turn, text: string): void => {
      // 点击只回填，不立刻重跑；点发送时才截断并重试这一轮
      pendingRewind.current = { turnId: turn.id };
      composerRef.current?.setDraft(text);
    },
    [],
  );

  // 换会话时丢掉待重试的回合，避免发到新会话里
  React.useEffect(() => {
    pendingRewind.current = null;
  }, [session.id]);

  const shareTranscriptText = React.useCallback((): void => {
    const message = buildTranscriptMarkdown(session);
    void Share.share({ title: session.title, message }).catch(() => undefined);
  }, [session]);

  /** ZIP 失败（含 web/Expo Go 只有 text 能力）时自动回退文本分享并说明原因 */
  const exportTranscriptZipNow = React.useCallback((): void => {
    void (async () => {
      const result = await exportTranscriptZip(session);
      if (result.ok) return;
      shareTranscriptText();
      store.showInAppNotice({
        kind: 'done',
        title: 'ZIP 导出未完成，已改为文本分享',
        body: result.error ?? '当前平台没有 ZIP 分享能力',
        sessionId: session.id,
        engine: state.engineKind === 'light' ? 'light' : 'full',
      });
    })();
  }, [session, shareTranscriptText, state.engineKind]);

  const isNativePlanSession = Boolean(session.planMode?.native);
  const effectivePlanMode = isNativePlanSession ? Boolean(session.planMode?.active) : planMode;

  React.useEffect(() => {
    if (session.planMode?.native) {
      setPlanMode(session.planMode.active === true);
      setPlanEnforced(true);
    }
  }, [session.planMode?.native, session.planMode?.active]);

  const pendingNativePlanApproval = React.useMemo(
    () =>
      findPendingPlanReviewApproval(state.approvals, link?.fullSessionId ?? session.id) ??
      findPendingPlanReviewApproval(state.approvals, session.id) ??
      findPendingPlanReviewApproval(state.approvals),
    [link?.fullSessionId, session.id, state.approvals],
  );

  const waitingPlanReviewOnly = React.useMemo(
    () =>
      isWaitingOnlyForPlanReview(session.status, state.approvals, link?.fullSessionId ?? session.id) ||
      isWaitingOnlyForPlanReview(session.status, state.approvals, session.id) ||
      isWaitingOnlyForPlanReview(session.status, state.approvals),
    [link?.fullSessionId, session.id, session.status, state.approvals],
  );
  const composerRunning = running && !waitingPlanReviewOnly;

  const exitPlanMode = React.useCallback((): void => {
    const saved = planRestore.current;
    planRestore.current = null;
    planPendingAfterCountRef.current = null;
    clearSessionPlanPending(session.id);
    setPlanMode(false);
    setPlanEnforced(true);
    if (pendingNativePlanApproval) {
      setActiveNativePlanApproval(null);
      void store.dismissPlanReview(pendingNativePlanApproval.id, { exitPlanMode: true });
      return;
    }
    if (session.planMode?.native) {
      void store.setPlanMode(false);
      return;
    }
    if (saved?.permission) void store.setPermission(saved.permission, saved.sessionId);
  }, [pendingNativePlanApproval, session.id, session.planMode?.native]);

  const enterPlanMode = React.useCallback(async (): Promise<{ native: boolean }> => {
    if (state.engineKind !== 'light') {
      planRestore.current = null;
      setPlanMode(true);
      setPlanEnforced(true);
      const nativeOk = await store.setPlanMode(true);
      if (nativeOk) return { native: true };
      const plan = resolvePlanModePermissionForEngine(
        state.engineKind,
        state.permissions,
        session.permission ?? state.defaultPermission ?? null,
      );
      planRestore.current = plan.restore
        ? { sessionId: session.id, permission: plan.restore }
        : null;
      setPlanEnforced(plan.enforced);
      if (plan.apply) await store.setPermission(plan.apply).catch(() => undefined);
      if (plan.notice) Alert.alert('计划模式', plan.notice);
      return { native: false };
    }
    // 快速模式的 planOnly 已经真正不暴露工具，不碰权限
    const plan = resolvePlanModePermissionForEngine(
      state.engineKind,
      state.permissions,
      session.permission ?? state.defaultPermission ?? null,
    );
    planRestore.current = plan.restore
      ? { sessionId: session.id, permission: plan.restore }
      : null;
    setPlanMode(true);
    setPlanEnforced(plan.enforced);
    if (plan.apply) await store.setPermission(plan.apply).catch(() => undefined);
    if (plan.notice) Alert.alert('计划模式', plan.notice);
    return { native: false };
  }, [
    session.id,
    session.permission,
    state.defaultPermission,
    state.engineKind,
    state.permissions,
  ]);

  React.useEffect(() => {
    setPlanTurnIds({});
    setApprovedPlanTurnIds({});
    setKeptPlanTurnIds({});
    setActivePlanTurnId(null);
    setActiveWalkthroughTurnId(null);
    setActiveNativePlanApproval(null);
    autoOpenedNativePlanIdsRef.current.clear();
    autoOpenedPlanTurnsRef.current.clear();
    planPendingAfterCountRef.current =
      consumeNextStartPlan() || consumeSessionNextTurnPlan(session.id) ? 0 : null;
  }, [session.id]);

  const openPlanReview = React.useCallback((turnId: string, auto = false): void => {
    if (auto) {
      if (autoOpenedPlanTurnsRef.current.has(turnId)) return;
      autoOpenedPlanTurnsRef.current.add(turnId);
    }
    setActivePlanTurnId(turnId);
  }, []);

  React.useEffect(() => {
    const afterCount = planPendingAfterCountRef.current;
    if (afterCount === null) return;
    for (let i = session.turns.length - 1; i >= afterCount; i--) {
      const candidate = session.turns[i];
      if (candidate?.role === 'assistant') {
        planPendingAfterCountRef.current = null;
        recordPlanTurnId(candidate.id);
        setPlanTurnIds((prev) => (prev[candidate.id] ? prev : { ...prev, [candidate.id]: true }));
        break;
      }
    }
  }, [session.turns]);

  const approvePlanTurn = React.useCallback((turnId: string, options?: { allowKept?: boolean }): void => {
    if (approvingPlanRef.current) return;
    const snap = store.getSnapshot();
    const liveDetail = snap.detail;
    if (liveDetail?.status === 'running' || liveDetail?.status === 'waiting_approval') return;
    const liveTurns = liveDetail?.turns ?? [];
    const idx = liveTurns.findIndex((t) => t.id === turnId);
    const curState =
      idx >= 0
        ? resolvePlanTurnState(liveTurns, idx, {
            planTurnIds: planTurnIdsRef.current,
            approvedPlanTurnIds: approvedPlanTurnIdsRef.current,
            keptPlanTurnIds: keptPlanTurnIdsRef.current,
          })
        : null;
    if (
      idx >= 0 &&
      curState !== 'pending' &&
      !(options?.allowKept && curState === 'kept')
    ) {
      return;
    }
    approvingPlanRef.current = true;
    markPlanTurnApprovedId(turnId);
    setKeptPlanTurnIds((prev) => {
      if (!prev[turnId]) return prev;
      const next = { ...prev };
      delete next[turnId];
      return next;
    });
    setApprovedPlanTurnIds((prev) => ({ ...prev, [turnId]: true }));
    setActivePlanTurnId(null);

    // 必须在 send 之前由 store.approveAndExecutePlan await setPermission，避免完整宿主权限竞态
    const saved = planRestore.current;
    planRestore.current = null;
    planPendingAfterCountRef.current = null;
    const targetSessionId = liveDetail?.id ?? '';
    if (targetSessionId) clearSessionPlanPending(targetSessionId);
    setPlanMode(false);
    setPlanEnforced(true);

    const fallbackRestore =
      !saved?.permission && snap.engineKind !== 'light' && liveDetail?.permission === 'plan'
        ? snap.defaultPermission && snap.defaultPermission !== 'plan'
          ? snap.defaultPermission
          : snap.permissions.find((p) => p.value !== 'plan')?.value ?? 'default'
        : null;

    void store
      .approveAndExecutePlan({
        turnId,
        executePrompt: PLAN_EXECUTE_PROMPT,
        restorePermission: saved?.permission ?? fallbackRestore,
        sessionId: saved?.sessionId ?? targetSessionId,
        recordedPlanTurnIds: planTurnIdsRef.current,
      })
      .finally(() => {
        approvingPlanRef.current = false;
      });
  }, []);

  const keepPlanTurn = React.useCallback(
    (turnId: string): void => {
      markPlanTurnKeptId(turnId);
      setKeptPlanTurnIds((prev) => (prev[turnId] ? prev : { ...prev, [turnId]: true }));
      setActivePlanTurnId(null);
      exitPlanMode();
    },
    [exitPlanMode],
  );

  const executeKeptPlanTurn = React.useCallback(
    (turnId: string): void => {
      approvePlanTurn(turnId, { allowKept: true });
    },
    [approvePlanTurn],
  );

  const openWalkthrough = React.useCallback((turnId: string): void => {
    setActivePlanTurnId(null);
    setActiveNativePlanApproval(null);
    setActiveWalkthroughTurnId(turnId);
  }, []);

  const revisePlanTurn = React.useCallback((): void => {
    if (!planMode) void enterPlanMode();
    composerRef.current?.setDraft('按我的意见调整计划：');
  }, [enterPlanMode, planMode]);

  const handleToggleSpeak = React.useCallback((turnId: string, text: string): void => {
    void store.toggleSpeakTurn(turnId, text);
  }, []);

  React.useEffect(() => {
    if (state.voiceFeedback?.tone !== 'info') return;
    const timer = setTimeout(() => {
      store.dismissVoiceFeedback();
    }, 3500);
    return () => clearTimeout(timer);
  }, [state.voiceFeedback]);

  const handleRegenerateTurn = React.useCallback((userTurnId: string, userText: string): void => {
    void store.rewindAndRerun(userTurnId, userText);
  }, []);

  const handleStopRun = React.useCallback((): void => {
    void store.stop();
  }, []);

  const handlePickPreset = React.useCallback((id: string): void => {
    void store.setPreset(id);
  }, []);

  const handlePickPermission = React.useCallback((value: string): void => {
    void store.setPermission(value);
  }, []);

  const handleRemoveAttachment = React.useCallback((id: string): void => {
    store.removeAttachment(id);
  }, []);

  const handlePickAttachment = React.useCallback((kind: AttachmentKind): void => {
    void store.attachFromPicker(kind);
  }, []);

  const executeCommand = React.useCallback(
    (command: CommandDef): void => {
      switch (command.id) {
        case 'plan':
          if (effectivePlanMode || pendingNativePlanApproval) exitPlanMode();
          else void enterPlanMode();
          return;
        case 'compact':
          void store.compactSession();
          return;
        case 'model':
          store.openModelSheet();
          return;
        case 'permission': {
          const options = state.permissions.slice(0, 3).map((permission) => ({
            text: permission.name,
            onPress: () => void store.setPermission(permission.value),
          }));
          Alert.alert(
            '工作权限',
            state.permissions.length > 0
              ? '选择当前会话的工作权限'
              : '宿主还没有报告可用权限。',
            [...options, { text: '取消', style: 'cancel' as const }],
          );
          return;
        }
        case 'export':
          Alert.alert('导出会话', '选择导出方式', [
            { text: '分享 Markdown 文本', onPress: shareTranscriptText },
            { text: '导出 ZIP 包（含会话 JSON）', onPress: exportTranscriptZipNow },
            { text: '取消', style: 'cancel' as const },
          ]);
          return;
        case 'skill':
          Alert.alert('技能 / 插件', '技能和插件放在最后阶段实现；现在先用模型和内置工具。', [
            { text: '知道了' },
          ]);
          return;
        default:
          return;
      }
    },
    [
      enterPlanMode,
      exitPlanMode,
      exportTranscriptZipNow,
      planMode,
      shareTranscriptText,
      state.permissions,
    ],
  );

  const handleOpenNativePlanReview = React.useCallback((approval: Approval): void => {
    setActiveWalkthroughTurnId(null);
    setActivePlanTurnId(null);
    setActiveNativePlanApproval(approval);
  }, []);
  const handleApproveNativePlan = React.useCallback((approval: Approval): void => {
    setActiveNativePlanApproval(null);
    void store.answerPlanReview(approval.id, 'approve');
  }, []);
  const handleKeepNativePlan = React.useCallback((approval: Approval): void => {
    setActiveNativePlanApproval(null);
    void store.dismissPlanReview(approval.id, { exitPlanMode: true });
  }, []);
  const handleExecuteKeptNativePlan = React.useCallback(
    (_approval: Approval): void => {
      setActiveNativePlanApproval(null);
      if (effectivePlanMode) {
        setPlanMode(false);
        setPlanEnforced(true);
        if (session.planMode?.native) {
          void store.setPlanMode(false).finally(() => {
            void store.send(PLAN_EXECUTE_PROMPT, { skipRoute: true });
          });
          return;
        }
      }
      void store.send(PLAN_EXECUTE_PROMPT, { skipRoute: true });
    },
    [effectivePlanMode, session.planMode?.native],
  );

  const sendPlanPrompt = React.useCallback(
    (rawText: string, options?: { forceNative?: boolean; revise?: boolean }): void => {
      const useNative = options?.forceNative ?? isNativePlanSession;
      if (pendingNativePlanApproval && waitingPlanReviewOnly) {
        setActiveNativePlanApproval(null);
        composerRef.current?.setDraft('');
        snapToBottomAfterSend();
        void store
          .send(rawText, {
            keepPlanningOnReview: true,
            skipRoute: true,
          })
          .then((sent) => {
            if (!sent) composerRef.current?.restoreDraftIfEmpty(rawText);
          });
        return;
      }
      const planText = useNative
        ? rawText
        : state.engineKind === 'light'
          ? options?.revise
            ? buildPlanPrompt(rawText, { revise: true })
            : rawText
          : buildPlanPrompt(rawText, { revise: options?.revise });
      planPendingAfterCountRef.current = useNative ? null : session.turns.length;
      composerRef.current?.setDraft('');
      snapToBottomAfterSend();
      void store
        .send(planText, {
          ...(state.engineKind === 'light' ? { planOnly: true, skipRoute: true } : {}),
        })
        .then((sent) => {
          if (!sent) {
            planPendingAfterCountRef.current = null;
            composerRef.current?.restoreDraftIfEmpty(rawText);
          }
        });
    },
    [
      isNativePlanSession,
      pendingNativePlanApproval,
      session.turns.length,
      snapToBottomAfterSend,
      state.engineKind,
      waitingPlanReviewOnly,
    ],
  );

  const send = React.useCallback(
    (draftText: string, delivery?: 'steer' | 'queue'): void => {
      const raw = draftText.trim();
      const hasDraftText = raw.length > 0;
      if (looksLikeCommand(raw)) {
        const parsed = parseSlashCommand(raw);
        if (!parsed) {
          store.setError(UNKNOWN_COMMAND_HINT);
          return;
        }
        if (parsed.command.disabled) {
          store.setError(parsed.command.hint ?? '这个命令还没开放');
          return;
        }
        if (parsed.command.id === 'plan' && parsed.args) {
          const planArgs = parsed.args;
          composerRef.current?.setDraft('');
          Keyboard.dismiss();
          if (pendingNativePlanApproval && waitingPlanReviewOnly) {
            sendPlanPrompt(planArgs, { forceNative: true, revise: true });
            return;
          }
          if (!effectivePlanMode) {
            void enterPlanMode().then(({ native }) => {
              sendPlanPrompt(planArgs, { forceNative: native });
            });
          } else {
            sendPlanPrompt(planArgs, { revise: timelineMeta.latestPendingPlanTurnId !== null });
          }
          return;
        }
        executeCommand(parsed.command);
        composerRef.current?.setDraft('');
        Keyboard.dismiss();
        return;
      }
      const hasAttachments = state.pendingAttachments.length > 0;
      if (composerRunning && !hasDraftText && !hasAttachments) {
        void store.stop();
        return;
      }
      if (!hasDraftText && !hasAttachments) return;
      // 发送后立刻清空输入框并回到底部，再收键盘：避免异步落盘期间输入框带着旧字跟键盘一起卡顿，
      // 也确保用户在历史消息区发送/插话后自动回到最新对话。
      const text = raw;
      if (readOnly && !(!link && foreignEngine === 'light') && !link) {
        Keyboard.dismiss();
        store.setError('这个会话属于另一个引擎；点横幅切换后继续。');
        return;
      }
      const wasKeyboardOpen = keyboardVisibleRef.current;
      composerRef.current?.setDraft('');
      Keyboard.dismiss();
      snapToBottomAfterSend(wasKeyboardOpen);
      if (readOnly) {
        // 轻引擎会话在完整引擎里只读：直接交接过去再发，不让用户卡在提示上
        if (!link && foreignEngine === 'light') {
          void store.continueCurrentInFull(text).then((outcome) => {
            // seed 已进完整引擎：新消息已经在完整会话里，绝不能再 send 一次
            if (outcome.ok || outcome.stage === 'seed-sent') {
              return;
            }
            // 只有 seed 前失败才能安全降级回轻引擎重发；跳过预路由，避免再次触发交接
            if (outcome.stage === 'before-seed' && state.engineKind === 'light') {
              void store.send(text, { skipRoute: true }).then((sent) => {
                if (!sent) composerRef.current?.restoreDraftIfEmpty(text);
              });
              return;
            }
            composerRef.current?.restoreDraftIfEmpty(text);
          });
          return;
        }
        if (link) {
          const target = link.activeSide === 'full' ? 'full' : 'light';
          void store.switchEngine(target).then((ok) => {
            if (ok) {
              void store.openSession(link.id).then(() => {
                void store.send(text).then((sent) => {
                  if (!sent) composerRef.current?.restoreDraftIfEmpty(text);
                });
              });
            } else {
              composerRef.current?.restoreDraftIfEmpty(text);
            }
          });
          return;
        }
      }
      // 对标 Antigravity：处于计划模式或存在待确认方案时，即使后续消息没带 /plan，
      // 非执行消息也自动继续更新 Plan 文档；仅当命中明确无歧义执行口令才触发执行。
      if (effectivePlanMode || (pendingNativePlanApproval && waitingPlanReviewOnly)) {
        if (isExplicitPlanExecutionCommand(text)) {
          if (pendingNativePlanApproval) {
            handleApproveNativePlan(pendingNativePlanApproval);
            return;
          }
          if (timelineMeta.latestPendingPlanTurnId) {
            approvePlanTurn(timelineMeta.latestPendingPlanTurnId);
            return;
          }
        }
        const hasPriorPlan =
          Boolean(pendingNativePlanApproval) ||
          timelineMeta.latestPendingPlanTurnId !== null ||
          Object.keys(planTurnIdsRef.current).length > 0;
        sendPlanPrompt(text, { revise: hasPriorPlan });
        return;
      }
      const rewind = pendingRewind.current;
      if (rewind) {
        // 有回填标记：这一次发送先回退到该回合之前，再带上（可编辑的）文本重试
        pendingRewind.current = null;
        void store.rewindAndRerun(rewind.turnId, text).then((ok) => {
          if (!ok) {
            pendingRewind.current = rewind;
            composerRef.current?.restoreDraftIfEmpty(text);
          }
        });
        return;
      }
      // 失败时把用户这句话放回去
      void store.send(text, delivery ? { delivery } : {}).then((ok) => {
        if (!ok) composerRef.current?.restoreDraftIfEmpty(text);
      });
    },
    [
      approvePlanTurn,
      composerRunning,
      effectivePlanMode,
      enterPlanMode,
      executeCommand,
      foreignEngine,
      handleApproveNativePlan,
      link,
      pendingNativePlanApproval,
      readOnly,
      sendPlanPrompt,
      snapToBottomAfterSend,
      state.engineKind,
      state.pendingAttachments.length,
      timelineMeta.latestPendingPlanTurnId,
      waitingPlanReviewOnly,
    ],
  );

  const renderTurn = React.useCallback(
    ({ item, index }: { item: Turn; index: number }): React.ReactElement => {
      const realIndex = turnWindowStart + index;
      const meta = timelineMeta.byIndex[realIndex];
      const planState = meta?.planState ?? null;
      const previousUserTurnId = meta?.previousUserTurnId;
      const previousUserText = meta?.previousUserText;
      return (
        <TurnView
          turn={item}
          animateEntrance={shouldAnimateTurnEntrance(
            item.id,
            initialTurnIdsRef.current,
            initialTurnsCapturedRef.current,
          )}
          approvals={meta?.hasApprovalOrTool ? state.approvals : EMPTY_APPROVALS}
          onToggleThinking={handleToggleThinking}
          onPressUserTurn={handlePressUserTurn}
          expandProcess={!state.collapseProcess}
          fontScale={state.chatFontScale}
          selectionResetKey={selectionResetKey}
          previousUserTurnId={previousUserTurnId}
          previousUserText={previousUserText}
          sessionTitle={session.title}
          isPlanTurn={planState !== null}
          planApproved={planState === 'approved'}
          planStatus={planState ?? undefined}
          onApprovePlan={planState === 'pending' ? approvePlanTurn : undefined}
          onKeepPlan={planState === 'pending' ? keepPlanTurn : undefined}
          onExecuteKeptPlan={planState === 'kept' ? executeKeptPlanTurn : undefined}
          onOpenPlanReview={openPlanReview}
          isPlanExecutionTurn={meta?.isPlanExecutionTurn === true}
          onOpenWalkthrough={openWalkthrough}
          onOpenNativePlanReview={handleOpenNativePlanReview}
          onApproveNativePlan={!readOnly ? handleApproveNativePlan : undefined}
          onKeepNativePlan={!readOnly ? handleKeepNativePlan : undefined}
          onExecuteKeptNativePlan={!readOnly ? handleExecuteKeptNativePlan : undefined}
          speechSupported={state.speechSupported}
          speakingTurnId={state.speakingTurnId}
          speakingPhase={state.speakingPhase}
          onToggleSpeak={handleToggleSpeak}
          isPastTurn={realIndex < turns.length - 1}
          interactiveDisabled={readOnly}
          lastStreamActivityAt={item.status === 'streaming' ? state.lastStreamActivityAt : undefined}
          onRegenerate={
            previousUserTurnId && previousUserText && item.status !== 'streaming'
              ? handleRegenerateTurn
              : undefined
          }
          fallbackDurationMs={
            realIndex === lastAssistantIndex && item.status !== 'streaming' && session.updatedAt > item.createdAt
              ? session.updatedAt - item.createdAt
              : undefined
          }
        />
      );
    },
    [
      approvePlanTurn,
      executeKeptPlanTurn,
      handleApproveNativePlan,
      handleExecuteKeptNativePlan,
      handleKeepNativePlan,
      handleOpenNativePlanReview,
      handlePressUserTurn,
      handleRegenerateTurn,
      handleToggleSpeak,
      handleToggleThinking,
      keepPlanTurn,
      lastAssistantIndex,
      openPlanReview,
      openWalkthrough,
      readOnly,
      selectionResetKey,
      session.title,
      session.updatedAt,
      state.approvals,
      state.chatFontScale,
      state.collapseProcess,
      state.lastStreamActivityAt,
      state.speechSupported,
      state.speakingTurnId,
      state.speakingPhase,
      timelineMeta,
      turnWindowStart,
      turns.length,
    ],
  );

  const activePlanReview = React.useMemo(() => {
    if (!activePlanTurnId) return null;
    const index = session.turns.findIndex((t) => t.id === activePlanTurnId);
    if (index < 0) return null;
    const turn = session.turns[index];
    if (!turn || turn.role !== 'assistant') return null;
    const text = turn.blocks
      .map((b) => (b.kind === 'text' ? b.text : ''))
      .join('');
    const planState =
      resolvePlanTurnState(session.turns, index, {
        planTurnIds,
        approvedPlanTurnIds,
        keptPlanTurnIds,
      }) ?? (turn.status === 'streaming' ? 'streaming' : 'pending');
    return {
      turnId: turn.id,
      text,
      streaming: planState === 'streaming',
      approved: planState === 'approved',
      superseded: planState === 'superseded',
      status: planState,
    };
  }, [activePlanTurnId, approvedPlanTurnIds, keptPlanTurnIds, planTurnIds, session.turns]);

  const activeWalkthrough = React.useMemo(() => {
    if (!activeWalkthroughTurnId) return null;
    const turn = session.turns.find((t) => t.id === activeWalkthroughTurnId);
    if (!turn || turn.role !== 'assistant') return null;
    return summarizeExecutionWalkthrough(turn);
  }, [activeWalkthroughTurnId, session.turns]);

  const renderEmpty = React.useCallback(
    (): React.ReactElement | null => {
      if (state.detailLoading || !foreignEngine) return null;
      return (
        <View style={styles.emptyChat}>
          <Text style={styles.emptyChatTitle}>
            {foreignEngine === 'full' ? '该会话保存在完整模式中' : '该会话保存在快速模式中'}
          </Text>
          <Text style={styles.emptyChatText}>
            当前暂无本地历史快照，切换到对应模式即可拉取全部上下文并继续对话
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              foreignEngine === 'full' ? '切换到完整模式并查看' : '切换回快速模式并查看'
            }
            onPress={resumeOnActiveSide}
            style={({ pressed }) => [
              styles.readOnlyAction,
              { alignSelf: 'center', marginTop: 8, paddingHorizontal: 14, paddingVertical: 8 },
              pressed && { opacity: 0.7 },
            ]}
          >
            <Text style={styles.readOnlyActionText}>
              {foreignEngine === 'full' ? '切换到完整模式并加载 ›' : '切换回快速模式并加载 ›'}
            </Text>
          </Pressable>
        </View>
      );
    },
    [foreignEngine, resumeOnActiveSide, state.detailLoading, styles],
  );

  const handleFooterLayout = React.useCallback(
    (event: LayoutChangeEvent): void => {
      if (turns.length === 0 || state.detailLoading) return;
      footerBottomRef.current = event.nativeEvent.layout.y + event.nativeEvent.layout.height;
      footerLaidOutRef.current = true;
      if (!initialPositioned) {
        schedulePositionCommit();
      }
    },
    [initialPositioned, schedulePositionCommit, state.detailLoading, turns.length],
  );

  const handleLoadOlderTurns = React.useCallback((): void => {
    following.current = false;
    setPinVisibleOnPrepend(true);
    setVisibleTurnLimit((n) => n + LOAD_OLDER_TURNS_STEP);
    if (pinPrependTimerRef.current) clearTimeout(pinPrependTimerRef.current);
    pinPrependTimerRef.current = setTimeout(() => {
      pinPrependTimerRef.current = null;
      setPinVisibleOnPrepend(false);
    }, 450);
  }, []);

  const listExtraData = React.useMemo(
    () => ({
      approvals: state.approvals,
      planTurnIds,
      approvedPlanTurnIds,
      keptPlanTurnIds,
      turnWindowStart,
    }),
    [approvedPlanTurnIds, keptPlanTurnIds, planTurnIds, state.approvals, turnWindowStart],
  );

  return (
    <View style={styles.root}>
      <View
        style={[styles.header, scrolled && styles.headerScrolled]}
        onLayout={(event) => {
          const next = Math.round(Math.max(0, event.nativeEvent.layout.height - topInset));
          setHeaderH((current) => (current === next ? current : next));
        }}
      >
        <IconButton icon="back" label="返回会话列表" onPress={() => store.closeSession()} />
        <View style={styles.headerCenter}>
          <Text style={styles.titleText} numberOfLines={1}>
            {session.title}
          </Text>
          <View style={styles.headerMetaRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`模型选择：${shortModelName ?? '模型'}`}
              onPress={() => store.openModelSheet()}
              style={({ pressed }) => [styles.headerSubtitleRow, pressed && { opacity: 0.7 }]}
              hitSlop={6}
            >
              <Text style={styles.presetText} numberOfLines={1}>
                {shortModelName ?? '模型'}
                {effortName ? ` · ${effortName}` : ''}
              </Text>
              <BrandIcon name="chevronDown" size={10} color={palette.textFaint} />
            </Pressable>
            {headerMetricLabel ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="查看会话速度与 Token 统计"
                onPress={() => setMetricsModalOpen(true)}
                hitSlop={6}
                style={({ pressed }) => [styles.metricHeaderPill, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.metricHeaderPillText} numberOfLines={1}>
                  {headerMetricLabel}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
        <View style={styles.headerRight}>
          <EngineBadge
            kind={engineBadge.kind}
            label={linkTag?.temporary ? linkTag.label : engineBadge.label}
            switching={state.engine.mode === 'starting-proot'}
            onPress={
              engineSwitch.ok
                ? () => {
                    // 完整 → 轻：只有轻出身、临时租用完整引擎的会话才给"回轻"选项；
                    // 完整出身（含「在轻引擎继续」复制出来的）永远不提供切轻。
                    if (state.engine.mode === 'full') {
                      // 逻辑会话其实在轻侧（完整引擎里只读查看）：直接切回轻引擎即可。
                      if (link && link.activeSide === 'light') {
                        void store.switchEngine('light').then((ok) => {
                          if (ok) void store.openSession(link.id);
                        });
                        return;
                      }
                      if (link && linkTag && !linkTag.temporary) {
                        Alert.alert(
                          '完整会话',
                          '这个会话一开始就是完整模式，按规则不允许切到快速模式。需要快速会话请先返回列表新建；完整会话会继续留在完整模式。',
                          [{ text: '知道了' }],
                        );
                        return;
                      }
                      if (!link || !linkTag) {
                        Alert.alert(
                          '完整会话',
                          '这个会话一开始就是完整模式，按规则不允许切到快速模式。需要快速会话请先返回列表新建；完整会话会继续留在完整模式。',
                          [{ text: '知道了' }],
                        );
                        return;
                      }
                      const fullId = link.fullSessionId ?? session.id;
                      Alert.alert(
                        '切回快速模式',
                        link.pendingReturn
                          ? '当前是快速会话临时使用完整模式，上次自动切回没有完成。现在重试切回（幂等，不会重复追加），或只切回快速模式。'
                          : '当前是快速会话临时使用完整模式。跑完这一轮会自动切回；也可以现在只切回快速模式（这条会话之后只读），或把上下文复制到快速模式继续。',
                        [
                          ...(link.pendingReturn
                            ? [
                                {
                                  text: '重试切回',
                                  onPress: () => void store.retryPendingReturn(link.id),
                                },
                              ]
                            : []),
                          {
                            text: '在快速模式继续（复制上下文）',
                            onPress: () => void store.continueFullInLight(fullId),
                          },
                          {
                            text: '仅切回快速模式',
                            onPress: () => void store.switchEngine('light'),
                          },
                          { text: '取消', style: 'cancel' as const },
                        ],
                      );
                      return;
                    }
                    // 轻 → 完整：切引擎并在完整侧自动加载当前完整会话（若已是当前链路会话）
                    // 轻出身会话则保持只读，等待用户点「用完整模式继续」。
                    if (state.engine.mode === 'light') {
                      const targetId = link?.id ?? (foreignEngine === 'full' ? session.id : null);
                      void store.switchEngine('full').then((ok) => {
                        if (ok && targetId && (store.getSnapshot().detail?.turns.length ?? 0) === 0) {
                          void store.openSession(targetId);
                        }
                      });
                    }
                  }
                : undefined
            }
          />
          <IconButton icon="folderOpen" label="生成文件" onPress={openGeneratedFiles} />
        </View>
      </View>

      <SmoothKeyboardAvoid style={[styles.bodyWrap, { marginTop: headerH }]}>
        <EngineSwitchBanner
          mode={state.engine.mode}
          progress={state.engine.progress}
          phaseText={state.engine.host?.phase}
        />
        <AnimatedBannerSlot visible={readOnly}>
          <View style={styles.readOnlyWrap}>
            <Pressable onPress={resumeOnActiveSide}>
              <Text style={styles.readOnly}>{readOnlyText}</Text>
            </Pressable>
            {!link && foreignEngine === 'light' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="用完整模式继续这个会话"
                onPress={continueInFull}
                style={({ pressed }) => [styles.readOnlyAction, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.readOnlyActionText}>用完整模式继续这个会话 ›</Text>
              </Pressable>
            ) : null}
            {link?.activeSide === 'full' && state.engine.mode === 'light' ? (
              link.pendingReturn ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重试自动切回快速"
                  onPress={() => void store.retryPendingReturn(link.id)}
                  style={({ pressed }) => [styles.readOnlyAction, pressed && { opacity: 0.7 }]}
                >
                  <Text style={styles.readOnlyActionText}>重试切回快速（不会重复追加）›</Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="用快速模式继续这个会话"
                  onPress={() => void store.continueFullInLightFromLight(link.fullSessionId ?? link.id)}
                  style={({ pressed }) => [styles.readOnlyAction, pressed && { opacity: 0.7 }]}
                >
                  <Text style={styles.readOnlyActionText}>用快速模式继续这个会话（复制上下文）›</Text>
                </Pressable>
              )
            ) : null}
          </View>
        </AnimatedBannerSlot>
        <AnimatedBannerSlot visible={!readOnly && Boolean(pendingReturn)}>
          <View style={styles.readOnlyWrap}>
            <Text style={styles.readOnly}>
              自动切回快速未完成：{pendingReturn?.error ?? '未知原因'}。这一轮正文仍在完整会话里，重试不会重复追加。
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重试自动切回快速"
              onPress={() => void store.retryPendingReturn(link?.id)}
              style={({ pressed }) => [styles.readOnlyAction, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.readOnlyActionText}>重试切回快速 ›</Text>
            </Pressable>
          </View>
        </AnimatedBannerSlot>
        <AnimatedBannerSlot visible={effectivePlanMode || Boolean(pendingNativePlanApproval)}>
          <View style={styles.planBanner}>
            <Text style={styles.planBannerText}>
              {pendingNativePlanApproval
                ? '方案待确认 · 直接发消息可继续修订方案，或点「仅保留 / 执行」'
                : state.engineKind === 'light'
                  ? '计划模式 · 只出方案不改文件，后续追问自动更新方案'
                  : isNativePlanSession
                    ? '计划模式（DSH 原生）· 探索并起草方案，直接发消息可续改'
                    : planEnforced
                      ? '计划模式 · 只读权限，只出方案不执行写操作'
                      : PLAN_UNENFORCED_LABEL}
            </Text>
            <View style={styles.planBannerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="退出计划并直接执行"
                onPress={() => {
                  if (composerRunning) return;
                  if (pendingNativePlanApproval) {
                    handleApproveNativePlan(pendingNativePlanApproval);
                    return;
                  }
                  const pendingPlanId = timelineMeta.latestPendingPlanTurnId;
                  if (pendingPlanId) {
                    approvePlanTurn(pendingPlanId);
                    return;
                  }
                  const saved = planRestore.current;
                  planRestore.current = null;
                  planPendingAfterCountRef.current = null;
                  clearSessionPlanPending(session.id);
                  setPlanMode(false);
                  setPlanEnforced(true);
                  const fallbackRestore =
                    !saved?.permission && state.engineKind !== 'light' && session.permission === 'plan'
                      ? state.defaultPermission && state.defaultPermission !== 'plan'
                        ? state.defaultPermission
                        : state.permissions.find((p) => p.value !== 'plan')?.value ?? 'default'
                      : null;
                  const restorePermission = saved?.permission ?? fallbackRestore;
                  const curDraft = composerRef.current?.getDraft() ?? '';
                  const textToRun = curDraft.trim() ? stripPlanPromptPrefix(curDraft) : PLAN_EXECUTE_PROMPT;
                  if (curDraft.trim()) composerRef.current?.setDraft('');
                  void store.approveAndExecutePlan({
                    turnId: '',
                    executePrompt: textToRun,
                    restorePermission,
                    sessionId: saved?.sessionId ?? session.id,
                    recordedPlanTurnIds: planTurnIds,
                  });
                }}
                style={({ pressed }) => [styles.planBannerBtn, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.planBannerBtnText}>批准并执行</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="退出计划模式"
                onPress={exitPlanMode}
                style={({ pressed }) => [styles.planBannerBtnGhost, pressed && { opacity: 0.7 }]}
              >
                <Text style={styles.planBannerBtnGhostText}>
                  {pendingNativePlanApproval ? '仅保留' : '退出'}
                </Text>
              </Pressable>
            </View>
          </View>
        </AnimatedBannerSlot>
        <View style={styles.listWrap}>
          {transitionReady ? (
            <FlatList
              ref={listRef}
              style={[styles.list, turns.length > 0 && !initialPositioned && { opacity: 0 }]}
              data={visibleTurns}
              renderItem={renderTurn}
              keyExtractor={(turn, index) => `${turn.id ?? turn.runId ?? 'turn'}#${turnWindowStart + index}`}
              extraData={listExtraData}
              ItemSeparatorComponent={TurnSeparator}
              ListHeaderComponent={
                hiddenOlderTurns > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`查看更早的 ${hiddenOlderTurns} 条消息`}
                    onPress={handleLoadOlderTurns}
                    style={({ pressed }) => [styles.loadOlderBtn, pressed && { opacity: 0.7 }]}
                  >
                    <Text style={styles.loadOlderText}>
                      查看更早的 {hiddenOlderTurns} 条消息
                    </Text>
                  </Pressable>
                ) : undefined
              }
              ListEmptyComponent={renderEmpty}
              contentContainerStyle={styles.listContent}
              onLayout={handleListLayout}
              onContentSizeChange={handleContentSizeChange}
              onScroll={handleScroll}
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
              onScrollBeginDrag={handleScrollBeginDrag}
              onMomentumScrollBegin={handleMomentumBegin}
              onScrollEndDrag={handleScrollSettled}
              onMomentumScrollEnd={handleScrollSettled}
              scrollEventThrottle={8}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              initialNumToRender={Math.max(1, visibleTurns.length)}
              maxToRenderPerBatch={Math.max(6, visibleTurns.length)}
              windowSize={7}
              updateCellsBatchingPeriod={16}
              removeClippedSubviews={false}
              ListFooterComponent={
                <View style={styles.listFooter} onLayout={handleFooterLayout} />
              }
              maintainVisibleContentPosition={
                initialPositioned && pinVisibleOnPrepend ? { minIndexForVisible: 0 } : undefined
              }
            />
          ) : null}

          {skeletonShouldCover || skeletonMounted ? (
            <Animated.View
              style={[styles.skeletonOverlay, { opacity: skeletonOpacity }]}
              pointerEvents="none"
            >
              <ChatSkeleton />
            </Animated.View>
          ) : null}

          <View style={styles.jumpWrap} pointerEvents="box-none">
            <JumpButton
              visible={showJump}
              running={running}
              onPress={() => {
                following.current = true;
                userDragging.current = false;
                touchActive.current = false;
                setShowJump(false);
                smoothScrollUntilRef.current = Date.now() + SMOOTH_SEND_SCROLL_LOCK_MS;
                runSmoothGlideToBottom();
              }}
            />
          </View>
        </View>

        <AnimatedBannerSlot visible={Boolean(state.voiceFeedback)} direction="bottom">
          {state.voiceFeedback ? (
            <VoiceFeedbackCard
              feedback={state.voiceFeedback}
              onDismiss={() => store.dismissVoiceFeedback()}
              compact
            />
          ) : null}
        </AnimatedBannerSlot>

        <AnimatedBannerSlot visible={Boolean(state.error)} direction="bottom">
          <View style={styles.errorCard}>
            <View style={styles.errorRow}>
              <View style={styles.errorGlyphWrap}>
                <Text style={styles.errorGlyph}>!</Text>
              </View>
              <Pressable
                disabled={!canExpandError}
                accessibilityRole={canExpandError ? 'button' : undefined}
                accessibilityLabel={
                  canExpandError ? (errorExpanded ? '收起错误详情' : '展开错误详情') : undefined
                }
                onPress={canExpandError ? () => setErrorExpanded((v) => !v) : undefined}
                style={styles.errorHeaderPress}
              >
                <Text style={styles.errorText} numberOfLines={errorExpanded ? undefined : 2}>
                  {errorExpanded ? '错误详情（点击收起）' : displayError}
                </Text>
                {canExpandError ? (
                  <Animated.View style={{ transform: [{ rotate: errorMotion.chevronRotate }] }}>
                    <BrandIcon name="back" size={13} color={palette.danger} />
                  </Animated.View>
                ) : null}
              </Pressable>
              {needsAuthRecovery ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重新登录"
                  onPress={() => void store.recoverLightAuth()}
                  style={({ pressed }) => [styles.errorAction, pressed && { opacity: 0.6 }]}
                >
                  <Text style={styles.errorActionText}>重新登录</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭错误提示"
                onPress={() => store.clearError()}
                hitSlop={8}
                style={({ pressed }) => [styles.errorClose, pressed && { opacity: 0.6 }]}
              >
                <Text style={styles.errorCloseText}>×</Text>
              </Pressable>
            </View>
            {canExpandError ? (
              <CollapsibleReveal motion={errorMotion} innerStyle={styles.errorDetailWrap}>
                <Text style={styles.errorDetailText} selectable>
                  {displayError}
                </Text>
              </CollapsibleReveal>
            ) : null}
          </View>
        </AnimatedBannerSlot>

        <ModelSheet />
        <TtsSetupModal visible={state.ttsSetupModalOpen} />
        <SessionMetricsModal
          visible={metricsModalOpen}
          onClose={() => setMetricsModalOpen(false)}
          metrics={sessionMetrics}
          sessionTitle={session.title}
          modelLabel={[shortModelName, effortName].filter(Boolean).join(' · ') || null}
        />
        <GeneratedFilesSheet
          visible={filesOpen}
          files={sheetFiles}
          workspaceRoot={workspaceRoot}
          fallback={sheetFallback}
          onClose={() => setFilesOpen(false)}
        />
        <PlanReviewSheet
          visible={
            activeWalkthrough !== null ||
            activeNativePlanApproval !== null ||
            activePlanReview !== null
          }
          variant={activeWalkthrough !== null ? 'walkthrough' : 'plan'}
          text={
            activeWalkthrough
              ? activeWalkthrough.text
              : activeNativePlanApproval
                ? (activeNativePlanApproval.detail ?? activeNativePlanApproval.summary ?? '')
                : (activePlanReview?.text ?? '')
          }
          streaming={
            activeWalkthrough || activeNativePlanApproval
              ? false
              : (activePlanReview?.streaming ?? false)
          }
          approved={
            activeWalkthrough
              ? true
              : activeNativePlanApproval
                ? isPlanReviewApprovalApproved(activeNativePlanApproval)
                : (activePlanReview?.approved ?? false)
          }
          superseded={
            activeWalkthrough
              ? false
              : activeNativePlanApproval
                ? Boolean(
                    activeNativePlanApproval.resolution &&
                      !isPlanReviewApprovalApproved(activeNativePlanApproval) &&
                      !isPlanReviewApprovalKept(activeNativePlanApproval),
                  )
                : (activePlanReview?.superseded ?? false)
          }
          status={
            activeWalkthrough
              ? 'approved'
              : activeNativePlanApproval
                ? activeNativePlanApproval.resolution
                  ? isPlanReviewApprovalApproved(activeNativePlanApproval)
                    ? 'approved'
                    : isPlanReviewApprovalKept(activeNativePlanApproval)
                      ? 'kept'
                      : 'superseded'
                  : 'pending'
                : activePlanReview?.status
          }
          fontScale={state.chatFontScale}
          onClose={() => {
            setActiveWalkthroughTurnId(null);
            setActiveNativePlanApproval(null);
            setActivePlanTurnId(null);
          }}
          onApprove={
            activeWalkthrough
              ? undefined
              : activeNativePlanApproval && !activeNativePlanApproval.resolution && !readOnly
                ? () => {
                    const target = activeNativePlanApproval;
                    setActiveNativePlanApproval(null);
                    void store.answerPlanReview(target.id, 'approve');
                  }
                : activePlanReview && activePlanReview.status === 'pending' && !composerRunning
                  ? () => {
                      const id = activePlanReview.turnId;
                      setActivePlanTurnId(null);
                      approvePlanTurn(id);
                    }
                  : undefined
          }
          onKeepOnly={
            activeWalkthrough
              ? undefined
              : activeNativePlanApproval && !activeNativePlanApproval.resolution && !readOnly
                ? () => {
                    const target = activeNativePlanApproval;
                    setActiveNativePlanApproval(null);
                    void store.dismissPlanReview(target.id, { exitPlanMode: true });
                  }
                : activePlanReview && activePlanReview.status === 'pending'
                  ? () => {
                      const id = activePlanReview.turnId;
                      setActivePlanTurnId(null);
                      keepPlanTurn(id);
                    }
                  : undefined
          }
          onExecuteKept={
            activeWalkthrough
              ? undefined
              : activeNativePlanApproval &&
                  isPlanReviewApprovalKept(activeNativePlanApproval) &&
                  !readOnly
                ? () => {
                    const target = activeNativePlanApproval;
                    setActiveNativePlanApproval(null);
                    handleExecuteKeptNativePlan(target);
                  }
                : activePlanReview && activePlanReview.status === 'kept' && !composerRunning
                  ? () => {
                      const id = activePlanReview.turnId;
                      setActivePlanTurnId(null);
                      executeKeptPlanTurn(id);
                    }
                  : undefined
          }
          onReviseWithText={
            activeWalkthrough
              ? undefined
              : activeNativePlanApproval && !activeNativePlanApproval.resolution && !readOnly
                ? (feedback) => {
                    const target = activeNativePlanApproval;
                    setActiveNativePlanApproval(null);
                    void store.answerPlanReview(target.id, 'revise', feedback);
                  }
                : undefined
          }
          onRevise={
            !activeWalkthrough &&
            !activeNativePlanApproval &&
            activePlanReview &&
            activePlanReview.status === 'pending' &&
            !composerRunning
              ? () => {
                  setActivePlanTurnId(null);
                  revisePlanTurn();
                }
              : undefined
          }
        />
        <ScreenshotPromptBanner />
        <ChatComposerArea
          ref={composerRef}
          onSendDraft={send}
          onStop={handleStopRun}
          running={composerRunning}
          canStop={state.caps?.actions.includes('stop') ?? false}
          canSteer={state.caps?.actions.includes('steer') ?? false}
          steerMode={state.engineKind === 'light' ? 'interrupt' : 'next-step'}
          onCommand={executeCommand}
          scope="chat"
          planModeActive={effectivePlanMode || Boolean(pendingNativePlanApproval)}
          petAvoidBottom={showJump ? 54 : 0}
          focusSignal={state.composerFocusNonce}
          voiceTriggerSignal={state.composerVoiceNonce}
          placeholder={
            pendingNativePlanApproval
              ? '方案待确认：直接输入可续改方案，或点卡片「仅保留 / 执行」…'
              : effectivePlanMode
                ? '计划模式：输入需求或修改意见，只更新方案不动手…'
                : composerRunning
                  ? state.caps?.actions.includes('steer')
                    ? '生成中 · 输入即可插话'
                    : '生成中 · 等这一轮跑完'
                  : '给 Crabstack 发消息…'
          }
          presets={state.caps?.presets ?? EMPTY_PRESETS}
          activePresetId={session.presetId}
          // 轻引擎隐藏冗余「预设 · 轻引擎」胶囊；完整/远程模式展示真实人设预设
          showPresets={shouldShowComposerPresets(state.engineKind, state.caps?.presets)}
          presetsInteractive={state.caps?.actions.includes('switch_preset') ?? false}
          onPickPreset={handlePickPreset}
          permissions={state.permissions}
          activePermission={session.permission ?? state.defaultPermission}
          onPickPermission={handlePickPermission}
          attachments={state.pendingAttachments}
          attaching={state.attaching}
          onRemoveAttachment={handleRemoveAttachment}
          onPickAttachment={handlePickAttachment}
          speechSupported={state.speechSupported}
          recordingVoice={state.recordingVoice}
          transcribingVoice={state.transcribingVoice}
          voicePartialText={state.voicePartialText}
          voiceResult={state.voiceResult}
          voiceHint={state.voiceHint}
        />
      </SmoothKeyboardAvoid>
    </View>
  );
}

/**
 * 引擎切换平滑横幅（对标 Antigravity / Codex 模式切换反馈）：
 * - 通过 AnimatedBannerSlot 滑展/收起，绝不硬推 FlatList；
 * - 进度条使用纯 GPU translateX 丝滑推进，无明确百分比时叠加横向柔和流光；
 * - 从 starting-proot 切换至 full 完成后，拉满 100% 并短暂停留 360ms 展示「已切换至完整模式 ✓」后优雅收起。
 */
const EngineSwitchBanner = React.memo(function EngineSwitchBanner({
  mode,
  progress,
  phaseText,
}: {
  mode: StoreAppState['engine']['mode'];
  progress: number;
  phaseText?: string;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [bannerState, setBannerState] = React.useState<'hidden' | 'starting' | 'done'>(
    mode === 'starting-proot' ? 'starting' : 'hidden',
  );
  const [trackWidth, setTrackWidth] = React.useState(0);
  const prevModeRef = React.useRef(mode);
  const ratioAnim = React.useRef(new Animated.Value(0.18)).current;
  const shimmerAnim = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = mode;

    if (mode === 'starting-proot') {
      setBannerState('starting');
      return;
    }
    if (prev === 'starting-proot' && mode === 'full') {
      setBannerState('done');
      const timer = setTimeout(() => {
        setBannerState('hidden');
      }, CHAT_MOTION_DURATION.engineDoneHold);
      return () => clearTimeout(timer);
    }
    setBannerState('hidden');
    return undefined;
  }, [mode]);

  const normalized = normalizeEngineProgress(bannerState === 'done' ? 100 : progress);

  React.useEffect(() => {
    if (bannerState === 'hidden') return;
    const anim = Animated.timing(ratioAnim, {
      toValue: normalized.ratio,
      duration: bannerState === 'done' ? 180 : 260,
      easing: CHAT_EASING.enter,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [bannerState, normalized.ratio, ratioAnim]);

  React.useEffect(() => {
    if (bannerState !== 'starting' || !normalized.indeterminate) {
      shimmerAnim.stopAnimation();
      shimmerAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(shimmerAnim, {
        toValue: 1,
        duration: 1350,
        easing: CHAT_EASING.pulse,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [bannerState, normalized.indeterminate, shimmerAnim]);

  const isDone = bannerState === 'done';
  const fillTranslateX =
    trackWidth > 0
      ? ratioAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-trackWidth, 0],
        })
      : 0;
  const shimmerTranslateX =
    trackWidth > 0
      ? shimmerAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-trackWidth * 0.45, trackWidth * 1.05],
        })
      : 0;

  return (
    <AnimatedBannerSlot visible={bannerState !== 'hidden'}>
      <View
        style={[
          styles.engineSwitchBanner,
          isDone && { backgroundColor: palette.okSoft },
        ]}
      >
        <View style={styles.engineSwitchRow}>
          <View style={styles.engineSwitchLeft}>
            {isDone ? (
              <BrandIcon name="check" size={13} color={palette.ok} strokeWidth={2.2} />
            ) : (
              <LivePulseDot size={5} color={palette.blue} />
            )}
            <ShimmerLabel
              active={!isDone}
              style={[styles.engineSwitchText, isDone && { color: palette.ok }]}
            >
              {isDone
                ? '已切换至完整模式'
                : phaseText && phaseText.includes('解压')
                  ? `${phaseText}…`
                  : '正在平滑切换至完整模式…'}
            </ShimmerLabel>
          </View>
          {!isDone && progress > 0 && progress < 100 ? (
            <Text style={styles.engineSwitchPct}>{Math.round(progress)}%</Text>
          ) : null}
        </View>
        <View
          style={styles.engineSwitchTrack}
          onLayout={(e) => {
            const w = e.nativeEvent.layout.width;
            if (w > 0 && Math.abs(w - trackWidth) > 1) setTrackWidth(w);
          }}
        >
          {trackWidth > 0 ? (
            <Animated.View
              style={[
                styles.engineSwitchFill,
                {
                  width: trackWidth,
                  backgroundColor: isDone ? palette.ok : palette.blue,
                  transform: [{ translateX: fillTranslateX }],
                },
              ]}
            />
          ) : null}
          {trackWidth > 0 && !isDone && normalized.indeterminate ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.engineSwitchShimmer,
                {
                  width: Math.max(48, Math.round(trackWidth * 0.34)),
                  transform: [{ translateX: shimmerTranslateX }],
                },
              ]}
            />
          ) : null}
        </View>
      </View>
    </AnimatedBannerSlot>
  );
});

const createStyles = ({ palette: c, resolved }: Theme) =>
  StyleSheet.create({
  root: { flex: 1, backgroundColor: resolved === 'seaside' ? 'transparent' : c.bg, paddingTop: topInset },
  bodyWrap: { flex: 1 },
  engineSwitchBanner: {
    marginHorizontal: space.lg,
    marginTop: 4,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: c.blueSoft,
    gap: 5,
  },
  engineSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  engineSwitchLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  engineSwitchText: { color: c.blue, fontSize: 12, fontWeight: '600' },
  engineSwitchPct: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
  engineSwitchTrack: {
    height: 3,
    borderRadius: 2,
    backgroundColor: c.glassStrong,
    overflow: 'hidden',
    position: 'relative',
  },
  engineSwitchFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: c.blue,
  },
  engineSwitchShimmer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },

  header: {
    position: 'absolute',
    // 从 y=0 起铺并在顶栏内补 topInset，避免状态栏与标题栏之间在动效背景下被切出明显色差断层
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingTop: topInset + space.sm,
    paddingBottom: space.sm,
    paddingHorizontal: space.lg,
    backgroundColor: resolved === 'seaside' ? 'transparent' : c.headerOverlay,
  },
  headerScrolled: {
    backgroundColor: resolved === 'seaside' ? 'rgba(235,247,254,0.88)' : c.headerSolid,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
    elevation: 3,
    shadowColor: c.shadow,
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  headerMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 1,
    minWidth: 0,
  },
  headerSubtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flexShrink: 1,
  },
  metricHeaderPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    flexShrink: 0,
  },
  metricHeaderPillText: {
    color: c.textDim,
    fontSize: 10,
    fontFamily: font.mono,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
  },
  titlePill: { flexShrink: 1, paddingVertical: 3 },
  titleText: { color: c.text, fontSize: 14.5, fontWeight: '600' },
  presetPill: { flexShrink: 1 },
  presetText: { color: c.textDim, fontSize: 11.5 },
  readOnlyWrap: {
    paddingHorizontal: space.lg,
    paddingBottom: 4,
    gap: 4,
  },
  readOnly: {
    color: c.warn,
    fontSize: 11.5,
    lineHeight: 17,
  },
  readOnlyAction: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: c.blueSoft,
  },
  readOnlyActionText: { color: c.blue, fontSize: 11.5, fontWeight: '600' },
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
  planBannerActions: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  planBannerBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: c.blue,
  },
  planBannerBtnText: { color: c.onAccent, fontSize: 11, fontWeight: '600' },
  planBannerBtnGhost: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
  },
  planBannerBtnGhostText: { color: c.textDim, fontSize: 11 },

  listWrap: { flex: 1 },
  skeletonOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: resolved === 'seaside' ? 'transparent' : c.bg,
    paddingTop: space.sm,
    zIndex: 2,
  },
  list: { flex: 1 },
  listContent: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.xxl + space.md,
  },
  listFooter: { height: 44 },
  loadOlderBtn: {
    alignSelf: 'center',
    marginBottom: 14,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  loadOlderText: { color: c.textDim, fontSize: 12, fontWeight: '500' },
  turnSeparator: { height: 14 },
  jumpWrap: { position: 'absolute', right: space.lg, bottom: space.lg },

  emptyChat: { paddingTop: 80, alignItems: 'center', gap: 6 },
  emptyChatTitle: { color: c.text, fontSize: 16, fontWeight: '600' },
  emptyChatText: { color: c.textFaint, fontSize: 12.5 },

  errorCard: {
    marginHorizontal: space.lg,
    marginBottom: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.dangerBorderSoft,
    backgroundColor: c.dangerSoft,
    gap: 6,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorHeaderPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorDetailWrap: {
    paddingLeft: 26,
    paddingTop: 2,
  },
  errorDetailText: {
    color: c.danger,
    fontSize: 12,
    lineHeight: 17,
  },
  errorGlyphWrap: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: c.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorGlyph: { color: c.onDanger, fontSize: 11, fontWeight: '700', lineHeight: 13 },
  errorText: { flex: 1, color: c.danger, fontSize: 12, lineHeight: 17 },
  errorAction: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: c.glass,
  },
  errorActionText: { color: c.danger, fontSize: 12, fontWeight: '600' },
  errorClose: { paddingHorizontal: 2, paddingVertical: 2 },
  errorCloseText: { color: c.danger, fontSize: 16, lineHeight: 18 },
});
