import {
  isPlanExecutionPromptText,
  isPlanReviewApprovalApproved,
  isPlanTurnApprovedMetaOrText,
  isPlanTurnKeptMeta,
  isPlanTurnMetaOrText,
  type PlanTurnLifecycle,
  type PlanTurnLike,
  type ResolvePlanTurnOptions,
} from './planMode';

export interface ChatTurnMeta {
  previousUserTurnId?: string;
  previousUserText?: string;
  planState: PlanTurnLifecycle | null;
  hasApprovalOrTool: boolean;
  /** 该回合内是否已经包含原生 plan-review 方案卡（绝不叠加旧版 PlanCard） */
  hasNativePlanReview?: boolean;
  /** 该回合是否属于「已批准计划之后的执行回合」（用于零额外轮次呈现执行完成报告） */
  isPlanExecutionTurn?: boolean;
}

export interface ChatTimelineMeta {
  byIndex: ChatTurnMeta[];
  lastAssistantIndex: number;
  latestPendingPlanTurnId: string | null;
}

function extractPlainText(turn: PlanTurnLike | undefined): string {
  if (!turn) return '';
  if (typeof turn.text === 'string' && turn.text.length > 0) return turn.text;
  if (!Array.isArray(turn.blocks)) return '';
  let out = '';
  for (let i = 0; i < turn.blocks.length; i += 1) {
    const b = turn.blocks[i];
    if (b?.kind === 'text' && typeof b.text === 'string') {
      out += b.text;
    }
  }
  return out.trim();
}

/**
 * 单次 O(N) 前后两趟扫描预计算整条会话的邻接用户消息、工具/审批标识与 /plan 生命周期状态，
 * 避免 FlatList renderTurn 对每个可见回合做 O(N) 回溯导致长会话渲染复杂度退化为 O(N²)。
 */
export function buildChatTimelineMeta(
  turns: readonly PlanTurnLike[],
  options?: ResolvePlanTurnOptions,
): ChatTimelineMeta {
  const count = turns.length;
  const byIndex: ChatTurnMeta[] = new Array(count);
  let lastUserId: string | undefined;
  let lastUserText: string | undefined;
  let lastAssistantIndex = -1;

  for (let i = 0; i < count; i += 1) {
    const turn = turns[i];
    if (!turn) {
      byIndex[i] = { planState: null, hasApprovalOrTool: false };
      continue;
    }
    if (turn.role === 'user') {
      lastUserId = turn.id;
      lastUserText = extractPlainText(turn);
      byIndex[i] = { planState: null, hasApprovalOrTool: false };
      continue;
    }
    if (turn.role === 'assistant') {
      lastAssistantIndex = i;
    }
    let hasApprovalOrTool = false;
    let hasNativePlanReview = false;
    let hasApprovedNativePlanReview = false;
    if (Array.isArray(turn.blocks)) {
      for (let bIdx = 0; bIdx < turn.blocks.length; bIdx += 1) {
        const blk = turn.blocks[bIdx];
        const kind = blk?.kind;
        if (kind === 'approval' || kind === 'tool') {
          hasApprovalOrTool = true;
        }
        if (kind === 'approval' && blk?.snapshot?.intent?.kind === 'plan-review') {
          hasNativePlanReview = true;
        }
        if (kind === 'approval' && isPlanReviewApprovalApproved(blk?.snapshot)) {
          hasApprovedNativePlanReview = true;
        }
      }
    }
    const isPlanExecutionTurn =
      turn.role === 'assistant' &&
      (hasApprovedNativePlanReview || isPlanExecutionPromptText(lastUserText));
    byIndex[i] = {
      ...(lastUserId ? { previousUserTurnId: lastUserId } : {}),
      ...(lastUserText !== undefined ? { previousUserText: lastUserText } : {}),
      planState: null,
      hasApprovalOrTool,
      ...(hasNativePlanReview ? { hasNativePlanReview: true } : {}),
      ...(isPlanExecutionTurn ? { isPlanExecutionTurn: true } : {}),
    };
  }

  let nextUserText: string | undefined;
  let hasLaterPlan = false;
  let latestPendingPlanTurnId: string | null = null;

  for (let i = count - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (!turn) continue;
    if (turn.role === 'user') {
      nextUserText = extractPlainText(turn);
      continue;
    }
    if (turn.role !== 'assistant') continue;

    const entry = byIndex[i]!;
    // 原生 plan-review 方案卡由块本身承载状态与操作，绝不再套一层旧版 PlanCard
    if (entry.hasNativePlanReview) continue;
    const isPlan =
      Boolean(options?.planTurnIds?.[turn.id]) ||
      isPlanTurnMetaOrText(turn, entry.previousUserText);
    if (!isPlan) continue;

    let planState: PlanTurnLifecycle;
    if (turn.streaming || turn.status === 'streaming') {
      planState = 'streaming';
    } else if (
      !turn.meta?.planSuperseded &&
      (Boolean(options?.approvedPlanTurnIds?.[turn.id]) ||
        isPlanTurnApprovedMetaOrText(turn, nextUserText))
    ) {
      planState = 'approved';
    } else if (turn.meta?.planSuperseded === true || hasLaterPlan) {
      planState = 'superseded';
    } else if (Boolean(options?.keptPlanTurnIds?.[turn.id]) || isPlanTurnKeptMeta(turn)) {
      planState = 'kept';
    } else {
      planState = 'pending';
      if (latestPendingPlanTurnId === null) {
        latestPendingPlanTurnId = turn.id;
      }
    }

    entry.planState = planState;
    entry.isPlanExecutionTurn = undefined;
    hasLaterPlan = true;
  }

  return { byIndex, lastAssistantIndex, latestPendingPlanTurnId };
}
