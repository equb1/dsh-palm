/**
 * 续聊发送后的平滑滚动、新消息柔和入场与长会话尾窗切片（纯逻辑，便于单测）。
 */

/** 发送触发平滑滚动后，禁止无动画贴底打断的时间窗口（ms） */
export const SMOOTH_SEND_SCROLL_LOCK_MS = 560;

/** 打开会话时默认优先挂载的末尾回合数（保证末条长助手回复首帧完整测量，直接落底） */
export const INITIAL_VISIBLE_TURNS = 16;

/** 点击「查看更早消息」时每次向上展开的回合步长 */
export const LOAD_OLDER_TURNS_STEP = 16;

export interface TurnWindowSlice<T> {
  items: T[];
  startIndex: number;
  hiddenCount: number;
}

/**
 * 尾窗切片（参考 Antigravity / Claude / ChatGPT 非倒置长会话方案）：
 * 打开长会话时仅先挂载末尾 N 轮并配合 `initialNumToRender = items.length`，
 * 彻底消除 FlatList 虚拟化未渲染最后一条长回复导致“停在最后一条用户输入”的问题。
 */
export function sliceRecentTurnsWindow<T>(
  turns: readonly T[],
  visibleCount: number,
): TurnWindowSlice<T> {
  const safeCount = Math.max(INITIAL_VISIBLE_TURNS, Math.floor(visibleCount));
  if (turns.length <= safeCount) {
    return { items: turns as T[], startIndex: 0, hiddenCount: 0 };
  }
  const startIndex = turns.length - safeCount;
  return {
    items: turns.slice(startIndex),
    startIndex,
    hiddenCount: startIndex,
  };
}

/**
 * 当前是否正处于发送后的平滑滚动窗口内：
 * 若为 true，则 `handleContentSizeChange` / `handleListLayout` 等自动贴底调用
 * 应避免执行 `animated: false` 的硬跳，防止打断平滑滑动动画。
 */
export function shouldDeferHardScroll(now: number, smoothScrollUntil: number): boolean {
  return smoothScrollUntil > 0 && now < smoothScrollUntil;
}

/**
 * 判断某个回合是否应该播放“新消息轻柔入场”动画：
 * - 只有会话已完成首屏加载定位后，新追加的回合才播放入场动画；
 * - 历史回合（打开会话时已存在的 turnId）绝不播放，避免列表加载或复用闪烁。
 */
export function shouldAnimateTurnEntrance(
  turnId: string,
  initialTurnIds: ReadonlySet<string>,
  sessionReady: boolean,
): boolean {
  if (!sessionReady || !turnId) return false;
  return !initialTurnIds.has(turnId);
}

export interface SendScrollPlan {
  shouldPreJump: boolean;
  preJumpOffset: number | null;
  finalOffset: number;
}

/**
 * 向上翻阅历史后点击发送/回底的平滑滚动策略：
 * - 若距底部超过 2 屏（长会话翻阅较深），直接从高处 animated 滚过十余个重型 Markdown/代码块
 *   会导致 Android OverScroller 与主线程光栅化剧烈掉帧；先无感跃迁到距底 0.85 屏处，
 *   下一帧再执行一次顺滑 1 屏匀速落地，既保留「滑到底部」的连贯感又彻底零卡顿；
 * - 距离在 2 屏内直接单次平滑滚到底，绝不连发两次相互打断的滚动动画。
 */
export function computeSendScrollPlan(params: {
  distance: number;
  viewportHeight: number;
  contentHeight: number;
}): SendScrollPlan {
  const viewport = Math.max(0, params.viewportHeight);
  const content = Math.max(0, params.contentHeight);
  const finalOffset = Math.max(0, content - viewport);
  if (viewport > 0 && params.distance > viewport * 2) {
    const preJumpOffset = Math.max(0, finalOffset - Math.round(viewport * 0.85));
    return {
      shouldPreJump: preJumpOffset < finalOffset - 24,
      preJumpOffset,
      finalOffset,
    };
  }
  return {
    shouldPreJump: false,
    preJumpOffset: null,
    finalOffset,
  };
}

/**
 * 程序触发滚底期间（如发送后滚底、点击回底胶囊）不把回底按钮闪回 true，
 * 避免滚底中途触发整页重渲染导致掉帧卡顿。
 */
export function shouldUpdateJumpIndicator(
  nextJump: boolean,
  now: number,
  programmaticUntil: number,
): boolean {
  if (nextJump && now < programmaticUntil) return false;
  return true;
}
