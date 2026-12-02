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

/**
 * 异步快照（sessions.get）回来后复用未发生变化的 Turn/Block 对象引用：
 * - 让 `React.memo(TurnView)` 对未改变的历史轮次直接命中引用相等跳过重渲染；
 * - 若整组轮次结构完全一致，直接返回原数组引用，消除详情页骨架屏退场后列表重排微闪。
 */
export function reconcileTurns(prevTurns: Turn[], nextTurns: Turn[]): Turn[] {
  if (prevTurns.length === 0 || nextTurns.length === 0) return nextTurns;

  const prevById = new Map<string, Turn>();
  for (const t of prevTurns) {
    prevById.set(t.id, t);
  }

  let allSame = prevTurns.length === nextTurns.length;
  const out = nextTurns.map((next, idx) => {
    const prev = prevById.get(next.id);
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

  return allSame ? prevTurns : out;
}
