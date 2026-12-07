import React from 'react';
import * as SecureStore from 'expo-secure-store';
import {
  Animated,
  AppState,
  Dimensions,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { showAppDialog, showToast } from '../../lib/uiDialog';
import { ScreenActiveContext, store, useStoreSelector } from '../useStore';
import type { AppState as StoreAppState } from '../../state/store';
import { BottomSheet } from './BottomSheet';
import { BrandIcon } from './BrandIcon';
import { PetCanvas } from './PetCanvas';
import {
  getFloatingPetStatus,
  isOverlayPermissionGranted,
  onFloatingPetClosed,
  requestOverlayPermission,
  setFloatingPetEnabled,
} from '../../lib/host';
import { motion, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import {
  clampPetPosition,
  computePetAvoidOffset,
  getPetPack,
  PetStateMachine,
  type PetRole,
  type PetState,
} from '../../pet';

export type { PetRole } from '../../pet';
export type PetInChatMode = 'full' | 'pill' | 'homeOnly';

const PET_SIZE = 52;
const KEY_POSITION = 'dsh-palm.pet.position';
const KEY_ROLE = 'dsh-palm.pet.role';
const KEY_IN_CHAT_MODE = 'dsh-palm.pet.inChatMode';
const KEY_FLOATING_ENABLED = 'dsh-palm.pet.floatingEnabled';

interface PetSnapshot {
  runningRows: Array<{ id: string; title: string; status: string }>;
  waitingRows: Array<{ id: string; title: string; status: string }>;
  isThinking: boolean;
  activeTool?: string;
  carryingCount: number;
  recentScreenshotTs: number;
  hasError: boolean;
  detailTitle?: string;
  engineKind: StoreAppState['engineKind'];
  accountLabel?: string;
}

function toolBadgeIcon(tool?: string): string | null {
  if (!tool) return null;
  if (/search|fetch|web|browse/i.test(tool)) return '🔍';
  if (/bash|exec|terminal|command|shell/i.test(tool)) return '💻';
  if (/image|draw|paint|vision|canvas/i.test(tool)) return '🎨';
  if (/read|write|edit|patch|file|glob|grep/i.test(tool)) return '📄';
  return '⚙️';
}

function resolveEdgeSnap(
  pos: { x: number; y: number },
  bounds: { screenWidth: number; screenHeight: number; petSize: number },
): { pos: { x: number; y: number }; edge: 'left' | 'right' | null } {
  const anchorLeft = Math.max(10, bounds.screenWidth - 14 - bounds.petSize);
  const rawMinX = 10 - anchorLeft;
  const rawMaxX = bounds.screenWidth - 10 - bounds.petSize - anchorLeft;
  const minX = Math.min(rawMinX, rawMaxX);
  const maxX = Math.max(rawMinX, rawMaxX);
  if (Math.abs(pos.x - minX) <= 38) {
    return { pos: { ...pos, x: minX }, edge: 'left' };
  }
  if (Math.abs(pos.x - maxX) <= 38) {
    return { pos: { ...pos, x: maxX }, edge: 'right' };
  }
  return { pos, edge: null };
}

function selectPetSnapshot(state: StoreAppState): PetSnapshot {
  const canonicalSessionId = (id: string): string => {
    const link = state.links.find(
      (item) => item.id === id || item.lightSessionId === id || item.fullSessionId === id,
    );
    return link?.id ?? id;
  };
  const runningIds = new Set<string>();
  const waitingIds = new Set<string>();
  const runningRows: PetSnapshot['runningRows'] = [];
  const waitingRows: PetSnapshot['waitingRows'] = [];
  const addRow = (
    item: { id: string; title: string; status: string },
    status: 'running' | 'waiting_approval',
  ): void => {
    const id = canonicalSessionId(item.id);
    const ids = status === 'running' ? runningIds : waitingIds;
    if (ids.has(id)) return;
    ids.add(id);
    (status === 'running' ? runningRows : waitingRows).push({
      id: item.id,
      title: item.title,
      status: item.status,
    });
  };
  for (const item of state.sessions) {
    if (item.status === 'running') addRow(item, 'running');
    if (item.status === 'waiting_approval') addRow(item, 'waiting_approval');
  }
  if (state.detail) {
    if (state.detail.status === 'running') addRow(state.detail, 'running');
    if (state.detail.status === 'waiting_approval') addRow(state.detail, 'waiting_approval');
  }
  const latestTurn = state.detail?.turns?.[state.detail.turns.length - 1];
  const isThinking = Boolean(
    latestTurn?.status === 'streaming' &&
      latestTurn.blocks?.some((b) => b.kind === 'thinking'),
  );
  let activeTool: string | undefined;
  if (latestTurn?.blocks) {
    for (let i = latestTurn.blocks.length - 1; i >= 0; i -= 1) {
      const b = latestTurn.blocks[i]!;
      if (b.kind === 'tool' && (b.state === 'running' || latestTurn.status === 'streaming')) {
        activeTool = b.name;
        break;
      }
    }
  }
  const accountLabel = state.account?.user?.email || state.account?.user?.maskedPhone || undefined;
  return {
    runningRows,
    waitingRows,
    isThinking,
    activeTool,
    carryingCount: state.pendingAttachments.length,
    recentScreenshotTs: state.recentScreenshot?.ts ?? 0,
    hasError: Boolean(state.error),
    detailTitle: state.detail?.title,
    engineKind: state.engineKind,
    accountLabel,
  };
}

function petSnapshotEqual(a: PetSnapshot, b: PetSnapshot): boolean {
  if (
    a.isThinking !== b.isThinking ||
    a.activeTool !== b.activeTool ||
    a.carryingCount !== b.carryingCount ||
    a.recentScreenshotTs !== b.recentScreenshotTs ||
    a.hasError !== b.hasError ||
    a.detailTitle !== b.detailTitle ||
    a.engineKind !== b.engineKind ||
    a.accountLabel !== b.accountLabel ||
    a.runningRows.length !== b.runningRows.length ||
    a.waitingRows.length !== b.waitingRows.length
  ) {
    return false;
  }
  for (let i = 0; i < a.runningRows.length; i++) {
    if (a.runningRows[i]?.id !== b.runningRows[i]?.id || a.runningRows[i]?.title !== b.runningRows[i]?.title) {
      return false;
    }
  }
  for (let i = 0; i < a.waitingRows.length; i++) {
    if (a.waitingRows[i]?.id !== b.waitingRows[i]?.id || a.waitingRows[i]?.title !== b.waitingRows[i]?.title) {
      return false;
    }
  }
  return true;
}

function currentBounds() {
  const { width, height } = Dimensions.get('window');
  return {
    screenWidth: width,
    screenHeight: height,
    petSize: PET_SIZE,
  };
}

/* ------------------------------------------------------------------ *
 * 主组件：浮动在 Composer 输入框上方，并支持桌面外置常驻
 * ------------------------------------------------------------------ */

export function CompanionPet({
  mode = 'home',
  avoidBottom = 0,
}: {
  mode?: 'home' | 'chat';
  avoidBottom?: number;
}): React.ReactElement | null {
  const screenActive = React.useContext(ScreenActiveContext);
  const snap = useStoreSelector(selectPetSnapshot, petSnapshotEqual);
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [role, setRole] = React.useState<PetRole>('xiaoji');
  const [inChatMode, setInChatMode] = React.useState<PetInChatMode>('full');
  const [hudOpen, setHudOpen] = React.useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = React.useState(false);
  const [floatingActive, setFloatingActive] = React.useState(false);
  const [petState, setPetState] = React.useState<PetState>('idle');
  const [currentAnim, setCurrentAnim] = React.useState<string>('idle');
  const [bubbleText, setBubbleText] = React.useState<string | undefined>(undefined);
  const [edgeSide, setEdgeSide] = React.useState<'left' | 'right' | null>(null);

  const flipAnim = React.useRef(new Animated.Value(0)).current;
  const bounceAnim = React.useRef(new Animated.Value(0)).current;
  const pressScaleAnim = React.useRef(new Animated.Value(1)).current;
  const peekAnim = React.useRef(new Animated.Value(0)).current;
  const quickMenuAnim = React.useRef(new Animated.Value(0)).current;
  const avoidAnimX = React.useRef(new Animated.Value(0)).current;
  const avoidAnimY = React.useRef(new Animated.Value(0)).current;

  const pan = React.useRef(new Animated.ValueXY()).current;
  const lastTapRef = React.useRef(0);
  const dragStart = React.useRef({ x: 0, y: 0 });
  const dragLast = React.useRef({ x: 0, y: 0 });
  const pendingOverlayEnableRef = React.useRef(false);
  const roleRef = React.useRef<PetRole>(role);
  const petStateRef = React.useRef<PetState>(petState);
  const avoidBottomRef = React.useRef(avoidBottom);
  const modeRef = React.useRef(mode);
  const inChatModeRef = React.useRef(inChatMode);
  roleRef.current = role;
  petStateRef.current = petState;
  avoidBottomRef.current = avoidBottom;
  modeRef.current = mode;
  inChatModeRef.current = inChatMode;

  const syncAvoidOffset = React.useCallback(
    (offset: { x: number; y: number }): void => {
      const target =
        modeRef.current === 'chat' && inChatModeRef.current !== 'homeOnly'
          ? computePetAvoidOffset({
              avoidBottom: avoidBottomRef.current,
              panOffset: inChatModeRef.current === 'pill' ? { x: 0, y: 0 } : offset,
              petSize: PET_SIZE,
            })
          : { x: 0, y: 0 };
      Animated.parallel([
        Animated.timing(avoidAnimX, {
          toValue: target.x,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(avoidAnimY, {
          toValue: target.y,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    },
    [avoidAnimX, avoidAnimY],
  );

  // 恢复位置、角色、会话内显示模式和 App 外显示开关
  React.useEffect(() => {
    void Promise.all([
      SecureStore.getItemAsync(KEY_POSITION).catch(() => null),
      SecureStore.getItemAsync(KEY_ROLE).catch(() => null),
      SecureStore.getItemAsync(KEY_IN_CHAT_MODE).catch(() => null),
      SecureStore.getItemAsync(KEY_FLOATING_ENABLED).catch(() => null),
      getFloatingPetStatus().catch(() => null),
    ]).then(async ([posRaw, roleRaw, chatModeRaw, floatRaw, status]) => {
      if (posRaw) {
        try {
          const parsed = JSON.parse(posRaw) as { x?: number; y?: number };
          if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
            const bounds = currentBounds();
            const clamped = clampPetPosition({ x: parsed.x, y: parsed.y }, bounds);
            const snapped = resolveEdgeSnap(clamped, bounds);
            dragLast.current = snapped.pos;
            setEdgeSide(snapped.edge);
            pan.setValue(snapped.pos);
            syncAvoidOffset(snapped.pos);
          }
        } catch {
          // ignore
        }
      }
      let resolvedRole: PetRole = roleRef.current;
      if (roleRaw === 'xiaoji' || roleRaw === 'deepy' || roleRaw === 'maid') {
        resolvedRole = roleRaw;
        setRole(roleRaw);
      }
      if (chatModeRaw === 'full' || chatModeRaw === 'pill' || chatModeRaw === 'homeOnly') {
        setInChatMode(chatModeRaw);
      }
      if (status) {
        if (status.isShowing && status.allowed) {
          setFloatingActive(true);
        } else if (floatRaw === '1' && status.allowed) {
          const ok = await setFloatingPetEnabled(true, resolvedRole, petStateRef.current);
          setFloatingActive(ok);
        } else {
          setFloatingActive(false);
        }
      }
    });
  }, [pan]);

  // 悬浮窗轮盘点「收起」关闭服务时，同步取消持久化开关
  React.useEffect(() => {
    return onFloatingPetClosed(() => {
      setFloatingActive(false);
      void SecureStore.setItemAsync(KEY_FLOATING_ENABLED, '0').catch(() => undefined);
    });
  }, []);

  // 从系统悬浮窗权限设置页返回时自动同步并完成开启
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      void getFloatingPetStatus()
        .then(async (status) => {
          if (!status) return;
          if (pendingOverlayEnableRef.current) {
            pendingOverlayEnableRef.current = false;
            if (status.allowed) {
              const ok = await setFloatingPetEnabled(true, roleRef.current, petStateRef.current);
              if (ok) {
                setFloatingActive(true);
                void SecureStore.setItemAsync(KEY_FLOATING_ENABLED, '1').catch(() => undefined);
                return;
              }
            }
            setFloatingActive(false);
            showToast('请确认已在系统设置中允许 Crabstack「在其他应用上层显示」', {
              title: '仍未开启悬浮窗权限',
              tone: 'warn',
            });
            return;
          }
          setFloatingActive(Boolean(status.isShowing && status.allowed));
        })
        .catch(() => undefined);
    });
    return () => sub.remove();
  }, []);

  // 根据 JumpButton 显示自动 2D 避让
  React.useEffect(() => {
    syncAvoidOffset(dragLast.current);
  }, [avoidBottom, inChatMode, mode, syncAvoidOffset]);

  const panResponder = React.useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gesture) =>
        Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6,
      onMoveShouldSetPanResponderCapture: (_evt, gesture) =>
        Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragStart.current = dragLast.current;
        setQuickMenuOpen(false);
        setEdgeSide(null);
        smRef.current?.notifyActivity();
        smRef.current?.triggerReaction('drag');
      },
      onPanResponderMove: (_evt, gesture) => {
        const clamped = clampPetPosition(
          {
            x: dragStart.current.x + gesture.dx,
            y: dragStart.current.y + gesture.dy,
          },
          currentBounds(),
        );
        dragLast.current = clamped;
        pan.setValue(clamped);
      },
      onPanResponderRelease: () => {
        const bounds = currentBounds();
        const clamped = clampPetPosition(dragLast.current, bounds);
        const snapped = resolveEdgeSnap(clamped, bounds);
        dragLast.current = snapped.pos;
        setEdgeSide(snapped.edge);
        syncAvoidOffset(snapped.pos);
        void SecureStore.setItemAsync(KEY_POSITION, JSON.stringify(snapped.pos)).catch(
          () => undefined,
        );
        Animated.spring(pan, {
          toValue: snapped.pos,
          useNativeDriver: true,
          friction: 7,
          tension: 90,
        }).start();
      },
      onPanResponderTerminate: () => {
        pan.setValue(dragLast.current);
      },
    }),
  ).current;

  const smRef = React.useRef<PetStateMachine | null>(null);
  if (!smRef.current) {
    smRef.current = new PetStateMachine(getPetPack(role));
  }

  React.useEffect(() => {
    const sm = smRef.current;
    if (!sm) return;
    return sm.subscribe((st, anim, bubble) => {
      setPetState(st);
      setCurrentAnim(anim);
      setBubbleText(bubble);
    });
  }, []);

  React.useEffect(() => {
    smRef.current?.setPack(getPetPack(role));
  }, [role]);

  const runningCount = snap.runningRows.length;
  const waitingCount = snap.waitingRows.length;
  const activeCount = runningCount + waitingCount;

  React.useEffect(() => {
    smRef.current?.updateContext({
      runningCount,
      waitingApprovalCount: waitingCount,
      hasError: snap.hasError,
      thinking: snap.isThinking,
      carryingCount: snap.carryingCount,
      latestTurnTitle: snap.detailTitle,
      activeTool: snap.activeTool,
    });
  }, [runningCount, waitingCount, snap.hasError, snap.isThinking, snap.carryingCount, snap.detailTitle, snap.activeTool]);

  const lastScreenshotTsRef = React.useRef(0);
  React.useEffect(() => {
    if (!snap.recentScreenshotTs || snap.recentScreenshotTs === lastScreenshotTsRef.current) return;
    lastScreenshotTsRef.current = snap.recentScreenshotTs;
    smRef.current?.notifyMoment('attention', '刚截好屏，要发我看看？', 3600);
  }, [snap.recentScreenshotTs]);

  // 贴边睡眠时轻微探头（Peek），有新活动/唤醒时立刻回正
  React.useEffect(() => {
    const shouldPeek =
      petState === 'sleeping' && edgeSide !== null && !quickMenuOpen && !hudOpen && mode === 'home';
    const target = shouldPeek ? (edgeSide === 'left' ? -14 : 14) : 0;
    Animated.spring(peekAnim, {
      toValue: target,
      useNativeDriver: true,
      friction: 8,
      tension: 80,
    }).start();
  }, [petState, edgeSide, quickMenuOpen, hudOpen, mode, peekAnim]);

  React.useEffect(() => {
    if (!quickMenuOpen) {
      quickMenuAnim.setValue(0);
      return;
    }
    quickMenuAnim.setValue(0);
    Animated.spring(quickMenuAnim, {
      toValue: 1,
      ...motion.spring.sheet,
      useNativeDriver: true,
    }).start();
  }, [quickMenuOpen, quickMenuAnim]);

  const prevPetState = React.useRef<PetState>(petState);
  React.useEffect(() => {
    if (
      (prevPetState.current === 'working' ||
        prevPetState.current === 'juggling' ||
        prevPetState.current === 'sweeping') &&
      petState === 'idle'
    ) {
      flipAnim.setValue(0);
      Animated.sequence([
        Animated.timing(bounceAnim, { toValue: -12, duration: 220, useNativeDriver: true }),
        Animated.parallel([
          Animated.timing(flipAnim, { toValue: 1, duration: 420, useNativeDriver: true }),
          Animated.timing(bounceAnim, { toValue: 0, duration: 420, useNativeDriver: true }),
        ]),
      ]).start();
    }
    prevPetState.current = petState;

    if (floatingActive) {
      void setFloatingPetEnabled(true, role, petState);
    }
  }, [petState, role, floatingActive, bounceAnim, flipAnim]);

  const spin = flipAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  const switchRole = (nextRole: PetRole): void => {
    setRole(nextRole);
    void SecureStore.setItemAsync(KEY_ROLE, nextRole).catch(() => undefined);
    if (floatingActive) void setFloatingPetEnabled(true, nextRole, petState);
  };

  const switchInChatMode = (nextMode: PetInChatMode): void => {
    setInChatMode(nextMode);
    void SecureStore.setItemAsync(KEY_IN_CHAT_MODE, nextMode).catch(() => undefined);
  };

  const handleToggleFloating = async (val: boolean): Promise<void> => {
    if (val) {
      const granted = await isOverlayPermissionGranted();
      if (!granted) {
        showAppDialog({
          title: '需要开启「悬浮窗」权限',
          message: '要在切出 Crabstack 后把桌宠悬浮在手机桌面或其他应用上方，请先在系统设置里允许「显示在其他应用上层 / 悬浮窗」。',
          actions: [
            {
              text: '去设置开启',
              style: 'primary',
              onPress: () => {
                pendingOverlayEnableRef.current = true;
                void requestOverlayPermission().then((opened) => {
                  if (!opened) {
                    pendingOverlayEnableRef.current = false;
                    showToast('请手动前往 系统设置 → 应用 → Crabstack → 悬浮窗 开启权限', {
                      title: '无法打开设置',
                      tone: 'warn',
                    });
                  }
                });
              },
            },
            { text: '取消', style: 'cancel' },
          ],
        });
        return;
      }
      // 原生服务根据 AppVisibility 自动决定前台隐藏、后台显示；
      // App 内宠物始终保持可见，避免开关后原地消失只剩按钮。
      const ok = await setFloatingPetEnabled(true, role, petState);
      if (ok) {
        setFloatingActive(true);
        void SecureStore.setItemAsync(KEY_FLOATING_ENABLED, '1').catch(() => undefined);
      } else {
        setFloatingActive(false);
        showToast('请到系统设置里允许「悬浮窗 / 在其他应用上层显示」，再试一次', {
          title: '开启「App 外显示」失败',
          tone: 'warn',
        });
      }
    } else {
      pendingOverlayEnableRef.current = false;
      const ok = await setFloatingPetEnabled(false);
      if (ok) {
        setFloatingActive(false);
        void SecureStore.setItemAsync(KEY_FLOATING_ENABLED, '0').catch(() => undefined);
      }
    }
  };

  // 会话内设为「仅首页显示」时，在详情页完全隐身不遮挡阅读和底部按钮
  if (mode === 'chat' && inChatMode === 'homeOnly') {
    return null;
  }

  const combinedTranslateX = Animated.add(pan.x, Animated.add(peekAnim, avoidAnimX));
  const combinedTranslateY = Animated.add(pan.y, avoidAnimY);
  const toolGlyph =
    petState === 'working' || petState === 'juggling' || petState === 'sweeping'
      ? toolBadgeIcon(snap.activeTool)
      : null;
  const quickTargetTask = snap.waitingRows[0] ?? snap.runningRows[0] ?? null;
  const triggerSquashBounce = (): void => {
    pressScaleAnim.setValue(0.88);
    Animated.sequence([
      Animated.spring(pressScaleAnim, {
        toValue: 1.07,
        friction: 5,
        tension: 180,
        useNativeDriver: true,
      }),
      Animated.spring(pressScaleAnim, {
        toValue: 1,
        friction: 6,
        tension: 140,
        useNativeDriver: true,
      }),
    ]).start();
  };
  const cycleNextRole = (): void => {
    const order: PetRole[] = ['xiaoji', 'deepy', 'maid'];
    const idx = order.indexOf(role);
    switchRole(order[(idx + 1) % order.length]!);
  };
  const roleDisplayName =
    role === 'xiaoji'
      ? '小寄 · 工具壳寄居蟹'
      : role === 'deepy'
        ? 'Deepy · 深海小蓝鲸'
        : '鲸娘 · 轻快效率管家';
  const roleShortName = role === 'xiaoji' ? '小寄' : role === 'deepy' ? 'Deepy' : '鲸娘';
  const roleBio =
    role === 'xiaoji'
      ? '背着整套工具壳的随行伙伴 · 轻点互动，双击看面板'
      : role === 'deepy'
        ? '沉稳专注的深海领航员 · 擅长陪跑长代码与复杂推演'
        : '细心轻快的贴身管家 · 帮你盯紧多任务与授权确认';
  const pillStatusLabel =
    petState === 'attention'
      ? '等你拍板'
      : petState === 'error'
        ? '需排查报错'
        : petState === 'working' || petState === 'juggling' || petState === 'sweeping'
          ? activeCount > 1
            ? `${activeCount} 线并行`
            : '专心干活'
          : petState === 'thinking'
            ? '深思推演'
            : petState === 'carrying'
              ? `已扛 ${snap.carryingCount} 份`
              : petState === 'sleeping'
                ? '打盹待命'
                : '随时开工';
  const hudStatusText =
    petState === 'attention'
      ? `有 ${Math.max(1, waitingCount)} 项重要操作正等你点头确认`
      : petState === 'error'
        ? '刚收到一条异常状态，点开下方或聊天错误卡即可查看'
        : petState === 'working' || petState === 'juggling' || petState === 'sweeping'
          ? activeCount > 1
            ? `正在多线并发处理 ${activeCount} 个会话，各自稳步推进中`
            : snap.activeTool
              ? `正在盯紧工具执行（${snap.activeTool}）…`
              : '正在全力推进当前回复，结果马上就位'
          : petState === 'thinking'
            ? '正在结合上下文仔细推演方案，马上动笔'
            : petState === 'sleeping'
              ? '暂时没有任务，正在省电小憩 · 轻点我就能唤醒互动'
              : roleBio;

  // 切换入后台栈页时立即隐去桌宠，避免透明背景切换期间首页与会话页同时出现两只桌宠
  if (!screenActive) return null;

  return (
    <>
      {mode === 'chat' && inChatMode === 'pill' ? (
        <Animated.View
          style={[
            styles.pillAnchor,
            { transform: [{ translateX: avoidAnimX }, { translateY: avoidAnimY }] },
          ]}
          pointerEvents="box-none"
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开桌宠面板"
            onPress={() => setHudOpen(true)}
            style={({ pressed }) => [styles.miniPill, pressed && { opacity: 0.78 }]}
          >
            <PetCanvas role={role} animation={currentAnim} size={20} />
            <Text style={styles.miniPillText}>{pillStatusLabel}</Text>
          </Pressable>
        </Animated.View>
      ) : (
        <Animated.View
          {...panResponder.panHandlers}
          style={[
            styles.container,
            { transform: [{ translateX: combinedTranslateX }, { translateY: combinedTranslateY }] },
          ]}
          pointerEvents="box-none"
        >
          {bubbleText ? (
            <View style={[styles.bubble, edgeSide === 'left' ? styles.bubbleLeft : undefined]}>
              <Text style={styles.bubbleText} numberOfLines={2}>
                {bubbleText}
              </Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="伴侣宠物与任务监控，轻点互动，长按打开快捷菜单，双击打开面板"
            onPress={() => {
              smRef.current?.notifyActivity();
              const now = Date.now();
              if (now - lastTapRef.current < 300) {
                lastTapRef.current = 0;
                setHudOpen(true);
                return;
              }
              lastTapRef.current = now;
              triggerSquashBounce();
              const reactions = ['tapLeft', 'tapRight', 'tickle'] as const;
              const chosen = reactions[Math.floor(Math.random() * reactions.length)]!;
              smRef.current?.triggerReaction(chosen);
            }}
            onLongPress={() => {
              smRef.current?.notifyActivity();
              triggerSquashBounce();
              setQuickMenuOpen(true);
            }}
            delayLongPress={320}
            style={styles.petTouch}
            hitSlop={6}
          >
            <Animated.View
              style={{
                transform: [
                  { translateY: bounceAnim },
                  { scale: pressScaleAnim },
                  { rotate: spin },
                ],
              }}
            >
              <PetCanvas role={role} animation={currentAnim} size={PET_SIZE} petState={petState} />
            </Animated.View>

            {toolGlyph ? (
              <View style={styles.toolPropBadge}>
                <Text style={styles.toolPropText}>{toolGlyph}</Text>
              </View>
            ) : petState === 'sleeping' ? (
              <View style={styles.sleepBadge}>
                <Text style={styles.sleepBadgeText}>Zzz</Text>
              </View>
            ) : null}

            {activeCount > 1 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{activeCount}</Text>
              </View>
            ) : null}
          </Pressable>
        </Animated.View>
      )}

      {/* 长按环形快捷菜单 */}
      <Modal
        visible={quickMenuOpen}
        transparent
        animationType="none"
        onRequestClose={() => setQuickMenuOpen(false)}
      >
        <Animated.View style={[styles.quickBackdrop, { opacity: quickMenuAnim }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityLabel="关闭桌宠快捷菜单"
            onPress={() => setQuickMenuOpen(false)}
          />
          <Animated.View
            style={[
              styles.quickCard,
              {
                opacity: quickMenuAnim,
                transform: [
                  {
                    scale: quickMenuAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.88, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <Text style={styles.quickTitle}>
              {roleShortName} · 随行快捷台
            </Text>
            <View style={styles.quickGrid}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={quickTargetTask ? `跳转到${quickTargetTask.title}` : '暂无活跃任务'}
                disabled={!quickTargetTask}
                onPress={() => {
                  setQuickMenuOpen(false);
                  if (quickTargetTask) void store.openSession(quickTargetTask.id);
                }}
                style={({ pressed }) => [
                  styles.quickBtn,
                  !quickTargetTask && { opacity: 0.45 },
                  pressed && quickTargetTask && { opacity: 0.72 },
                ]}
              >
                <Text style={styles.quickBtnGlyph}>{quickTargetTask ? '⚡' : '💤'}</Text>
                <Text style={styles.quickBtnLabel} numberOfLines={1}>
                  {quickTargetTask ? '直达任务' : '当前空闲'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切换会话显示模式"
                onPress={() => {
                  setQuickMenuOpen(false);
                  switchInChatMode(inChatMode === 'pill' ? 'full' : 'pill');
                }}
                style={({ pressed }) => [styles.quickBtn, pressed && { opacity: 0.72 }]}
              >
                <Text style={styles.quickBtnGlyph}>{inChatMode === 'pill' ? '🫧' : '💊'}</Text>
                <Text style={styles.quickBtnLabel}>
                  {inChatMode === 'pill' ? '展开桌宠' : '变小胶囊'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切换桌宠角色"
                onPress={() => {
                  cycleNextRole();
                }}
                style={({ pressed }) => [styles.quickBtn, pressed && { opacity: 0.72 }]}
              >
                <Text style={styles.quickBtnGlyph}>🎭</Text>
                <Text style={styles.quickBtnLabel}>切换伙伴</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开完整桌宠面板"
                onPress={() => {
                  setQuickMenuOpen(false);
                  setHudOpen(true);
                }}
                style={({ pressed }) => [styles.quickBtn, pressed && { opacity: 0.72 }]}
              >
                <Text style={styles.quickBtnGlyph}>🛠️</Text>
                <Text style={styles.quickBtnLabel}>状态面板 ›</Text>
              </Pressable>
            </View>
          </Animated.View>
        </Animated.View>
      </Modal>

      {/* 桌宠工作汇报与设置面板 (BottomSheet) */}
      <BottomSheet visible={hudOpen} onClose={() => setHudOpen(false)} sheetStyle={styles.hudSheet}>
        <View style={styles.hudHeader}>
          <View style={styles.hudTitleRow}>
            <PetCanvas role={role} animation={currentAnim} size={46} />
            <View style={{ flex: 1 }}>
              <Text style={styles.hudName}>{roleDisplayName}</Text>
              <Text style={styles.hudStatus} numberOfLines={2}>
                {hudStatusText}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭桌宠面板"
            onPress={() => setHudOpen(false)}
            style={styles.hudClose}
          >
            <BrandIcon name="close" size={16} color={palette.textDim} />
          </Pressable>
        </View>

        {/* 切换角色 */}
        <View style={styles.roleSwitchRow}>
          <Pressable
            onPress={() => switchRole('xiaoji')}
            style={[styles.roleBtn, role === 'xiaoji' && styles.roleBtnActive]}
          >
            <Text style={[styles.roleBtnText, role === 'xiaoji' && styles.roleBtnTextActive]}>
              小寄
            </Text>
          </Pressable>
          <Pressable
            onPress={() => switchRole('deepy')}
            style={[styles.roleBtn, role === 'deepy' && styles.roleBtnActive]}
          >
            <Text style={[styles.roleBtnText, role === 'deepy' && styles.roleBtnTextActive]}>
              小蓝鲸 Deepy
            </Text>
          </Pressable>
          <Pressable
            onPress={() => switchRole('maid')}
            style={[styles.roleBtn, role === 'maid' && styles.roleBtnActive]}
          >
            <Text style={[styles.roleBtnText, role === 'maid' && styles.roleBtnTextActive]}>
              鲸娘
            </Text>
          </Pressable>
        </View>

        {/* 会话内显示方式 */}
        <View style={styles.modeSection}>
          <Text style={styles.modeTitle}>会话内展示方式</Text>
          <View style={styles.roleSwitchRow}>
            {(
              [
                { id: 'full', label: '完整桌宠' },
                { id: 'pill', label: '小胶囊' },
                { id: 'homeOnly', label: '仅首页显示' },
              ] as const
            ).map((opt) => (
              <Pressable
                key={opt.id}
                onPress={() => switchInChatMode(opt.id)}
                style={[styles.roleBtn, inChatMode === opt.id && styles.roleBtnActive]}
              >
                <Text
                  style={[
                    styles.roleBtnText,
                    inChatMode === opt.id && styles.roleBtnTextActive,
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* 「App 外显示」系统悬浮窗常驻开关 */}
        <View style={styles.overlaySettingCard}>
          <View style={styles.overlayInfo}>
            <Text style={styles.overlayTitle}>App 外显示（桌面悬浮）</Text>
            <Text style={styles.overlaySub}>
              切到手机桌面或其他应用时自动浮出，回到 App 后自动交给应用内桌宠。
            </Text>
          </View>
          <Switch
            value={floatingActive}
            onValueChange={(val) => void handleToggleFloating(val)}
            trackColor={{ false: palette.border, true: palette.blue }}
            thumbColor="#FFFFFF"
          />
        </View>

        {/* 多任务并行汇报列表 */}
        <ScrollView style={styles.taskList} showsVerticalScrollIndicator={false}>
          <Text style={styles.sectionTitle}>正在执行或待确认的任务</Text>
          {snap.runningRows.length === 0 && snap.waitingRows.length === 0 ? (
            <Text style={styles.emptyTasks}>暂无后台正在执行的并行任务</Text>
          ) : (
            [...snap.waitingRows, ...snap.runningRows].map((s) => (
              <Pressable
                key={s.id}
                onPress={() => {
                  setHudOpen(false);
                  void store.openSessionRow(
                    s.id,
                    snap.engineKind === 'remote'
                      ? 'computer'
                      : snap.engineKind === 'proot'
                        ? 'phone-proot'
                        : 'phone-light',
                  );
                }}
                style={styles.taskRow}
              >
                <View style={styles.taskInfo}>
                  <Text style={styles.taskTitle} numberOfLines={1}>
                    {s.title}
                  </Text>
                  <Text style={styles.taskSub} numberOfLines={1}>
                    {s.status === 'waiting_approval' ? '✋ 等你确认操作' : '⚡ 正在生成回复…'}
                  </Text>
                </View>
                <View style={styles.taskJumpBtn}>
                  <Text style={styles.taskJumpText}>前往 ›</Text>
                </View>
              </Pressable>
            ))
          )}

          <View style={styles.usageCard}>
            <View style={styles.usageRow}>
              <Text style={styles.usageLabel}>当前模型渠道：</Text>
              <Text style={styles.usageVal}>
                {snap.engineKind === 'remote'
                  ? '电脑宿主 (远程连接)'
                  : snap.engineKind === 'proot'
                    ? '本地运行环境 (已挂载)'
                    : '本机常规对话'}
              </Text>
            </View>
            <View style={styles.usageRow}>
              <Text style={styles.usageLabel}>账号状态：</Text>
              <Text style={[styles.usageVal, { color: palette.ok }]}>
                {snap.accountLabel ? `已登录 · ${snap.accountLabel}` : '正常可用'}
              </Text>
            </View>
          </View>
        </ScrollView>
      </BottomSheet>
    </>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    container: {
      position: 'absolute',
      right: 14,
      top: -(PET_SIZE + 8),
      zIndex: 35,
      alignItems: 'flex-end',
    },
    pillAnchor: {
      position: 'absolute',
      right: 14,
      top: -36,
      zIndex: 35,
    },
    miniPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      shadowColor: c.shadow,
      shadowOpacity: 0.1,
      shadowRadius: 4,
      shadowOffset: { width: 0, height: 2 },
      elevation: 4,
    },
    miniPillText: {
      color: c.textDim,
      fontSize: 11,
      fontWeight: '600',
    },
    bubble: {
      position: 'absolute',
      bottom: PET_SIZE + 6,
      right: 0,
      minWidth: 112,
      maxWidth: 184,
      backgroundColor: c.glassStrong,
      borderColor: c.border,
      borderWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.md,
      shadowColor: c.shadow,
      shadowOpacity: 0.1,
      shadowRadius: 4,
      shadowOffset: { width: 0, height: 2 },
      elevation: 4,
    },
    bubbleLeft: {
      right: undefined,
      left: 0,
    },
    bubbleText: {
      color: c.text,
      fontSize: 11.5,
      lineHeight: 16,
      fontWeight: '500',
    },
    petTouch: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    badge: {
      position: 'absolute',
      top: -2,
      right: -2,
      minWidth: 16,
      height: 16,
      borderRadius: 8,
      backgroundColor: c.danger,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 3,
    },
    badgeText: {
      color: '#FFFFFF',
      fontSize: 9.5,
      fontWeight: 'bold',
    },
    toolPropBadge: {
      position: 'absolute',
      bottom: -2,
      left: -4,
      minWidth: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 3,
      elevation: 3,
    },
    toolPropText: {
      fontSize: 10,
      lineHeight: 13,
    },
    sleepBadge: {
      position: 'absolute',
      top: -4,
      right: -6,
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    sleepBadgeText: {
      color: c.textDim,
      fontSize: 9,
      fontWeight: '700',
    },
    quickBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(15, 17, 21, 0.22)',
      justifyContent: 'flex-end',
      alignItems: 'center',
      paddingBottom: 112,
      paddingHorizontal: space.lg,
    },
    quickCard: {
      width: '100%',
      maxWidth: 320,
      backgroundColor: c.bgElevated,
      borderRadius: radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: space.md,
      gap: space.sm,
      shadowColor: c.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    quickTitle: {
      color: c.textDim,
      fontSize: 11.5,
      fontWeight: '600',
      textAlign: 'center',
    },
    quickGrid: {
      flexDirection: 'row',
      gap: 8,
    },
    quickBtn: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingVertical: 10,
      paddingHorizontal: 4,
      borderRadius: radius.md,
      backgroundColor: c.glassStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    quickBtnGlyph: {
      fontSize: 17,
    },
    quickBtnLabel: {
      color: c.text,
      fontSize: 11,
      fontWeight: '600',
    },
    hudSheet: {
      backgroundColor: c.bg,
      maxHeight: '78%',
      gap: 12,
    },
    hudHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    hudTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      flex: 1,
    },
    hudName: {
      color: c.text,
      fontSize: 15,
      fontWeight: '700',
    },
    hudStatus: {
      color: c.textDim,
      fontSize: 11.5,
      lineHeight: 16,
      marginTop: 2,
    },
    hudClose: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modeSection: {
      gap: 6,
    },
    modeTitle: {
      color: c.textDim,
      fontSize: 11.5,
      fontWeight: '600',
    },
    roleSwitchRow: {
      flexDirection: 'row',
      backgroundColor: c.bgElevated,
      borderRadius: radius.pill,
      padding: 3,
      gap: 4,
    },
    roleBtn: {
      flex: 1,
      paddingVertical: 6,
      borderRadius: radius.pill,
      alignItems: 'center',
    },
    roleBtnActive: {
      backgroundColor: c.blueSoft,
    },
    roleBtnText: {
      color: c.textDim,
      fontSize: 12,
      fontWeight: '500',
    },
    roleBtnTextActive: {
      color: c.blue,
      fontWeight: '600',
    },
    overlaySettingCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: c.bgElevated,
      padding: 12,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      gap: 10,
    },
    overlayInfo: {
      flex: 1,
      gap: 2,
    },
    overlayTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    overlaySub: {
      color: c.textDim,
      fontSize: 11,
      lineHeight: 15,
    },
    taskList: {
      maxHeight: 210,
    },
    sectionTitle: {
      color: c.textDim,
      fontSize: 12,
      fontWeight: '600',
      marginBottom: 8,
    },
    emptyTasks: {
      color: c.textFaint,
      fontSize: 12,
      paddingVertical: 12,
      textAlign: 'center',
    },
    taskRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: c.glassStrong,
      padding: 10,
      borderRadius: radius.md,
      marginBottom: 6,
    },
    taskInfo: {
      flex: 1,
      gap: 2,
      marginRight: 8,
    },
    taskTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: '600',
    },
    taskSub: {
      color: c.textDim,
      fontSize: 11,
    },
    taskJumpBtn: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.xs,
      backgroundColor: c.blueSoft,
    },
    taskJumpText: {
      color: c.blue,
      fontSize: 11,
      fontWeight: '600',
    },
    usageCard: {
      marginTop: 10,
      padding: 12,
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      gap: 6,
    },
    usageRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    usageLabel: {
      color: c.textDim,
      fontSize: 12,
    },
    usageVal: {
      color: c.text,
      fontSize: 12,
      fontWeight: '500',
    },
  });
