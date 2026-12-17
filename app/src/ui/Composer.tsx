import React from 'react';
import {
  Animated,
  AppState,
  Easing,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from 'react-native';

import type { AttachmentEngine, AttachmentKind } from '../lib/attachments/types';
import type { PermissionOption, Preset } from '../protocol';
import { commandQueryForDraft, firstExecutableCommand, matchCommands, type CommandDef } from '../lib/commands';
import { isVoiceCancelZone } from '../lib/voiceHold';
import { AttachmentChips } from './AttachmentChips';
import { CommandPalette } from './CommandPalette';
import { ComposerPlusPanel } from './ComposerPlusPanel';
import {
  resolveComposerFocusTransition,
  shouldExitVoiceModeForDraft,
} from './composerFocusLogic';
import { useKeyboardAvoid } from './SmoothKeyboardAvoid';
import {
  AnchoredPopover,
  BrandIcon,
  CompanionPet,
  VoiceHoldWaveform,
  type BrandIconName,
  type PopoverAnchorRect,
} from './components';
import { AnimatedModal } from './components/AnimatedModal';
import { FadeSlidePresence } from './components/MotionPrimitives';
import { hapticConfirm, hapticTap, hapticWarn } from '../lib/haptics';
import { showToast } from '../lib/uiDialog';
import { store, useStoreSelector } from './useStore';
import { radius, space, useTheme, useThemedStyles, type Theme } from './theme';

export interface ComposerAttachment {
  id: string;
  name: string;
  displayName?: string;
  kind: AttachmentKind;
  path?: string;
  relPath?: string;
  mime?: string;
  bytes?: number;
  engine?: AttachmentEngine;
  /** 只保存路径、不解析内容（PDF/旧 Office/音视频/未知格式） */
  saveOnly?: boolean;
  hint?: string;
  status?: 'ready' | 'reading';
}

const KIND_ICON: Record<AttachmentKind, BrandIconName> = {
  image: 'image',
  document: 'fileText',
  file: 'folder',
  video: 'video',
  audio: 'audio',
};

const ATTACH_TYPES: Array<{ kind: AttachmentKind; label: string }> = [
  { kind: 'image', label: '图片' },
  { kind: 'document', label: '文档' },
  { kind: 'file', label: '文件' },
  { kind: 'video', label: '视频' },
  { kind: 'audio', label: '音频' },
];

const PERMISSION_META: Record<string, { label: string; icon: BrandIconName; desc: string }> = {
  'read-only': { label: '仅可查看', icon: 'eye', desc: '只能看，不能改' },
  'workspace-write': { label: '工作区内修改', icon: 'pen', desc: '只改当前工作区' },
  'danger-full-access': { label: '完全权限', icon: 'alert', desc: '任意读写，不再弹审批' },
  auto: { label: '自动', icon: 'refresh', desc: '由宿主决定' },
  custom: { label: '自定义', icon: 'sliders', desc: '自定义策略' },
};

function permissionMeta(option?: PermissionOption): { label: string; icon: BrandIconName; desc: string } {
  if (!option) return { label: '权限', icon: 'eye', desc: '' };
  return PERMISSION_META[option.value] ?? { label: option.name, icon: 'eye', desc: '' };
}

function presetIcon(presetId?: string): BrandIconName {
  if (!presetId) return 'sparkles';
  if (presetId === 'reader') return 'eye';
  if (presetId === 'light') return 'sparkles';
  if (presetId === 'standard') return 'layers';
  if (presetId === 'minimal') return 'zap';
  if (presetId === 'ptc') return 'cpu';
  if (presetId === 'cordis') return 'puzzle';
  return 'sparkles';
}

const SpinningLoader = React.memo(function SpinningLoader({
  size = 15,
  color,
  strokeWidth = 2,
}: {
  size?: number;
  color: string;
  strokeWidth?: number;
}): React.ReactElement {
  const spinAnim = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    spinAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 850,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [spinAnim]);

  const rotate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        transform: [{ rotate }],
      }}
    >
      <BrandIcon name="loader" size={size} color={color} strokeWidth={strokeWidth} />
    </Animated.View>
  );
});

/**
 * 输入区按 dsh-go 的几何：单行 56 高、28 圆角，左右各一颗 40 圆键（+ / 发送），
 * 1–6 行自增高。权限和锦囊在 Composer 上方一条，模型在顶栏，不再塞进输入框。
 */
export function Composer({
  draft,
  onChangeDraft,
  onSend,
  onStop,
  running = false,
  placeholder,
  presets,
  activePresetId,
  onPickPreset,
  showPresets = true,
  presetsInteractive = true,
  permissions = [],
  activePermission,
  onPickPermission,
  canStop = true,
  canSteer = true,
  steerMode = 'interrupt',
  attachments = [],
  attaching = false,
  onAttach,
  onPickAttachment,
  onRemoveAttachment,
  onCommand,
  scope = 'chat',
  planModeActive = false,
  onExitPlanMode,
  localRuntimeActive = false,
  onExitLocalRuntime,
  petMode,
  petAvoidBottom = 0,
  focusSignal,
  focusActive = true,
  voiceTriggerSignal,
  speechSupported = false,
  recordingVoice = false,
  transcribingVoice = false,
  voicePartialText = '',
  voiceHint = null,
  onToggleVoice,
  onHoldVoiceStart,
  onHoldVoiceFinish,
  onHoldVoiceCancel,
  onDismissVoiceHint,
  onOpenVoiceSettings,
  activeCapability,
  onClearCapability,
}: {
  draft: string;
  onChangeDraft: (t: string) => void;
  onSend: (delivery?: 'steer' | 'queue') => void;
  onStop?: () => void;
  running?: boolean;
  placeholder: string;
  presets: Preset[];
  activePresetId: string | null;
  onPickPreset: (id: string) => void;
  showPresets?: boolean;
  /** 宿主不支持会话内换锦囊时，只显示当前锦囊，不给点 */
  presetsInteractive?: boolean;
  permissions?: PermissionOption[];
  activePermission?: string | null;
  onPickPermission?: (value: string) => void;
  canStop?: boolean;
  canSteer?: boolean;
  /** 插话语义：轻引擎会中断当前 step；完整引擎是 next-step（DSH 语义） */
  steerMode?: 'interrupt' | 'next-step';
  attachments?: ComposerAttachment[];
  /** 原生收件进行中（大文件复制时禁用发送） */
  attaching?: boolean;
  onAttach?: () => void;
  onPickAttachment?: (kind: AttachmentKind) => void;
  onRemoveAttachment?: (id: string) => void;
  /** `/` 命令面板选中后回调；不传则不启用面板 */
  onCommand?: (command: CommandDef) => void;
  scope?: 'home' | 'chat';
  planModeActive?: boolean;
  onExitPlanMode?: () => void;
  localRuntimeActive?: boolean;
  onExitLocalRuntime?: () => void;
  petMode?: 'home' | 'chat';
  petAvoidBottom?: number;
  focusSignal?: number;
  /** 仅当前宿主页面处于激活态时才允许响应 focusSignal 自动聚焦，默认 true */
  focusActive?: boolean;
  voiceTriggerSignal?: number;
  speechSupported?: boolean;
  recordingVoice?: boolean;
  transcribingVoice?: boolean;
  voicePartialText?: string;
  voiceHint?: string | null;
  onToggleVoice?: () => void;
  onHoldVoiceStart?: () => Promise<boolean> | boolean | void;
  onHoldVoiceFinish?: () => Promise<void> | void;
  onHoldVoiceCancel?: () => Promise<void> | void;
  onDismissVoiceHint?: () => void;
  onOpenVoiceSettings?: () => void;
  activeCapability?: { id: string; label: string; icon: BrandIconName } | null;
  onClearCapability?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const skills = useStoreSelector((s) => s.skills);
  const activeSkill = useStoreSelector((s) => s.activeSkill);
  const mcpServers = useStoreSelector((s) => s.mcpServers);
  const enabledMcpCount = React.useMemo(
    () => mcpServers.filter((m) => m.enabled).length,
    [mcpServers],
  );
  const storeView = useStoreSelector((s) => s.view);
  const storeCurrentId = useStoreSelector((s) => s.currentId);
  const { keyboardVisible, availableHeight } = useKeyboardAvoid();
  const inputRef = React.useRef<React.ElementRef<typeof TextInput>>(null);
  const permissionBtnRef = React.useRef<React.ElementRef<typeof View>>(null);
  const presetBtnRef = React.useRef<React.ElementRef<typeof View>>(null);
  const mcpBtnRef = React.useRef<React.ElementRef<typeof View>>(null);
  const [permissionAnchor, setPermissionAnchor] = React.useState<PopoverAnchorRect | null>(null);
  const [presetAnchor, setPresetAnchor] = React.useState<PopoverAnchorRect | null>(null);
  const [mcpAnchor, setMcpAnchor] = React.useState<PopoverAnchorRect | null>(null);
  const lastFocusSignalRef = React.useRef(focusSignal ?? 0);
  React.useEffect(() => {
    const transition = resolveComposerFocusTransition(
      lastFocusSignalRef.current,
      focusSignal,
      focusActive,
    );
    lastFocusSignalRef.current = transition.nextLastSignal;
    if (!transition.shouldFocus) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 150);
    return () => clearTimeout(timer);
  }, [focusSignal, focusActive]);
  const lastVoiceTriggerRef = React.useRef(voiceTriggerSignal ?? 0);
  React.useEffect(() => {
    if (!voiceTriggerSignal || voiceTriggerSignal === lastVoiceTriggerRef.current) return;
    lastVoiceTriggerRef.current = voiceTriggerSignal;
    if (!speechSupported) return;
    if (onHoldVoiceStart && onHoldVoiceFinish && onHoldVoiceCancel) {
      Keyboard.dismiss();
      setPlusOpen(false);
      setVoiceInputMode(true);
    } else {
      onToggleVoice?.();
    }
  }, [
    voiceTriggerSignal,
    speechSupported,
    onHoldVoiceStart,
    onHoldVoiceFinish,
    onHoldVoiceCancel,
    onToggleVoice,
  ]);
  const [runningDelivery, setRunningDelivery] = React.useState<'steer' | 'queue'>(
    canSteer ? 'steer' : 'queue',
  );
  React.useEffect(() => {
    if (!canSteer) setRunningDelivery('queue');
    else if (!running) setRunningDelivery('steer');
  }, [canSteer, running]);
  const delivery: 'steer' | 'queue' = canSteer ? runningDelivery : 'queue';

  const hasText = draft.trim().length > 0;
  const hasAttachments = attachments.length > 0;
  const reading = attaching || attachments.some((a) => a.status === 'reading');
  const showStop = running && !hasText && !hasAttachments && canStop;
  const canSend =
    (hasText || hasAttachments || Boolean(activeSkill)) &&
    !reading &&
    (!running || canSteer || delivery === 'queue');
  const [plusOpen, setPlusOpen] = React.useState(false);
  const pendingSettingsPageRef = React.useRef<'skills' | 'mcp' | null>(null);
  const pendingSettingsTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushPendingSettingsPage = React.useCallback(() => {
    if (pendingSettingsTimerRef.current) {
      clearTimeout(pendingSettingsTimerRef.current);
      pendingSettingsTimerRef.current = null;
    }
    const target = pendingSettingsPageRef.current;
    if (!target) return;
    pendingSettingsPageRef.current = null;
    store.openSettingsPage(target);
  }, []);
  const navigateAfterPlusDismiss = React.useCallback(
    (target: 'skills' | 'mcp') => {
      pendingSettingsPageRef.current = target;
      setPlusOpen(false);
      Keyboard.dismiss();
      if (pendingSettingsTimerRef.current) clearTimeout(pendingSettingsTimerRef.current);
      // 兜底保护：若退场动画被意外中断，260ms 后仍保证完成跳页
      pendingSettingsTimerRef.current = setTimeout(() => {
        flushPendingSettingsPage();
      }, 260);
    },
    [flushPendingSettingsPage],
  );
  React.useEffect(() => {
    return () => {
      if (pendingSettingsTimerRef.current) {
        clearTimeout(pendingSettingsTimerRef.current);
        pendingSettingsTimerRef.current = null;
      }
    };
  }, []);
  const [presetMenuOpen, setPresetMenuOpen] = React.useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = React.useState(false);
  const [mcpMenuOpen, setMcpMenuOpen] = React.useState(false);
  const [pendingPermission, setPendingPermission] = React.useState<string | null>(null);
  const [voiceInputMode, setVoiceInputMode] = React.useState(false);
  const [voiceHolding, setVoiceHolding] = React.useState(false);
  const [voiceCancelZone, setVoiceCancelZone] = React.useState(false);
  const prevDraftRef = React.useRef(draft);
  const prevActiveSkillSlugRef = React.useRef<string | null>(activeSkill?.slug ?? null);

  // 切页、打开抽屉、切换会话时自动关闭 + 面板，杜绝回到首页仍残留弹窗
  React.useEffect(() => {
    if (!focusActive) {
      setPlusOpen(false);
    }
  }, [focusActive]);

  React.useEffect(() => {
    setPlusOpen(false);
  }, [storeView, storeCurrentId, scope]);

  // 语音输入态下：外部填入草稿（首页预设示例/分享文本/引用追问）或选中技能时，
  // 自动退出语音态切回键盘发送模式，用户无需手动切回即可直接修改/发送。
  React.useEffect(() => {
    const exitedForDraft = shouldExitVoiceModeForDraft(voiceInputMode, prevDraftRef.current, draft);
    prevDraftRef.current = draft;
    if (exitedForDraft) {
      setVoiceInputMode(false);
      setPlusOpen(false);
    }
  }, [draft, voiceInputMode]);

  React.useEffect(() => {
    const nextSlug = activeSkill?.slug ?? null;
    const changed = nextSlug !== null && nextSlug !== prevActiveSkillSlugRef.current;
    prevActiveSkillSlugRef.current = nextSlug;
    if (changed && voiceInputMode) {
      setVoiceInputMode(false);
    }
  }, [activeSkill?.slug, voiceInputMode]);

  const holdSupport = Boolean(onHoldVoiceStart && onHoldVoiceFinish && onHoldVoiceCancel);
  const voiceHoldCallbacksRef = React.useRef({
    onHoldVoiceStart,
    onHoldVoiceFinish,
    onHoldVoiceCancel,
    transcribingVoice,
  });
  voiceHoldCallbacksRef.current = {
    onHoldVoiceStart,
    onHoldVoiceFinish,
    onHoldVoiceCancel,
    transcribingVoice,
  };
  const holdSessionIdRef = React.useRef(0);
  const holdActiveRef = React.useRef(false);
  const holdStartedRef = React.useRef(false);
  const holdCancelRef = React.useRef(false);
  const sawRecordingPropRef = React.useRef(false);
  const endFallbackTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearEndFallbackTimer = React.useCallback((): void => {
    if (endFallbackTimerRef.current !== null) {
      clearTimeout(endFallbackTimerRef.current);
      endFallbackTimerRef.current = null;
    }
  }, []);

  const concludeHold = React.useCallback(
    (reason: 'release' | 'cancel' | 'external'): void => {
      clearEndFallbackTimer();
      if (!holdActiveRef.current) return;
      holdSessionIdRef.current += 1;
      const wasStarted = holdStartedRef.current;
      const shouldCancel = holdCancelRef.current;
      holdActiveRef.current = false;
      holdStartedRef.current = false;
      holdCancelRef.current = false;
      sawRecordingPropRef.current = false;
      setVoiceHolding(false);
      setVoiceCancelZone(false);
      if (reason === 'external') return;
      if (reason === 'cancel' || !wasStarted || shouldCancel) {
        void voiceHoldCallbacksRef.current.onHoldVoiceCancel?.();
      } else {
        void voiceHoldCallbacksRef.current.onHoldVoiceFinish?.();
      }
    },
    [clearEndFallbackTimer],
  );

  const voiceHoldPanResponder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !voiceHoldCallbacksRef.current.transcribingVoice,
        onStartShouldSetPanResponderCapture: () => !voiceHoldCallbacksRef.current.transcribingVoice,
        onMoveShouldSetPanResponder: () => holdActiveRef.current,
        onMoveShouldSetPanResponderCapture: () => holdActiveRef.current,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          if (voiceHoldCallbacksRef.current.transcribingVoice) return;
          clearEndFallbackTimer();
          if (holdActiveRef.current) {
            // 若极端情况下上次按住未正常收口，先干净取消旧会话再开启新会话
            concludeHold('cancel');
          }
          const sessionId = holdSessionIdRef.current + 1;
          holdSessionIdRef.current = sessionId;
          holdActiveRef.current = true;
          holdStartedRef.current = false;
          holdCancelRef.current = false;
          sawRecordingPropRef.current = false;
          setVoiceHolding(true);
          setVoiceCancelZone(false);
          try {
            Vibration.vibrate(14);
          } catch {
            /* ignore */
          }
          void Promise.resolve(voiceHoldCallbacksRef.current.onHoldVoiceStart?.()).then((ok) => {
            if (holdSessionIdRef.current !== sessionId) {
              // 手指在录音真正就绪前就已经松开，立刻清理避免遗留后台录音
              if (ok !== false) {
                void voiceHoldCallbacksRef.current.onHoldVoiceCancel?.();
              }
              return;
            }
            if (ok === false) {
              holdActiveRef.current = false;
              holdStartedRef.current = false;
              sawRecordingPropRef.current = false;
              setVoiceHolding(false);
              setVoiceCancelZone(false);
              return;
            }
            holdStartedRef.current = true;
          });
        },
        onPanResponderMove: (_evt, gesture) => {
          if (!holdActiveRef.current) return;
          const inCancel = isVoiceCancelZone(gesture.dy);
          if (inCancel !== holdCancelRef.current) {
            holdCancelRef.current = inCancel;
            setVoiceCancelZone(inCancel);
            try {
              Vibration.vibrate(10);
            } catch {
              /* ignore */
            }
          }
        },
        onPanResponderEnd: (evt) => {
          if (!holdActiveRef.current) return;
          const remaining = evt.nativeEvent.touches?.length ?? 0;
          if (remaining === 0 && endFallbackTimerRef.current === null) {
            // 正常情况下同批次会紧接着触发 Release/Terminate 并清掉此定时；
            // 若极端多指或 Fabric 边界下遗漏了 Release，下一 tick 自动兜底收口避免卡死。
            endFallbackTimerRef.current = setTimeout(() => {
              endFallbackTimerRef.current = null;
              concludeHold('release');
            }, 0);
          }
        },
        onPanResponderRelease: () => {
          if (holdCancelRef.current) hapticWarn();
          else hapticConfirm();
          concludeHold('release');
        },
        onPanResponderTerminate: () => {
          hapticWarn();
          concludeHold('cancel');
        },
      }),
    [clearEndFallbackTimer, concludeHold],
  );

  // 如果切出语音模式时仍在录音，自动取消清理
  React.useEffect(() => {
    if (!voiceInputMode && holdActiveRef.current) {
      concludeHold('cancel');
    }
  }, [voiceInputMode, concludeHold]);

  // App 切后台 / 来电 / 权限弹窗打断触摸时，立刻取消按住态，避免回来卡在音波浮层
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' && holdActiveRef.current) {
        concludeHold('cancel');
      }
    });
    return () => {
      sub.remove();
      clearEndFallbackTimer();
      if (holdActiveRef.current) {
        concludeHold('cancel');
      }
    };
  }, [clearEndFallbackTimer, concludeHold]);

  // 若录音已被外部/原生侧意外结束（如达到 120s 上限或语音引擎报错），同步收起按住态
  React.useEffect(() => {
    if (!holdActiveRef.current) return;
    if (recordingVoice) {
      sawRecordingPropRef.current = true;
    } else if (sawRecordingPropRef.current) {
      concludeHold('external');
    }
  }, [recordingVoice, concludeHold]);
  const commandQuery = commandQueryForDraft(draft);
  const commandOpen = Boolean(onCommand) && commandQuery !== null;
  const commandMatches = React.useMemo(
    () => matchCommands(commandQuery ?? ''),
    [commandQuery],
  );
  const enabledSkills = React.useMemo(
    () => skills.filter((s) => s.enabled !== false),
    [skills],
  );
  const skillMatches = React.useMemo(() => {
    if (commandQuery === null) return [];
    const q = commandQuery.trim().toLowerCase();
    if (!q) return enabledSkills.slice(0, 8);
    return enabledSkills
      .filter((s) =>
        `${s.slug} ${s.title} ${s.description} ${(s.keywords ?? []).join(' ')}`
          .toLowerCase()
          .includes(q),
      )
      .slice(0, 8);
  }, [commandQuery, enabledSkills]);
  const mentionMatch = React.useMemo(
    () => (commandOpen ? null : /(?:^|\s)@([^\s@]{0,24})$/.exec(draft)),
    [commandOpen, draft],
  );
  const mentionOpen = Boolean(mentionMatch) && mcpServers.length > 0;
  const mentionServers = React.useMemo(() => {
    if (!mentionMatch) return [];
    const q = (mentionMatch[1] ?? '').trim().toLowerCase();
    if (!q) return mcpServers.slice(0, 8);
    return mcpServers
      .filter((s) => `${s.name} ${s.url}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [mentionMatch, mcpServers]);
  const paletteOpen = commandOpen || mentionOpen;
  // 呼出 / 命令或 @ 提及面板时自动收起 + 附件面板，避免双面板叠加把输入框顶出可视区
  React.useEffect(() => {
    if (paletteOpen && plusOpen) setPlusOpen(false);
  }, [paletteOpen, plusOpen]);

  const maxPanelHeight =
    keyboardVisible && availableHeight > 0
      ? Math.max(108, availableHeight - 124)
      : undefined;

  const openAnchoredMenu = (
    ref: React.RefObject<React.ElementRef<typeof View> | null>,
    setAnchor: React.Dispatch<React.SetStateAction<PopoverAnchorRect | null>>,
    setOpen: React.Dispatch<React.SetStateAction<boolean>>,
  ): void => {
    const node = ref.current as
      | (React.ElementRef<typeof View> & {
          measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
        })
      | null;
    if (node?.measureInWindow) {
      node.measureInWindow((x, y, width, height) => {
        if (Number.isFinite(x) && Number.isFinite(y) && height > 0) {
          setAnchor({ x, y, width, height });
        } else {
          setAnchor(null);
        }
        setOpen(true);
      });
    } else {
      setAnchor(null);
      setOpen(true);
    }
  };

  const activePreset = presets.find((p) => p.id === activePresetId) ?? presets[0];
  const activePermissionOption =
    permissions.find((p) => p.value === activePermission) ?? permissions[0];

  const showBar =
    planModeActive ||
    localRuntimeActive ||
    mcpServers.length > 0 ||
    (permissions.length > 0 && Boolean(onPickPermission)) ||
    (showPresets && presets.length > 0);

  // chip 下面那行：只保存/不解析、超大文件、读取中，各说一句
  const hints = React.useMemo(() => {
    const out: string[] = [];
    for (const item of attachments) {
      if (item.hint && !out.includes(item.hint)) out.push(item.hint);
    }
    if (reading) out.push('正在读取附件…');
    return out;
  }, [attachments, reading]);

  const handlePlus = () => {
    if (onPickAttachment) {
      setPlusOpen((v) => {
        const next = !v;
        if (next) Keyboard.dismiss();
        return next;
      });
    } else if (onAttach) {
      onAttach();
    }
  };

  const handleCommand = (command: CommandDef): void => {
    if (command.disabled) return;
    onChangeDraft('');
    onCommand?.(command);
  };

  /** 面板打开时回车执行第一个可执行项；禁用项（/skill）不执行 */
  const handleSubmitCommand = (): void => {
    if (!commandOpen) return;
    const first = firstExecutableCommand(commandMatches);
    if (first) handleCommand(first);
  };

  const choosePermission = (value: string): void => {
    setPermissionMenuOpen(false);
    if (value === 'danger-full-access' && activePermission !== value) {
      setPendingPermission(value);
      return;
    }
    onPickPermission?.(value);
  };

  return (
    <View
      style={[
        styles.wrap,
        keyboardVisible && availableHeight > 0 ? { maxHeight: availableHeight } : undefined,
      ]}
    >
      <View style={styles.petAnchor} pointerEvents="box-none">
        <CompanionPet mode={petMode ?? scope} avoidBottom={petAvoidBottom} />
      </View>

      {attachments.length > 0 || hints.length > 0 ? (
        <View style={styles.tray}>
          {attachments.length > 0 ? (
            <AttachmentChips
              items={attachments.map((a) => ({
                id: a.id,
                name: a.name,
                ...(a.displayName ? { displayName: a.displayName } : {}),
                kind: a.kind,
                ...(a.path ? { path: a.path } : {}),
                ...(a.relPath ? { relPath: a.relPath } : {}),
                ...(a.mime ? { mime: a.mime } : {}),
                ...(typeof a.bytes === 'number' ? { bytes: a.bytes } : {}),
                ...(a.engine ? { engine: a.engine } : {}),
                ...(a.hint ? { hint: a.hint } : {}),
              }))}
              {...(onRemoveAttachment ? { onRemove: onRemoveAttachment } : {})}
            />
          ) : null}
          {hints.length > 0 ? (
            <Text style={styles.attachHint} numberOfLines={3}>
              {hints.join('；')}
            </Text>
          ) : null}
        </View>
      ) : null}

      {onPickAttachment ? (
        <ComposerPlusPanel
          visible={plusOpen}
          attaching={attaching}
          scope={scope}
          planModeActive={planModeActive}
          localRuntimeActive={localRuntimeActive}
          canExecuteCommands={Boolean(onCommand)}
          skills={enabledSkills}
          activeSkillSlug={activeSkill?.slug ?? null}
          enabledMcpCount={enabledMcpCount}
          onPickAttachment={(kind) => {
            setPlusOpen(false);
            onPickAttachment(kind);
          }}
          onSelectSkill={(skill) => {
            setPlusOpen(false);
            setVoiceInputMode(false);
            store.setActiveSkill(skill);
            setTimeout(() => inputRef.current?.focus(), 120);
          }}
          onManageSkills={() => navigateAfterPlusDismiss('skills')}
          onOpenConnectors={() => navigateAfterPlusDismiss('mcp')}
          onClose={() => setPlusOpen(false)}
          onDismissed={flushPendingSettingsPage}
          dismissDurationMs={pendingSettingsPageRef.current ? 150 : 240}
          onSelectCommand={(command) => {
            setPlusOpen(false);
            if (command.id === 'permission' && scope === 'home' && permissions.length > 0 && onPickPermission) {
              openAnchoredMenu(permissionBtnRef, setPermissionAnchor, setPermissionMenuOpen);
              return;
            }
            handleCommand(command);
          }}
        />
      ) : null}

      {showBar ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.bar}
          keyboardShouldPersistTaps="handled"
        >
          {planModeActive ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="退出计划模式"
              onPress={onExitPlanMode}
              disabled={!onExitPlanMode}
              style={({ pressed }) => [
                styles.barPill,
                styles.barPillPlan,
                pressed && onExitPlanMode && { opacity: 0.7 },
              ]}
            >
              <BrandIcon name="layers" size={13} color={palette.blue} />
              <Text style={styles.barPillPlanText}>计划模式</Text>
              {onExitPlanMode ? <BrandIcon name="close" size={11} color={palette.blue} /> : null}
            </Pressable>
          ) : null}

          {localRuntimeActive ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="切回常规对话"
              onPress={onExitLocalRuntime}
              disabled={!onExitLocalRuntime}
              style={({ pressed }) => [
                styles.barPill,
                styles.barPillPlan,
                pressed && onExitLocalRuntime && { opacity: 0.7 },
              ]}
            >
              <BrandIcon name="box" size={13} color={palette.blue} />
              <Text style={styles.barPillPlanText}>本地环境</Text>
              {onExitLocalRuntime ? <BrandIcon name="close" size={11} color={palette.blue} /> : null}
            </Pressable>
          ) : null}

          {mcpServers.length > 0 ? (
            <View ref={mcpBtnRef} collapsable={false}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`外部 MCP 连接器：已启用 ${enabledMcpCount} 个`}
                onPress={() => openAnchoredMenu(mcpBtnRef, setMcpAnchor, setMcpMenuOpen)}
                style={({ pressed }) => [
                  styles.barPill,
                  enabledMcpCount > 0 && styles.barPillPlan,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <BrandIcon
                  name="layers"
                  size={13}
                  color={enabledMcpCount > 0 ? palette.blue : palette.textDim}
                />
                <Text
                  style={[
                    styles.barPillText,
                    enabledMcpCount > 0 && styles.barPillPlanText,
                  ]}
                >
                  {enabledMcpCount > 0 ? `MCP · ${enabledMcpCount}` : 'MCP'}
                </Text>
                <BrandIcon
                  name="chevronDown"
                  size={11}
                  color={enabledMcpCount > 0 ? palette.blue : palette.textFaint}
                />
              </Pressable>
            </View>
          ) : null}

          {permissions.length > 0 && onPickPermission ? (
            <View ref={permissionBtnRef} collapsable={false}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`工作权限：${activePermissionOption?.name ?? '默认'}`}
                onPress={() =>
                  openAnchoredMenu(permissionBtnRef, setPermissionAnchor, setPermissionMenuOpen)
                }
                style={({ pressed }) => [styles.barPill, pressed && { opacity: 0.7 }]}
              >
                <BrandIcon
                  name={permissionMeta(activePermissionOption).icon}
                  size={13}
                  color={palette.textDim}
                />
                <Text style={styles.barPillText}>{permissionMeta(activePermissionOption).label}</Text>
                <BrandIcon name="chevronDown" size={11} color={palette.textFaint} />
              </Pressable>
            </View>
          ) : null}

          {showPresets && presets.length > 0 ? (
            presetsInteractive ? (
              <View ref={presetBtnRef} collapsable={false}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`当前预设：${activePreset?.name ?? '标准'}`}
                  onPress={() => openAnchoredMenu(presetBtnRef, setPresetAnchor, setPresetMenuOpen)}
                  style={({ pressed }) => [styles.barPill, pressed && { opacity: 0.7 }]}
                >
                  <BrandIcon name={presetIcon(activePreset?.id)} size={13} color={palette.textDim} />
                  <Text style={styles.barPillText} numberOfLines={1}>
                    {`预设 · ${activePreset?.name ?? '标准'}`}
                  </Text>
                  <BrandIcon name="chevronDown" size={11} color={palette.textFaint} />
                </Pressable>
              </View>
            ) : (
              <View
                accessibilityLabel={`当前预设：${activePreset?.name ?? '标准'}（会话内固定）`}
                style={[styles.barPill, styles.barPillStatic]}
              >
                <BrandIcon name={presetIcon(activePreset?.id)} size={13} color={palette.textFaint} />
                <Text style={[styles.barPillText, styles.barPillTextStatic]} numberOfLines={1}>
                  {`预设 · ${activePreset?.name ?? '标准'}`}
                </Text>
              </View>
            )
          ) : null}
        </ScrollView>
      ) : null}

      <View style={styles.inputAreaWrapper}>
        <CommandPalette
          visible={paletteOpen}
          mode={mentionOpen ? 'mention' : 'command'}
          commands={commandMatches}
          skills={skillMatches}
          mentionServers={mentionServers}
          scope={scope}
          activeIds={{ plan: planModeActive, local: localRuntimeActive }}
          maxListHeight={maxPanelHeight ? Math.max(96, maxPanelHeight - 36) : undefined}
          onSelect={(command) => {
            if (command.id === 'permission' && scope === 'home' && permissions.length > 0 && onPickPermission) {
              onChangeDraft('');
              openAnchoredMenu(permissionBtnRef, setPermissionAnchor, setPermissionMenuOpen);
              return;
            }
            handleCommand(command);
          }}
          onSelectSkill={(skill) => {
            hapticTap();
            onChangeDraft('');
            setVoiceInputMode(false);
            store.setActiveSkill(skill);
            setTimeout(() => inputRef.current?.focus(), 60);
          }}
          onSelectMentionServer={(srv) => {
            hapticTap();
            if (!srv.enabled) {
              void store.toggleMcpServer(srv.id, true);
              showToast(`已为你启用连接器「${srv.name}」`, { tone: 'success' });
            }
            const replaced = draft.replace(/(^|\s)@[^\s@]{0,24}$/, `$1@${srv.name} `);
            onChangeDraft(replaced);
            setTimeout(() => inputRef.current?.focus(), 40);
          }}
          onClose={() => {
            if (commandOpen) onChangeDraft('');
            else if (mentionMatch) onChangeDraft(draft.replace(/(^|\s)@[^\s@]{0,24}$/, '$1'));
          }}
        />

        <FadeSlidePresence visible={voiceHolding} direction="up" distance={8}>
          <VoiceHoldWaveform
            active={voiceHolding}
            cancelZone={voiceCancelZone}
            partialText={voicePartialText}
          />
        </FadeSlidePresence>
        <FadeSlidePresence visible={!voiceHolding && recordingVoice} direction="up" distance={6}>
          <View style={styles.voiceLivePill}>
            <View style={styles.voiceLiveDot} />
            <Text numberOfLines={2} style={styles.voiceLiveText}>
              {voicePartialText.trim()
                ? `正在识别：${voicePartialText.trim()}`
                : '正在聆听…说完停顿或点右侧停止'}
            </Text>
          </View>
        </FadeSlidePresence>
        {!voiceHolding && !recordingVoice && voiceHint ? (
          <View style={styles.voiceHintBanner}>
            <BrandIcon name="mic" size={13} color={palette.blue} />
            <Text numberOfLines={2} style={styles.voiceHintText}>
              {voiceHint}
            </Text>
            {onOpenVoiceSettings ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="填写自用语音 API Key"
                onPress={onOpenVoiceSettings}
                style={({ pressed }) => [styles.voiceHintAction, pressed && { opacity: 0.72 }]}
              >
                <Text style={styles.voiceHintActionText}>填 Key</Text>
              </Pressable>
            ) : null}
            {onDismissVoiceHint ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭提示"
                hitSlop={6}
                onPress={onDismissVoiceHint}
                style={({ pressed }) => [styles.voiceHintClose, pressed && { opacity: 0.7 }]}
              >
                <BrandIcon name="close" size={11} color={palette.textFaint} />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {running ? (
          <View style={styles.runningModeBar}>
            <View style={styles.deliveryToggle}>
              {canSteer ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="插话发送模式"
                  accessibilityState={{ selected: delivery === 'steer' }}
                  onPress={() => setRunningDelivery('steer')}
                  style={[styles.deliveryPill, delivery === 'steer' && styles.deliveryPillSteer]}
                >
                  <Text style={[styles.deliveryPillText, delivery === 'steer' && styles.deliveryPillTextSteer]}>
                    插话
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="排队发送模式"
                accessibilityState={{ selected: delivery === 'queue' }}
                onPress={() => setRunningDelivery('queue')}
                style={[styles.deliveryPill, delivery === 'queue' && styles.deliveryPillQueue]}
              >
                <Text style={[styles.deliveryPillText, delivery === 'queue' && styles.deliveryPillTextQueue]}>
                  排队
                </Text>
              </Pressable>
            </View>
            <Text style={styles.steerHintInline} numberOfLines={1}>
              {delivery === 'queue'
                ? '本轮结束后自动开始这条消息'
                : steerMode === 'next-step'
                  ? '当前步骤结束后带着你的话继续'
                  : '中断当前步骤带着你的话继续'}
            </Text>
          </View>
        ) : null}

        <View
          style={[
            styles.box,
            voiceHolding && (voiceCancelZone ? styles.boxVoiceCancel : styles.boxVoiceActive),
          ]}
        >
          {activeCapability || activeSkill ? (
            <View
              style={[styles.capabilityRow, voiceHolding && styles.voiceHiddenBtn]}
              pointerEvents={voiceHolding ? 'none' : 'auto'}
            >
              {activeCapability ? (
                <View style={styles.capabilityChip}>
                  <BrandIcon name={activeCapability.icon} size={14} color={palette.text} strokeWidth={1.9} />
                  <Text style={styles.capabilityText}>{activeCapability.label}</Text>
                  {onClearCapability ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`清除能力 ${activeCapability.label}`}
                      hitSlop={6}
                      onPress={onClearCapability}
                      style={({ pressed }) => [styles.capabilityClose, pressed && { opacity: 0.65 }]}
                    >
                      <BrandIcon name="close" size={11} color={palette.bg} strokeWidth={2.5} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {activeSkill ? (
                <View style={styles.capabilityChip}>
                  <BrandIcon name="sparkles" size={14} color={palette.text} strokeWidth={1.9} />
                  <Text style={styles.capabilityText} numberOfLines={1}>
                    {activeSkill.title}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`取消技能 ${activeSkill.title}`}
                    hitSlop={6}
                    onPress={() => {
                      hapticTap();
                      store.setActiveSkill(null);
                    }}
                    style={({ pressed }) => [styles.capabilityClose, pressed && { opacity: 0.65 }]}
                  >
                    <BrandIcon name="close" size={11} color={palette.bg} strokeWidth={2.5} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          ) : null}

          {voiceInputMode && holdSupport ? (
            <View>
              {draft.trim().length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="返回编辑已输入草稿"
                  disabled={voiceHolding}
                  onPress={() => {
                    setVoiceInputMode(false);
                    setTimeout(() => inputRef.current?.focus(), 60);
                  }}
                  style={({ pressed }) => [
                    styles.voiceDraftPreview,
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <BrandIcon name="fileText" size={12} color={palette.blue} strokeWidth={2} />
                  <Text style={styles.voiceDraftPreviewText} numberOfLines={1}>
                    {draft.trim()}
                  </Text>
                  <Text style={styles.voiceDraftPreviewBadge}>松手接续</Text>
                </Pressable>
              ) : null}
              <View style={styles.voiceModeRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切回键盘输入"
                onPress={() => {
                  setVoiceInputMode(false);
                  setTimeout(() => inputRef.current?.focus(), 60);
                }}
                disabled={voiceHolding}
                style={({ pressed }) => [
                  styles.key,
                  voiceHolding && styles.voiceHiddenBtn,
                  pressed && { opacity: 0.65 },
                ]}
                pointerEvents={voiceHolding ? 'none' : 'auto'}
              >
                <BrandIcon name="keyboard" size={18} color={palette.textDim} strokeWidth={1.9} />
              </Pressable>

              <View
                style={styles.voiceHoldZone}
                collapsable={false}
                pointerEvents="box-only"
                accessible
                accessibilityRole="button"
                accessibilityLabel={
                  voiceHolding
                    ? voiceCancelZone
                      ? '松开取消录音'
                      : draft.trim().length > 0
                        ? '松开接续到草稿'
                        : '松开发送语音'
                    : transcribingVoice
                      ? draft.trim().length > 0
                        ? '正在识别语音并接续'
                        : '正在识别语音并发送'
                      : draft.trim().length > 0
                        ? '按住续说'
                        : '按住说话'
                }
                {...voiceHoldPanResponder.panHandlers}
              >
                {/* 保持子节点持久挂载仅切换透明度 + 外层 box-only：避免 Fabric 下按住期间卸载 <Text> 导致 ACTION_UP 丢失 */}
                <View
                  pointerEvents="none"
                  style={[styles.voiceHoldLabelRow, voiceHolding && styles.voiceHiddenBtn]}
                >
                  {transcribingVoice ? (
                    <>
                      <SpinningLoader size={15} color={palette.blue} strokeWidth={2} />
                      <Text style={[styles.voiceHoldText, { color: palette.blue }]}>
                        {draft.trim().length > 0 ? '正在识别并接续…' : '正在识别发送…'}
                      </Text>
                    </>
                  ) : (
                    <Text style={styles.voiceHoldText}>
                      {draft.trim().length > 0 ? '按住续说' : '按住说话'}
                    </Text>
                  )}
                </View>
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="添加附件"
                onPress={handlePlus}
                disabled={voiceHolding || (!onPickAttachment && !onAttach)}
                style={({ pressed }) => [
                  styles.key,
                  voiceHolding && styles.voiceHiddenBtn,
                  pressed && { opacity: 0.65 },
                ]}
                pointerEvents={voiceHolding ? 'none' : 'auto'}
              >
                <BrandIcon
                  name={plusOpen ? 'close' : 'plus'}
                  size={18}
                  color={palette.textDim}
                  strokeWidth={2}
                />
              </Pressable>
            </View>
            </View>
          ) : (
            <View style={styles.boxRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="添加附件"
                onPress={handlePlus}
                disabled={!onPickAttachment && !onAttach}
                style={({ pressed }) => [styles.key, pressed && { opacity: 0.65 }]}
              >
                <BrandIcon
                  name={plusOpen ? 'close' : 'plus'}
                  size={18}
                  color={palette.textDim}
                  strokeWidth={2}
                />
              </Pressable>

              <TextInput
                ref={inputRef}
                style={styles.input}
                value={draft}
                onChangeText={onChangeDraft}
                onFocus={() => {
                  if (plusOpen) setPlusOpen(false);
                }}
                placeholder={placeholder}
                placeholderTextColor={palette.textFaint}
                multiline
                scrollEnabled
                textAlignVertical="top"
                accessibilityLabel="输入框"
                // 面板打开时空格旁的回车直接执行第一个匹配项；平时保持换行
                submitBehavior={commandOpen ? 'submit' : 'newline'}
                onSubmitEditing={commandOpen ? handleSubmitCommand : undefined}
              />

              {speechSupported && (holdSupport || onToggleVoice) ? (
                <Pressable
                  onPress={() => {
                    if (holdSupport) {
                      Keyboard.dismiss();
                      if (plusOpen) setPlusOpen(false);
                      setVoiceInputMode(true);
                    } else {
                      onToggleVoice?.();
                    }
                  }}
                  disabled={transcribingVoice}
                  accessibilityRole="button"
                  accessibilityLabel={
                    holdSupport
                      ? '切换到按住说话'
                      : recordingVoice
                        ? '停止录音并转写'
                        : transcribingVoice
                          ? '正在语音转写'
                          : '语音输入'
                  }
                  style={({ pressed }) => [
                    styles.key,
                    recordingVoice && { backgroundColor: palette.dangerSoft },
                    { opacity: transcribingVoice ? 0.5 : pressed ? 0.7 : 1 },
                  ]}
                >
                  {transcribingVoice && !recordingVoice ? (
                    <SpinningLoader size={17} color={palette.blue} strokeWidth={2} />
                  ) : (
                    <BrandIcon
                      name={recordingVoice ? 'square' : 'mic'}
                      size={recordingVoice ? 14 : 17}
                      color={recordingVoice ? palette.danger : palette.textDim}
                      strokeWidth={2}
                    />
                  )}
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => {
                  if (showStop) {
                    hapticWarn();
                    onStop?.();
                  } else {
                    hapticTap();
                    onSend(running ? delivery : undefined);
                  }
                }}
                disabled={!showStop && !canSend}
                accessibilityRole="button"
                accessibilityLabel={
                  showStop
                    ? '停止'
                    : running && (hasText || hasAttachments)
                      ? delivery === 'queue'
                        ? '加入排队'
                        : '插话并继续'
                      : '发送'
                }
                style={({ pressed }) => [
                  styles.send,
                  showStop && { backgroundColor: palette.glassStrong },
                  !showStop && running && delivery === 'queue' && styles.sendQueued,
                  { opacity: showStop || canSend ? (pressed ? 0.75 : 1) : 0.3 },
                ]}
              >
                <BrandIcon
                  name={showStop ? 'square' : 'arrowUp'}
                  size={16}
                  color={showStop ? palette.text : palette.bg}
                  strokeWidth={2.4}
                />
              </Pressable>
            </View>
          )}
        </View>
      </View>

      <AnchoredPopover
        visible={presetMenuOpen}
        anchor={presetAnchor}
        anchorRef={presetBtnRef}
        title="对话预设"
        options={presets.map((p) => ({
          id: p.id,
          label: p.name,
          glyph: p.glyph,
          icon: presetIcon(p.id),
          hint:
            p.tagline ||
            (p.id === 'standard'
              ? '全能开发，支持写代码与工具调用'
              : p.id === 'minimal'
                ? '轻量快速问答'
                : p.id === 'reader'
                  ? '只读检视代码与文件'
                  : undefined),
        }))}
        activeId={activePresetId}
        onSelect={onPickPreset}
        onClose={() => setPresetMenuOpen(false)}
      />
      <AnchoredPopover
        visible={permissionMenuOpen}
        anchor={permissionAnchor}
        anchorRef={permissionBtnRef}
        title="工作权限"
        options={permissions.map((p) => ({
          id: p.value,
          label: permissionMeta(p).label,
          icon: permissionMeta(p).icon,
          hint: permissionMeta(p).desc || undefined,
        }))}
        activeId={activePermission}
        onSelect={choosePermission}
        onClose={() => setPermissionMenuOpen(false)}
      />

      <AnchoredPopover
        visible={mcpMenuOpen}
        anchor={mcpAnchor}
        anchorRef={mcpBtnRef}
        title={`MCP 连接器（${enabledMcpCount} 已启用）`}
        options={[
          ...mcpServers.map((srv) => ({
            id: srv.id,
            label: `${srv.enabled ? '● ' : '○ '}${srv.name}`,
            icon: 'layers' as BrandIconName,
            hint: srv.enabled
              ? `已启用 · ${srv.tools.length} 个工具（点击停用）`
              : `已停用 · ${srv.tools.length} 个工具（点击启用）`,
          })),
          {
            id: '__manage_mcp__',
            label: '管理与添加更多 MCP ›',
            icon: 'plus' as BrandIconName,
            hint: '前往连接器市场、OAuth 授权与 JSON 导入',
          },
        ]}
        onSelect={(id) => {
          setMcpMenuOpen(false);
          if (id === '__manage_mcp__') {
            Keyboard.dismiss();
            store.openSettingsPage('mcp');
            return;
          }
          const target = mcpServers.find((s) => s.id === id);
          if (!target) return;
          hapticTap();
          const next = !target.enabled;
          void store.toggleMcpServer(target.id, next);
          showToast(next ? `已启用「${target.name}」` : `已停用「${target.name}」`, {
            tone: 'info',
            durationMs: 1800,
          });
        }}
        onClose={() => setMcpMenuOpen(false)}
      />

      <AnimatedModal
        visible={pendingPermission !== null}
        variant="dialog"
        onRequestClose={() => setPendingPermission(null)}
        contentStyle={styles.riskModalCenter}
      >
        <View style={styles.riskCard}>
          <Text style={styles.riskTitle}>完全权限</Text>
          <Text style={styles.riskText}>
            开启后 Agent 可以读写设备上的任意文件、执行命令，并且不再逐次弹审批。只在你信任当前任务时使用。
          </Text>
          <View style={styles.riskActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setPendingPermission(null)}
              style={styles.riskCancel}
            >
              <Text style={styles.riskCancelText}>取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                const value = pendingPermission;
                setPendingPermission(null);
                if (value) onPickPermission?.(value);
              }}
              style={styles.riskConfirm}
            >
              <Text style={styles.riskConfirmText}>我了解风险，继续</Text>
            </Pressable>
          </View>
        </View>
      </AnimatedModal>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  wrap: {
    position: 'relative',
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.md,
    gap: 6,
  },
  petAnchor: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 40,
  },
  tray: { gap: 4 },
  attachHint: { color: c.textDim, fontSize: 11.5, lineHeight: 16, paddingHorizontal: 4 },
  plusPanel: {
    flexDirection: 'row',
    gap: 8,
    padding: 10,
    backgroundColor: c.bg,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    shadowColor: c.shadow,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  plusItem: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 6, borderRadius: radius.sm },
  plusIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: c.glassStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusIconText: { color: c.blue, fontSize: 13, fontWeight: '700' },
  plusLabel: { color: c.text, fontSize: 12 },
  bar: { flexDirection: 'row', gap: 6, paddingRight: space.sm },
  barPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    maxWidth: 160,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: c.glassStrong,
  },
  barPillStatic: {
    backgroundColor: c.glass,
  },
  barPillPlan: {
    backgroundColor: c.blueSoft,
  },
  barPillPlanText: {
    color: c.blue,
    fontSize: 12,
    fontWeight: '600',
  },
  barPillGlyph: { color: c.textDim, fontSize: 11, fontWeight: '600' },
  barPillText: { color: c.text, fontSize: 12, flexShrink: 1 },
  barPillTextStatic: { color: c.textFaint },
  barChevron: { color: c.textFaint, fontSize: 9 },
  inputAreaWrapper: {
    position: 'relative',
  },
  runningModeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingBottom: 5,
  },
  deliveryToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.glass,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    padding: 2,
    gap: 2,
  },
  deliveryPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  deliveryPillSteer: {
    backgroundColor: c.blueSoft,
  },
  deliveryPillQueue: {
    backgroundColor: c.warnSoft,
  },
  deliveryPillText: {
    fontSize: 11,
    fontWeight: '500',
    color: c.textFaint,
  },
  deliveryPillTextSteer: {
    color: c.blue,
    fontWeight: '700',
  },
  deliveryPillTextQueue: {
    color: c.warn,
    fontWeight: '700',
  },
  steerHintInline: {
    flex: 1,
    color: c.textFaint,
    fontSize: 11,
    lineHeight: 15,
  },
  sendQueued: {
    backgroundColor: c.warn,
  },
  steerHint: {
    color: c.textFaint,
    fontSize: 11,
    lineHeight: 15,
    paddingHorizontal: 4,
    paddingBottom: 4,
  },
  box: {
    flexDirection: 'column',
    flexShrink: 0,
    gap: 6,
    backgroundColor: c.glass,
    borderRadius: radius.panel,
    borderWidth: 1,
    borderColor: c.borderStrong,
    padding: 8,
    shadowColor: c.shadow,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  boxVoiceActive: {
    backgroundColor: c.voiceHold.boxBg,
    borderColor: c.voiceHold.boxBorder,
  },
  boxVoiceCancel: {
    backgroundColor: c.voiceHold.cancelBoxBg,
    borderColor: c.voiceHold.cancelBoxBorder,
  },
  boxRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  voiceModeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
  },
  voiceHoldZone: {
    flex: 1,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0,0,0,0.001)',
  },
  voiceHoldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  voiceHoldText: {
    color: c.text,
    fontSize: 15.5,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  voiceHiddenBtn: {
    opacity: 0,
  },
  capabilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingTop: 2,
  },
  capabilityChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 10,
    paddingRight: 8,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: c.glassStrong,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  capabilityText: {
    color: c.text,
    fontSize: 13,
    fontWeight: '500',
  },
  capabilityClose: {
    width: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: c.textFaint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceLivePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginBottom: 6,
    borderRadius: radius.md,
    backgroundColor: c.dangerSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.dangerBorderSoft,
  },
  voiceDraftPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginBottom: 6,
    marginHorizontal: 4,
    borderRadius: radius.md,
    backgroundColor: c.blueSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.infoBorder,
  },
  voiceDraftPreviewText: {
    flex: 1,
    color: c.text,
    fontSize: 12,
    lineHeight: 16,
  },
  voiceDraftPreviewBadge: {
    color: c.blue,
    fontSize: 10.5,
    fontWeight: '600',
  },
  voiceLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: c.danger,
  },
  voiceLiveText: {
    flex: 1,
    color: c.text,
    fontSize: 12,
    lineHeight: 17,
  },
  voiceHintBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 6,
    borderRadius: radius.md,
    backgroundColor: c.blueSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.infoBorder,
  },
  voiceHintText: {
    flex: 1,
    color: c.textDim,
    fontSize: 11.5,
    lineHeight: 16,
  },
  voiceHintAction: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: c.blue,
  },
  voiceHintActionText: {
    color: c.onAccent,
    fontSize: 11,
    fontWeight: '600',
  },
  voiceHintClose: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  key: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.glassStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusBarH: {
    position: 'absolute',
    width: 15,
    height: 1.8,
    borderRadius: 1,
    backgroundColor: c.textDim,
  },
  plusBarV: {
    position: 'absolute',
    width: 1.8,
    height: 15,
    borderRadius: 1,
    backgroundColor: c.textDim,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingTop: 9,
    paddingBottom: 9,
    paddingHorizontal: 2,
    color: c.text,
    fontSize: 15,
    lineHeight: 23,
    includeFontPadding: false,
  },
  send: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.blue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendGlyph: {
    color: c.bg,
    fontSize: 16,
    fontWeight: '700',
    includeFontPadding: false,
  },
  riskBackdrop: {
    flex: 1,
    backgroundColor: c.backdrop,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  riskModalCenter: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: space.xl,
  },
  riskCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: c.bg,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    padding: 20,
    gap: 12,
  },
  riskTitle: { color: c.text, fontSize: 16, lineHeight: 24, fontWeight: '600' },
  riskText: { color: c.textDim, fontSize: 13, lineHeight: 20 },
  riskActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  riskCancel: { paddingHorizontal: 12, paddingVertical: 10 },
  riskCancelText: { color: c.textDim, fontSize: 13 },
  riskConfirm: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.sm,
    backgroundColor: c.dangerSoft,
  },
  riskConfirmText: { color: c.danger, fontSize: 13, fontWeight: '600' },
});
