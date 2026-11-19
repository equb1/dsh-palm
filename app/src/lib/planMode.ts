/**
 * `/plan` 计划模式的权限策略（纯函数）。
 *
 * 轻引擎：`sessions.send` 的 planOnly 已经真正不暴露工具，不需要改权限。
 * 完整引擎：没有 DSH 原生 plan mode，进入时把会话切到只读权限，
 * 让工具在权限层被挡住；退出时恢复进入前的权限。
 *
 * 宿主可能没有 `read-only` 预设（老宿主/远程宿主），这时只能靠 prompt 约束，
 * 必须明确告诉用户，不能假装已经强制只读。
 */
import type { PermissionOption } from '../protocol';

export const PLAN_READONLY_UNAVAILABLE =
  '这个宿主没有只读权限，计划模式只能靠 prompt 约束。';

/** 无法强制只读时的横幅文案 */
export const PLAN_UNENFORCED_LABEL = '计划模式 · 只出计划（仅 prompt 约束，工具未强制禁用）';

export interface PlanModePermissionPlan {
  /** 进入计划模式要应用的权限；null = 保持当前权限 */
  apply: string | null;
  /** 进入前的权限；可能为 null（宿主没报） */
  previous: string | null;
  /** 退出计划模式要恢复的权限；null = 不调用 setPermission */
  restore: string | null;
  /** 只读权限是否真的生效 */
  enforced: boolean;
  /** 无法强制只读时的提示 */
  notice: string | null;
}

/** 识别宿主可能使用的只读别名（value 优先，name 兜底中文名） */
export function isReadOnlyPermission(option: PermissionOption): boolean {
  const value = option.value.trim().toLowerCase();
  if (
    value === 'read-only' ||
    value === 'readonly' ||
    value === 'read_only' ||
    value === 'read' ||
    value === 'ro'
  ) {
    return true;
  }
  if (/(^|[-_])read([-_]|$)/.test(value)) return true;
  return /只读|仅可查看|只读模式/.test(option.name);
}

export function findReadOnlyPermission(
  permissions: PermissionOption[],
): PermissionOption | undefined {
  return permissions.find(isReadOnlyPermission);
}

/**
 * 退出计划模式时恢复什么：
 * 1. 优先恢复进入前的权限；
 * 2. 宿主没报过权限时，退到 workspace-write（而不是危险的全权限）；
 * 3. 一个可写权限都没有就返回 null，保持现状并让调用方提示。
 */
export function resolveRestorePermission(
  permissions: PermissionOption[],
  previous: string | null | undefined,
): string | null {
  const before = previous?.trim();
  if (before) return before;
  const workspaceWrite = permissions.find((option) => option.value === 'workspace-write');
  if (workspaceWrite) return workspaceWrite.value;
  const safe = permissions.find(
    (option) => !isReadOnlyPermission(option) && option.value !== 'danger-full-access',
  );
  if (safe) return safe.value;
  return permissions.find((option) => !isReadOnlyPermission(option))?.value ?? null;
}

/**
 * 按引擎决定是否改权限：
 * - 轻引擎：planOnly 已经真正不暴露工具，返回空计划（不调用 setPermission）；
 * - 完整引擎 / 远程：切只读，退出时恢复。
 */
export function resolvePlanModePermissionForEngine(
  engineKind: 'light' | 'proot' | 'remote' | null,
  permissions: PermissionOption[],
  current: string | null | undefined,
): PlanModePermissionPlan {
  if (engineKind === 'light') {
    return {
      apply: null,
      previous: current?.trim() || null,
      restore: null,
      enforced: true,
      notice: null,
    };
  }
  return resolvePlanModePermission(permissions, current);
}

export function resolvePlanModePermission(
  permissions: PermissionOption[],
  current: string | null | undefined,
): PlanModePermissionPlan {
  const previous = current?.trim() || null;
  const readOnly = findReadOnlyPermission(permissions);
  return {
    apply: readOnly?.value ?? null,
    previous,
    restore: resolveRestorePermission(permissions, previous),
    enforced: Boolean(readOnly),
    notice: readOnly ? null : PLAN_READONLY_UNAVAILABLE,
  };
}

export const PLAN_PROMPT_INSTRUCTION =
  '【计划模式】这一轮只输出可执行计划，不要调用任何工具，也不要假装已经执行。';

export const PLAN_LEGACY_EXECUTE_PROMPT = '请按上述计划开始执行。';

export const PLAN_EXECUTE_PROMPT =
  '【已批准最终计划】请立即按最新一版计划调用工具落实，禁止再输出或重述新计划。';

export const PLAN_EXECUTE_SYSTEM_HINT =
  '【执行阶段】用户已批准最终执行计划。如果前文有多轮修改意见或历史草稿，请严格仅以最新一版计划为准，立即调用需要的工具逐步落实，严禁再输出新版计划或再次请求执行确认。';

export function isPlanExecutionPromptText(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return false;
  return (
    trimmed.startsWith(PLAN_EXECUTE_PROMPT) ||
    trimmed.startsWith(PLAN_LEGACY_EXECUTE_PROMPT)
  );
}

export function buildPlanPrompt(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return PLAN_PROMPT_INSTRUCTION;
  if (trimmed.startsWith(PLAN_PROMPT_INSTRUCTION)) return trimmed;
  return `${PLAN_PROMPT_INSTRUCTION}\n\n${trimmed}`;
}

export function stripPlanPromptPrefix(text: string): string {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(PLAN_PROMPT_INSTRUCTION)) return text;
  return trimmed.slice(PLAN_PROMPT_INSTRUCTION.length).trimStart();
}

const pendingPlanSessions = new Set<string>();
const recordedPlanTurns = new Set<string>();
const approvedPlanTurns = new Set<string>();
let pendingNextStartPlan = false;

export function markNextStartPlan(pending = true): void {
  pendingNextStartPlan = pending;
}

export function consumeNextStartPlan(): boolean {
  if (!pendingNextStartPlan) return false;
  pendingNextStartPlan = false;
  return true;
}

export function markSessionNextTurnPlan(sessionId: string | null | undefined): void {
  if (sessionId) pendingPlanSessions.add(sessionId);
}

export function consumeSessionNextTurnPlan(sessionId: string | null | undefined): boolean {
  if (!sessionId || !pendingPlanSessions.has(sessionId)) return false;
  pendingPlanSessions.delete(sessionId);
  return true;
}

export function clearSessionPlanPending(sessionId: string | null | undefined): void {
  if (sessionId) pendingPlanSessions.delete(sessionId);
}

export function recordPlanTurnId(turnId: string | null | undefined): void {
  if (turnId) recordedPlanTurns.add(turnId);
}

export function markPlanTurnApprovedId(turnId: string | null | undefined): void {
  if (turnId) approvedPlanTurns.add(turnId);
}

export function isPlanTurnMetaOrText(
  turn: { id: string; meta?: { plan?: boolean } },
  previousUserText?: string,
): boolean {
  if (turn.meta?.plan === true) return true;
  if (recordedPlanTurns.has(turn.id)) return true;
  return Boolean(previousUserText?.trimStart().startsWith('【计划模式】'));
}

export function isPlanTurnApprovedMetaOrText(
  turn: { id: string; meta?: { planApproved?: boolean } },
  nextUserText?: string,
): boolean {
  if (turn.meta?.planApproved === true) return true;
  if (approvedPlanTurns.has(turn.id)) return true;
  return isPlanExecutionPromptText(nextUserText);
}

export type PlanTurnLifecycle = 'streaming' | 'superseded' | 'approved' | 'pending';

export interface PlanTurnLike {
  id: string;
  role: string;
  text?: string;
  blocks?: ReadonlyArray<{ kind: string; text?: string }>;
  status?: string;
  streaming?: boolean;
  meta?: {
    plan?: boolean;
    planApproved?: boolean;
    planSuperseded?: boolean;
  };
}

export interface ResolvePlanTurnOptions {
  planTurnIds?: Record<string, boolean>;
  approvedPlanTurnIds?: Record<string, boolean>;
}

function extractTurnPlainText(turn: PlanTurnLike | undefined): string {
  if (!turn) return '';
  if (typeof turn.text === 'string' && turn.text.length > 0) return turn.text;
  if (!Array.isArray(turn.blocks)) return '';
  return turn.blocks
    .map((b) => (b.kind === 'text' && typeof b.text === 'string' ? b.text : ''))
    .join('')
    .trim();
}

function getPrecedingUserText(turns: readonly PlanTurnLike[], index: number): string | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'user') return extractTurnPlainText(turns[i]);
  }
  return undefined;
}

function getNextUserText(turns: readonly PlanTurnLike[], index: number): string | undefined {
  for (let i = index + 1; i < turns.length; i += 1) {
    if (turns[i]?.role === 'user') return extractTurnPlainText(turns[i]);
  }
  return undefined;
}

export function isResolvedPlanTurn(
  turns: readonly PlanTurnLike[],
  index: number,
  options?: ResolvePlanTurnOptions,
): boolean {
  const turn = turns[index];
  if (!turn || turn.role !== 'assistant') return false;
  if (options?.planTurnIds?.[turn.id]) return true;
  return isPlanTurnMetaOrText(turn, getPrecedingUserText(turns, index));
}

export function resolvePlanTurnState(
  turns: readonly PlanTurnLike[],
  index: number,
  options?: ResolvePlanTurnOptions,
): PlanTurnLifecycle | null {
  const turn = turns[index];
  if (!turn || !isResolvedPlanTurn(turns, index, options)) return null;
  if (turn.streaming || turn.status === 'streaming') return 'streaming';

  const nextUserText = getNextUserText(turns, index);
  const approved =
    !turn.meta?.planSuperseded &&
    (Boolean(options?.approvedPlanTurnIds?.[turn.id]) || isPlanTurnApprovedMetaOrText(turn, nextUserText));
  if (approved) return 'approved';

  if (turn.meta?.planSuperseded === true) return 'superseded';

  for (let j = index + 1; j < turns.length; j += 1) {
    if (isResolvedPlanTurn(turns, j, options)) {
      return 'superseded';
    }
  }
  return 'pending';
}

export function findLatestPendingPlanTurnId(
  turns: readonly PlanTurnLike[],
  options?: ResolvePlanTurnOptions,
): string | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn && resolvePlanTurnState(turns, i, options) === 'pending') {
      return turn.id;
    }
  }
  return null;
}
