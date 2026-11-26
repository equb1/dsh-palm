import type { Approval, Block, Turn } from '../protocol';

/**
 * 后台保活 / $events 重连重放场景下，同一个提问或审批可能会先后携带不同 id
 * （例如 callId 与 eventId，或重连重放后的新 eventId）。
 * 这里提供语义等价判定、通知去重键与时间线原地更新工具，杜绝重复卡片与重复通知。
 */

export function approvalSemanticKey(approval: Approval): string {
  const kind = approval.kind ?? 'approval';
  const qid = approval.questionId?.trim();
  if (kind === 'question' && qid) {
    return `${approval.sessionId}:q:${qid}`;
  }
  const title = approval.title.trim();
  const summary = approval.summary.trim();
  if (title || summary) {
    return `${approval.sessionId}:${kind}:${title}|${summary}`;
  }
  return `${approval.sessionId}:${kind}:${approval.id}`;
}

export function approvalStableTag(approval: Approval): string {
  const callId = approval.callId?.trim();
  if (callId) return `call:${callId}`;
  return approvalSemanticKey(approval);
}

export function approvalNotifyKeys(approval: Approval): string[] {
  const keys = [approval.id];
  const callId = approval.callId?.trim();
  if (callId) keys.push(`call:${callId}`);
  keys.push(`sem:${approvalSemanticKey(approval)}`);
  return keys;
}

export function isSameApproval(a: Approval, b: Approval): boolean {
  if (a.id === b.id) return true;
  if (a.callId && b.callId && a.callId === b.callId) return true;
  if ((a.callId && a.callId === b.id) || (b.callId && b.callId === a.id)) return true;
  if (a.sessionId !== b.sessionId) return false;
  if ((a.kind ?? 'approval') !== (b.kind ?? 'approval')) return false;
  // 已决历史卡片不再与后续新提问合并
  if (a.resolution || b.resolution) return false;
  if (a.kind === 'question') {
    const qA = a.questionId?.trim();
    const qB = b.questionId?.trim();
    if (qA && qB && qA === qB) return true;
  }
  const titleA = a.title.trim();
  const titleB = b.title.trim();
  const summaryA = a.summary.trim();
  const summaryB = b.summary.trim();
  return titleA === titleB && summaryA === summaryB && (titleA.length > 0 || summaryA.length > 0);
}

function blockMatchesApproval(block: Block, approval: Approval): boolean {
  if (block.kind !== 'approval') return false;
  if (block.approvalId === approval.id) return true;
  if (approval.callId && block.approvalId === approval.callId) return true;
  if (block.snapshot && isSameApproval(block.snapshot, approval)) return true;
  return false;
}

/**
 * 更新 approvals 字典：若已存在同一语义的未决审批/提问（旧 id 或 callId），先清理旧键再写入新键。
 */
export function upsertApprovalMap(
  prev: Record<string, Approval>,
  incoming: Approval,
): Record<string, Approval> {
  const next: Record<string, Approval> = {};
  for (const [id, existing] of Object.entries(prev)) {
    if (id === incoming.id) continue;
    if (isSameApproval(existing, incoming)) continue;
    next[id] = existing;
  }
  next[incoming.id] = incoming;
  return next;
}

/**
 * 往时间线写入/原地刷新审批卡片块：
 * - 若已有匹配块（同 id、同 callId 或同语义未决提问），原地升级为最新 approvalId 与 snapshot，
 *   并清理同回合里可能残留的重复未决块；
 * - 否则追加到最后一个助手回合（若无则新建助手回合）。
 */
export function upsertApprovalBlockInTurns(turns: Turn[], approval: Approval): Turn[] {
  const nextTurns = turns.slice();
  // 先全量查找是否已经存在同语义块（不限于最后一条，防止多回合或恢复态重复插卡）
  for (let i = nextTurns.length - 1; i >= 0; i -= 1) {
    const t = nextTurns[i]!;
    if (t.role !== 'assistant') continue;
    const matchIdx = t.blocks.findIndex((b) => blockMatchesApproval(b, approval));
    if (matchIdx >= 0) {
      let updatedFirst = false;
      const nextBlocks: Block[] = [];
      for (const b of t.blocks) {
        if (blockMatchesApproval(b, approval)) {
          if (!updatedFirst) {
            updatedFirst = true;
            nextBlocks.push({
              ...b,
              kind: 'approval',
              approvalId: approval.id,
              snapshot: approval,
            });
          }
          continue;
        }
        nextBlocks.push(b);
      }
      nextTurns[i] = { ...t, blocks: nextBlocks };
      return nextTurns;
    }
  }

  const block: Block = {
    kind: 'approval',
    id: 'ap-' + approval.id,
    approvalId: approval.id,
    snapshot: approval,
  };
  for (let i = nextTurns.length - 1; i >= 0; i -= 1) {
    const t = nextTurns[i]!;
    if (t.role !== 'assistant') continue;
    nextTurns[i] = { ...t, blocks: [...t.blocks, block] };
    return nextTurns;
  }

  nextTurns.push({
    id: 'turn-ap-' + approval.id,
    role: 'assistant',
    createdAt: Date.now(),
    status: 'streaming',
    blocks: [block],
  });
  return nextTurns;
}

/**
 * 清理单个回合内重复出现的未决审批/提问块（保留最新一条，避免前后台恢复叠出两张卡）。
 */
export function dedupeTurnApprovalBlocks(turns: Turn[]): Turn[] {
  let anyChanged = false;
  const out = turns.map((turn) => {
    if (turn.role !== 'assistant' || turn.blocks.length < 2) return turn;
    const kept: Block[] = [];
    let turnChanged = false;
    for (const block of turn.blocks) {
      if (block.kind !== 'approval' || !block.snapshot || block.snapshot.resolution) {
        kept.push(block);
        continue;
      }
      const dupIdx = kept.findIndex(
        (prev) =>
          prev.kind === 'approval' &&
          prev.snapshot &&
          !prev.snapshot.resolution &&
          isSameApproval(prev.snapshot, block.snapshot!),
      );
      if (dupIdx >= 0) {
        // 用后者（通常为最新 eventId）原地替换前者
        kept[dupIdx] = block;
        turnChanged = true;
      } else {
        kept.push(block);
      }
    }
    if (!turnChanged) return turn;
    anyChanged = true;
    return { ...turn, blocks: kept };
  });
  return anyChanged ? out : turns;
}
