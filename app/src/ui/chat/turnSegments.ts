/**
 * 完成/停止/重开态助手回合的时间线分段纯函数（零 RN 依赖，供 TurnView 与单测共用）：
 *
 * - 无 plan-review 方案卡的普通回合：保持原有顶部单一折叠过程区，零改动；
 * - 含 plan-review 方案卡的计划 / 半途执行回合：以方案卡与动作卡为锚点严格按真实时间顺序分段，
 *   将「规划期思考/工具」留在方案卡上方、将「批准后的执行期思考/工具」留在方案卡下方，
 *   彻底避免重开会话展开折叠思考时方案卡被顶到最底部、时间线倒置的问题。
 */
import type { Block } from '../../protocol';
import { isPlanReviewApprovalApproved } from '../../lib/planMode';

export type ToolBlock = Extract<Block, { kind: 'tool' }>;

export type ProcessEntry =
  | { kind: 'block'; block: Block; key: string }
  | { kind: 'tools'; tools: ToolBlock[]; key: string };

export type ProcessSegmentPhase = 'default' | 'planning' | 'execution';

export type CompletedTurnSegment =
  | {
      kind: 'process';
      key: string;
      phase: ProcessSegmentPhase;
      label: string;
      summary: string;
      stepCount: number;
      entries: ProcessEntry[];
    }
  | {
      kind: 'notice';
      key: string;
      block: Block;
    };

export function groupProcessBlocks(blocks: readonly Block[]): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  let run: ToolBlock[] = [];
  const flush = (): void => {
    if (run.length >= 2) {
      entries.push({ kind: 'tools', tools: run, key: `tools-${run[0]?.id ?? ''}` });
    } else if (run.length === 1 && run[0]) {
      entries.push({ kind: 'block', block: run[0], key: run[0].id });
    }
    run = [];
  };
  for (const block of blocks) {
    if (block.kind === 'tool') {
      run.push(block);
      continue;
    }
    flush();
    entries.push({ kind: 'block', block, key: block.id });
  }
  flush();
  return entries;
}

export function summarizeProcessBlocks(blocks: readonly Block[]): string {
  const tools = blocks
    .filter(
      (b): b is ToolBlock =>
        b.kind === 'tool' && b.name !== 'ask_user_question' && b.name !== 'exit_plan_mode',
    )
    .map((b) => b.name.toLowerCase());
  const has = (names: string[]): boolean => tools.some((t) => names.some((n) => t.includes(n)));
  const parts: string[] = [];
  if (has(['bash', 'exec', 'shell', 'command', 'terminal'])) parts.push('执行了命令');
  if (has(['write', 'edit', 'patch', 'apply'])) parts.push('修改了文件');
  if (has(['read', 'glob', 'grep', 'search', 'find', 'ls'])) parts.push('读取了文件');
  if (has(['present', 'deliver', 'share'])) parts.push('交付了文件');
  const thinking = blocks.filter((b) => b.kind === 'thinking').length;
  if (parts.length === 0) {
    if (tools.length > 0) parts.push(`运行了 ${tools.length} 个工具`);
    else if (thinking > 0) parts.push(`思考了 ${thinking} 次`);
  }
  return parts.length > 0 ? `${parts.join('，')}等` : '';
}

function stableNoticeKey(block: Block): string {
  if (block.kind === 'approval' && block.snapshot?.intent?.kind === 'plan-review') {
    const k =
      block.snapshot.intent.callId ||
      block.snapshot.callId ||
      block.approvalId ||
      block.id;
    return `plan-slot-${k}`;
  }
  return block.id;
}

function isProcessBlock(block: Block, qaToolIds: ReadonlySet<string>): boolean {
  return (
    (block.kind === 'thinking' || block.kind === 'tool') &&
    !(block.kind === 'tool' && qaToolIds.has(block.id))
  );
}

function isNoticeBlock(block: Block, qaToolIds: ReadonlySet<string>): boolean {
  return (
    block.kind === 'approval' ||
    block.kind === 'capability' ||
    (block.kind === 'tool' && qaToolIds.has(block.id))
  );
}

export function segmentCompletedTurnBlocks(
  visibleBlocks: readonly Block[],
  qaToolIds: ReadonlySet<string>,
): { segmented: boolean; segments: CompletedTurnSegment[] } {
  const hasPlanReviewAnchor = visibleBlocks.some(
    (b) => b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review',
  );

  if (!hasPlanReviewAnchor) {
    const processBlocks = visibleBlocks.filter((b) => isProcessBlock(b, qaToolIds));
    const noticeBlocks = visibleBlocks.filter((b) => isNoticeBlock(b, qaToolIds));
    const segments: CompletedTurnSegment[] = [];
    if (processBlocks.length > 0) {
      segments.push({
        kind: 'process',
        key: 'process-default',
        phase: 'default',
        label: '思考与工具过程',
        summary: summarizeProcessBlocks(processBlocks),
        stepCount: processBlocks.length,
        entries: groupProcessBlocks(processBlocks),
      });
    }
    for (const b of noticeBlocks) {
      segments.push({ kind: 'notice', key: stableNoticeKey(b), block: b });
    }
    return { segmented: false, segments };
  }

  const segments: CompletedTurnSegment[] = [];
  let pendingProcess: Block[] = [];
  let seenApprovedPlan = false;
  let processSeq = 0;

  const flushProcess = (phase: ProcessSegmentPhase): void => {
    if (pendingProcess.length === 0) return;
    const chunk = pendingProcess;
    pendingProcess = [];
    processSeq += 1;
    segments.push({
      kind: 'process',
      key: `process-${phase}-${processSeq}-${chunk[0]?.id ?? ''}`,
      phase,
      label: phase === 'execution' ? '执行过程' : '规划过程',
      summary: summarizeProcessBlocks(chunk),
      stepCount: chunk.length,
      entries: groupProcessBlocks(chunk),
    });
  };

  for (const b of visibleBlocks) {
    if (isProcessBlock(b, qaToolIds)) {
      pendingProcess.push(b);
      continue;
    }
    if (isNoticeBlock(b, qaToolIds)) {
      flushProcess(seenApprovedPlan ? 'execution' : 'planning');
      segments.push({ kind: 'notice', key: stableNoticeKey(b), block: b });
      if (b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review') {
        if (isPlanReviewApprovalApproved(b.snapshot)) {
          seenApprovedPlan = true;
        }
      }
    }
  }
  flushProcess(seenApprovedPlan ? 'execution' : 'planning');

  return { segmented: true, segments };
}
