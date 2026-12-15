/**
 * 运行中插话（sessions.steer）的本地乐观回合。
 *
 * 纯函数，只在 JS 侧用：宿主不认识 `meta.pending/steer/queued`，
 * 快照里没有这些字段时会被自然丢弃；权威 user turn 到达后由这里原子替换。
 *
 * 匹配规则：**同一轮里的文本 + 邻近位置**。
 * - 只匹配 `meta.pending && meta.steer` 的本地 user 回合；
 * - 文本按空白折叠后完全相等才算命中（不做前缀/模糊匹配，避免吞掉不同插话）；
 * - 同文本多次插话按提交顺序（FIFO）替换：先提交的先被权威回合认领；
 * - 权威回合乱序到达也按文本找自己的那一条，不会动别的插话。
 */
import type { Turn } from '../protocol';
import { parseUserBubbleAttachments } from './attachments/userBubbleAttachments';

/** 把 user 回合里的正文块拼起来 */
export function userTurnText(turn: Turn): string {
  return turn.blocks
    .map((block) => (block.kind === 'text' ? block.text : ''))
    .join('')
    .trim();
}

/** 空白折叠，只用于比较，不改动展示文本 */
export function normalizeUserText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isPendingSteerTurn(turn: Turn): boolean {
  return turn.role === 'user' && turn.meta?.pending === true && turn.meta.steer === true;
}

export function hasPendingSteers(turns: Turn[]): boolean {
  return turns.some(isPendingSteerTurn);
}

/**
 * 找到权威 user turn 应该替换的本地乐观回合索引；-1 表示没有。
 *
 * pending 回合只会存在于当前 run 里，run.finished/stop 会清掉；
 * 因此这里按文本从头找（FIFO）即可，不需要猜“上一轮遗留”。
 */
export function findPendingSteerIndex(turns: Turn[], authoritativeText: string): number {
  const target = normalizeUserText(authoritativeText);
  if (!target) return -1;
  // 1. 优先精确全文匹配（FIFO）
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]!;
    if (!isPendingSteerTurn(turn)) continue;
    if (normalizeUserText(userTurnText(turn)) !== target) continue;
    return i;
  }
  // 2. 兼容带附件/图片插话：权威回合前部带有 `[附件]\n- /workspace/uploads/...`，而乐观气泡可能只含纯正文或附件预览
  const authParsed = parseUserBubbleAttachments(authoritativeText);
  if (authParsed.attachments.length > 0) {
    const authBody = normalizeUserText(authParsed.bodyText);
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i]!;
      if (!isPendingSteerTurn(turn)) continue;
      const optParsed = parseUserBubbleAttachments(userTurnText(turn));
      const optBody = normalizeUserText(optParsed.bodyText);
      if (authBody && optBody === authBody) return i;
      if (!authBody && (!optBody || optParsed.attachments.length > 0)) return i;
    }
  }
  return -1;
}

/**
 * 权威 user turn 到达：在原位置替换本地乐观回合。
 *
 * 如果同一个权威回合已经被快照/事件加进时间线，则只移除乐观回合，
 * 不重复追加；两种情况最终都只保留一条用户消息。
 */
export function replacePendingSteerTurn(turns: Turn[], authoritative: Turn): Turn[] {
  const index = findPendingSteerIndex(turns, userTurnText(authoritative));
  if (index < 0) return turns;
  const prev = turns[index]!;
  const resolved: Turn =
    prev.meta?.queued === true
      ? { ...authoritative, meta: { ...authoritative.meta, queued: true } }
      : authoritative;
  const existing = turns.findIndex((turn) => turn.id === authoritative.id);
  const next = turns.slice();
  if (existing >= 0 && existing !== index) {
    if (prev.meta?.queued === true) {
      const existingTurn = next[existing]!;
      next[existing] = {
        ...existingTurn,
        meta: { ...existingTurn.meta, queued: true },
      };
    }
    next.splice(index, 1);
    return next;
  }
  next[index] = resolved;
  return next;
}

/** 排队中的下一轮真正开始（或终止）后，清掉用户消息上的「已排队」视觉标 */
export function clearQueuedFlags(turns: Turn[]): Turn[] {
  let changed = false;
  const next = turns.map((turn) => {
    if (turn.meta?.queued !== true) return turn;
    changed = true;
    const { queued: _q, ...restMeta } = turn.meta;
    return {
      ...turn,
      meta: Object.keys(restMeta).length > 0 ? restMeta : undefined,
    };
  });
  return changed ? next : turns;
}

/** steer 失败回退到 sessions.send 排队成功：保留气泡，标成「已排队」 */
export function markPendingSteerQueued(turns: Turn[], id: string): Turn[] {
  let changed = false;
  const next = turns.map((turn) => {
    if (turn.id !== id || !turn.meta?.pending) return turn;
    changed = true;
    return { ...turn, meta: { ...turn.meta, queued: true } };
  });
  return changed ? next : turns;
}

/** steer 失败且排队也失败：移除乐观回合，把正文还给调用方 */
export function removePendingSteer(turns: Turn[], id: string): Turn[] {
  const next = turns.filter((turn) => turn.id !== id);
  return next.length === turns.length ? turns : next;
}

/**
 * run.finished / 快照说会话已经空闲：清掉**还没被宿主接受**的乐观插话，
 * 避免界面永远挂一条「插话中」。
 *
 * 已排队（meta.queued）的回合不算：它已经被 sessions.send 接受，属于下一轮，
 * 要等下一轮 run.started / 权威 user turn 来收口；提前删掉会让自动回轻误判。
 */
export function stripUnconfirmedSteers(turns: Turn[]): Turn[] {
  const removable = (turn: Turn): boolean => isPendingSteerTurn(turn) && turn.meta?.queued !== true;
  if (!turns.some(removable)) return turns;
  return turns.filter((turn) => !removable(turn));
}

/**
 * stop / 断开：用户明确结束或链路没了，所有乐观插话（含已排队）都清掉。
 */
export function stripPendingSteers(turns: Turn[]): Turn[] {
  if (!turns.some(isPendingSteerTurn)) return turns;
  return turns.filter((turn) => !isPendingSteerTurn(turn));
}
