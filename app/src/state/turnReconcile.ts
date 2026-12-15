import type { Approval, Block, Turn } from '../protocol';

function sameApprovalSnapshot(a?: Approval, b?: Approval): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.id !== b.id ||
    a.title !== b.title ||
    a.summary !== b.summary ||
    a.command !== b.command ||
    a.resolution?.decision !== b.resolution?.decision ||
    a.resolution?.custom !== b.resolution?.custom
  ) {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export function sameBlockContent(a: Block, b: Block): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id) return false;
  switch (a.kind) {
    case 'text':
    case 'thinking': {
      const other = b as Extract<Block, { kind: typeof a.kind }>;
      return a.text === other.text && Boolean(a.done) === Boolean(other.done);
    }
    case 'tool': {
      const other = b as Extract<Block, { kind: 'tool' }>;
      return (
        a.callId === other.callId &&
        a.name === other.name &&
        a.summary === other.summary &&
        a.state === other.state &&
        a.detail === other.detail &&
        (a.input === other.input || JSON.stringify(a.input) === JSON.stringify(other.input))
      );
    }
    case 'approval': {
      const other = b as Extract<Block, { kind: 'approval' }>;
      return (
        a.approvalId === other.approvalId &&
        sameApprovalSnapshot(a.snapshot, other.snapshot)
      );
    }
    case 'capability': {
      const other = b as Extract<Block, { kind: 'capability' }>;
      return (
        a.tool === other.tool &&
        a.summary === other.summary &&
        a.status === other.status &&
        a.handoffId === other.handoffId &&
        a.command === other.command
      );
    }
    case 'image': {
      const other = b as Extract<Block, { kind: 'image' }>;
      return a.ref === other.ref && a.mime === other.mime;
    }
    default:
      return false;
  }
}

export function sameTurnContent(a: Turn, b: Turn): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.runId !== b.runId ||
    a.role !== b.role ||
    a.status !== b.status ||
    a.blocks.length !== b.blocks.length ||
    a.meta?.plan !== b.meta?.plan ||
    a.meta?.planApproved !== b.meta?.planApproved ||
    a.meta?.durationMs !== b.meta?.durationMs ||
    a.meta?.steps !== b.meta?.steps
  ) {
    return false;
  }
  for (let i = 0; i < a.blocks.length; i += 1) {
    if (!sameBlockContent(a.blocks[i]!, b.blocks[i]!)) return false;
  }
  return true;
}

function planReviewKeys(block: Extract<Block, { kind: 'approval' }>): string[] {
  const keys = new Set<string>();
  if (block.approvalId) keys.add(block.approvalId);
  if (block.snapshot?.id) keys.add(block.snapshot.id);
  if (block.snapshot?.callId) keys.add(block.snapshot.callId);
  if (block.snapshot?.intent?.callId) keys.add(block.snapshot.intent.callId);
  return Array.from(keys);
}

function isPlanReviewApprovalBlock(
  block: Block,
): block is Extract<Block, { kind: 'approval' }> {
  return block.kind === 'approval' && block.snapshot?.intent?.kind === 'plan-review';
}

function firstTextSnippet(turn: Turn): string {
  for (const b of turn.blocks) {
    if (b.kind === 'text' && b.text.trim().length > 0) {
      return b.text.trim().slice(0, 80);
    }
  }
  return '';
}

function preserveStickyPlanArtifacts(prev: Turn, next: Turn): Turn {
  let out = next;

  // 1. 保留旧 turn 上已有的原生 plan-review 方案卡（含已批准 / 已修订快照），
  //    防止 sessions.get 在执行期对账时因服务端快照暂缺或丢失 resolution 把方案卡冲消失。
  const prevPlanBlocks = prev.blocks.filter(isPlanReviewApprovalBlock);
  if (prevPlanBlocks.length > 0) {
    let blocks = out.blocks;
    for (const prevBlk of prevPlanBlocks) {
      const prevKeys = planReviewKeys(prevBlk);
      const matchIdx = blocks.findIndex((candidate) => {
        if (candidate.kind !== 'approval') return false;
        const candKeys = planReviewKeys(candidate);
        return prevKeys.some((k) => candKeys.includes(k));
      });
      if (matchIdx < 0) {
        if (blocks === out.blocks) blocks = out.blocks.slice();
        const prevPos = prev.blocks.indexOf(prevBlk);
        const insertAt = Math.min(blocks.length, Math.max(0, prevPos));
        blocks.splice(insertAt, 0, prevBlk);
      } else {
        const existing = blocks[matchIdx] as Extract<Block, { kind: 'approval' }>;
        const needsIdStability = existing.id !== prevBlk.id;
        const needsSnapshot = !existing.snapshot && Boolean(prevBlk.snapshot);
        const needsDetail = Boolean(prevBlk.snapshot?.detail && !existing.snapshot?.detail);
        const needsResolution =
          Boolean(prevBlk.snapshot?.resolution) && !existing.snapshot?.resolution;
        if (needsIdStability || needsSnapshot || needsDetail || needsResolution) {
          if (blocks === out.blocks) blocks = out.blocks.slice();
          blocks[matchIdx] = {
            ...existing,
            id: prevBlk.id,
            snapshot: existing.snapshot
              ? {
                  ...existing.snapshot,
                  ...(prevBlk.snapshot?.detail && !existing.snapshot.detail
                    ? { detail: prevBlk.snapshot.detail }
                    : {}),
                  ...(prevBlk.snapshot?.resolution
                    ? { resolution: prevBlk.snapshot.resolution }
                    : {}),
                }
              : prevBlk.snapshot,
          };
        }
      }
    }
    if (blocks !== out.blocks) {
      out = { ...out, blocks };
    }
  }

  // 2. 保留兜底方案卡的 meta.plan / planApproved / planSuperseded 标记，防止对账重置丢卡
  if (
    (prev.meta?.plan && !out.meta?.plan) ||
    (prev.meta?.planApproved && !out.meta?.planApproved) ||
    (prev.meta?.planSuperseded && !out.meta?.planSuperseded)
  ) {
    out = {
      ...out,
      meta: {
        ...out.meta,
        ...(prev.meta.plan ? { plan: true } : {}),
        ...(prev.meta.planApproved ? { planApproved: true } : {}),
        ...(prev.meta.planSuperseded ? { planSuperseded: true } : {}),
      },
    };
  }

  return out;
}

/**
 * 异步快照（sessions.get）回来后复用未发生变化的 Turn/Block 对象引用：
 * - 让 `React.memo(TurnView)` 对未改变的历史轮次直接命中引用相等跳过重渲染；
 * - 若整组轮次结构完全一致，直接返回原数组引用，消除详情页骨架屏退场后列表重排微闪；
 * - 保护已渲染的方案卡（原生 plan-review 与兜底 meta.plan）不被对账快照冲掉。
 */
export function reconcileTurns(prevTurns: Turn[], nextTurns: Turn[]): Turn[] {
  if (prevTurns.length === 0 || nextTurns.length === 0) return nextTurns;

  const prevById = new Map<string, Turn>();
  const prevRunCount = new Map<string, number>();
  const nextRunCount = new Map<string, number>();
  for (const t of prevTurns) {
    if (t.role === 'assistant' && t.runId) {
      prevRunCount.set(t.runId, (prevRunCount.get(t.runId) ?? 0) + 1);
    }
  }
  for (const t of nextTurns) {
    if (t.role === 'assistant' && t.runId) {
      nextRunCount.set(t.runId, (nextRunCount.get(t.runId) ?? 0) + 1);
    }
  }
  const prevByRunId = new Map<string, Turn>();
  const prevPlanBySnippet = new Map<string, Turn>();
  const prevPlanByCallKey = new Map<string, Turn>();
  for (const t of prevTurns) {
    prevById.set(t.id, t);
    // 只有同一 runId 在新旧两侧都只对应单个助手回合时才允许按 runId 兜底，
    // 防止插话把同一 run 拆成前后两段助手回合时第二段误复用第一段的对象引用。
    if (
      t.role === 'assistant' &&
      t.runId &&
      prevRunCount.get(t.runId) === 1 &&
      nextRunCount.get(t.runId) === 1 &&
      !prevByRunId.has(t.runId)
    ) {
      prevByRunId.set(t.runId, t);
    }
    if (t.role === 'assistant' && (t.meta?.plan || t.blocks.some(isPlanReviewApprovalBlock))) {
      const snippet = firstTextSnippet(t);
      if (snippet && !prevPlanBySnippet.has(snippet)) {
        prevPlanBySnippet.set(snippet, t);
      }
      for (const blk of t.blocks) {
        if (!isPlanReviewApprovalBlock(blk)) continue;
        for (const key of planReviewKeys(blk)) {
          if (!prevPlanByCallKey.has(key)) prevPlanByCallKey.set(key, t);
        }
      }
    }
  }

  let allSame = prevTurns.length === nextTurns.length;
  const matchedPrevTurns = new Set<Turn>();
  const out = nextTurns.map((rawNext, idx) => {
    let prev =
      prevById.get(rawNext.id) ??
      (rawNext.role === 'assistant' && rawNext.runId ? prevByRunId.get(rawNext.runId) : undefined) ??
      (rawNext.role === 'assistant' ? prevPlanBySnippet.get(firstTextSnippet(rawNext)) : undefined);
    if (!prev && rawNext.role === 'assistant') {
      for (const blk of rawNext.blocks) {
        if (blk.kind !== 'approval') continue;
        for (const key of planReviewKeys(blk)) {
          const hit = prevPlanByCallKey.get(key);
          if (hit) {
            prev = hit;
            break;
          }
        }
        if (prev) break;
      }
    }
    if (prev) matchedPrevTurns.add(prev);
    const next = prev ? preserveStickyPlanArtifacts(prev, rawNext) : rawNext;
    if (prev && sameTurnContent(prev, next)) {
      if (prevTurns[idx] !== prev) allSame = false;
      return prev;
    }
    if (prev && prev.id === next.id && prev.blocks.length === next.blocks.length) {
      let blocksChanged = false;
      const mergedBlocks = next.blocks.map((nb, bIdx) => {
        const pb = prev.blocks[bIdx];
        if (pb && sameBlockContent(pb, nb)) return pb;
        blocksChanged = true;
        return nb;
      });
      if (!blocksChanged) {
        allSame = false;
        return { ...next, blocks: prev.blocks };
      }
      allSame = false;
      return { ...next, blocks: mergedBlocks };
    }
    allSame = false;
    return next;
  });

  // 兜底：若某个旧助手回合（例如临时 turn-ap-* 合成回合）带 plan-review 方案卡但未能通过 id/runId 匹配到 nextTurns，
  // 且 nextTurns 中也不存在同 key 的方案卡，将其挂回对应/末个助手回合，彻底杜绝方案卡因对账凭空消失。
  const existingPlanKeys = new Set<string>();
  for (const t of out) {
    for (const blk of t.blocks) {
      if (blk.kind !== 'approval') continue;
      for (const k of planReviewKeys(blk)) existingPlanKeys.add(k);
    }
  }
  const orphanedPlanBlocks: Array<Extract<Block, { kind: 'approval' }>> = [];
  for (const prev of prevTurns) {
    if (prev.role !== 'assistant' || matchedPrevTurns.has(prev)) continue;
    for (const blk of prev.blocks) {
      if (!isPlanReviewApprovalBlock(blk)) continue;
      const keys = planReviewKeys(blk);
      if (keys.some((k) => existingPlanKeys.has(k))) continue;
      orphanedPlanBlocks.push(blk);
      for (const k of keys) existingPlanKeys.add(k);
    }
  }
  if (orphanedPlanBlocks.length > 0) {
    for (let i = out.length - 1; i >= 0; i -= 1) {
      const target = out[i];
      if (!target || target.role !== 'assistant') continue;
      out[i] = { ...target, blocks: [...orphanedPlanBlocks, ...target.blocks] };
      allSame = false;
      break;
    }
  }

  return allSame ? prevTurns : out;
}
