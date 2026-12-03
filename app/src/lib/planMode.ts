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
import type { Approval, Block, PermissionOption, SessionSummary } from '../protocol';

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
  '【计划模式】这一轮只输出结构化计划或评估清单，不要调用任何工具，也不要假装已经执行。若用户要求影响评估、测试或回滚清单等纯分析交付物，直接输出完整清单即可。';

export const PLAN_REVISE_INSTRUCTION =
  '【计划模式 · 修订】用户正在补充或修改前文计划（非执行指令）。请整合最新意见输出更新后的完整计划或评估清单，仍不要动手执行。';

export const PLAN_LEGACY_EXECUTE_PROMPT = '请按上述计划开始执行。';

export const PLAN_EXECUTE_PROMPT =
  '【已批准最终计划】请立即按最新一版计划调用工具落实，禁止再输出或重述新计划。全部完成并验证后，请在最终回复中按「变更内容 / 验证结果 / 注意事项」给出简明执行总结。';

export const PLAN_EXECUTE_SYSTEM_HINT =
  '【执行阶段】用户已批准最终执行计划。如果前文有多轮修改意见或历史草稿，请严格仅以最新一版计划为准，立即调用需要的工具逐步落实，严禁再输出新版计划或再次请求执行确认；完成后在末尾简明汇报改动、验证结果与注意事项。';

export function isPlanExecutionPromptText(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return false;
  return (
    trimmed.startsWith(PLAN_EXECUTE_PROMPT) ||
    trimmed.startsWith('【已批准最终计划】') ||
    trimmed.startsWith(PLAN_LEGACY_EXECUTE_PROMPT)
  );
}

/**
 * 识别用户在计划待确认阶段输入的「明确执行口令」（高精准、防误触）：
 * 仅匹配明确要求立即执行方案的短指令，绝不把「可以 / 好 / 你考量考量 / 把回滚补进去」误判为执行。
 */
const EXPLICIT_PLAN_EXECUTION_RE =
  /^(?:批准并开始执行|批准并执行|批准执行|同意并执行|按(?:上述|最新|这个|该)?(?:计划|方案)(?:开始)?执行|开始按(?:计划|方案)执行|开始执行(?:吧|计划|方案)?|执行(?:这个|该|最新)?(?:计划|方案)|proceed(?:\s+with\s+(?:the\s+)?plan)?|approve(?:\s+and\s+execute)?)[！!。.\s]*$/i;

export function isExplicitPlanExecutionCommand(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (!trimmed || trimmed.length > 36) return false;
  return EXPLICIT_PLAN_EXECUTION_RE.test(trimmed);
}

export function buildPlanPrompt(text: string, options?: { revise?: boolean }): string {
  const prefix = options?.revise ? PLAN_REVISE_INSTRUCTION : PLAN_PROMPT_INSTRUCTION;
  const trimmed = text.trim();
  if (!trimmed) return prefix;
  if (trimmed.startsWith(PLAN_PROMPT_INSTRUCTION) || trimmed.startsWith(PLAN_REVISE_INSTRUCTION)) {
    return trimmed;
  }
  return `${prefix}\n\n${trimmed}`;
}

export function stripPlanPromptPrefix(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith(PLAN_REVISE_INSTRUCTION)) {
    return trimmed.slice(PLAN_REVISE_INSTRUCTION.length).trimStart();
  }
  if (trimmed.startsWith(PLAN_PROMPT_INSTRUCTION)) {
    return trimmed.slice(PLAN_PROMPT_INSTRUCTION.length).trimStart();
  }
  // 兼容旧版或简短前缀
  if (trimmed.startsWith('【计划模式')) {
    const nl = trimmed.indexOf('\n');
    if (nl >= 0) return trimmed.slice(nl).trimStart();
  }
  return text;
}

const pendingPlanSessions = new Set<string>();
const recordedPlanTurns = new Set<string>();
const approvedPlanTurns = new Set<string>();
const keptPlanTurns = new Set<string>();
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
  if (turnId) {
    keptPlanTurns.delete(turnId);
    approvedPlanTurns.add(turnId);
  }
}

export function markPlanTurnKeptId(turnId: string | null | undefined): void {
  if (turnId) keptPlanTurns.add(turnId);
}

export function isPlanTurnMetaOrText(
  turn: { id: string; meta?: { plan?: boolean } },
  previousUserText?: string,
): boolean {
  if (turn.meta?.plan === true) return true;
  if (recordedPlanTurns.has(turn.id)) return true;
  const trimmed = previousUserText?.trimStart() ?? '';
  return trimmed.startsWith('【计划模式】') || trimmed.startsWith('【计划模式 · 修订】');
}

export function isPlanTurnApprovedMetaOrText(
  turn: { id: string; meta?: { planApproved?: boolean } },
  nextUserText?: string,
): boolean {
  if (turn.meta?.planApproved === true) return true;
  if (approvedPlanTurns.has(turn.id)) return true;
  return isPlanExecutionPromptText(nextUserText);
}

export function isPlanTurnKeptMeta(turn: { id: string; meta?: { planKept?: boolean } }): boolean {
  if (turn.meta?.planKept === true) return true;
  return keptPlanTurns.has(turn.id);
}

export const PLAN_KEPT_RESOLUTION_MARKER = 'plan_kept';

export function isPlanReviewApprovalApproved(approval: Approval | undefined | null): boolean {
  if (!approval || approval.intent?.kind !== 'plan-review' || !approval.resolution) return false;
  if (approval.resolution.decision !== 'approve') return false;
  const selected = approval.resolution.selected ?? [];
  if (selected.includes('Keep planning')) return false;
  const approveLabel = approval.intent.approve || 'Approve';
  return selected.length === 0 || selected.includes(approveLabel);
}

export function isPlanReviewApprovalKept(approval: Approval | undefined | null): boolean {
  if (!approval || approval.intent?.kind !== 'plan-review' || !approval.resolution) return false;
  return approval.resolution.custom === PLAN_KEPT_RESOLUTION_MARKER;
}

export function findPendingPlanReviewApproval(
  approvals: Record<string, Approval>,
  sessionId?: string | null,
): Approval | null {
  for (const approval of Object.values(approvals)) {
    if (approval.resolution) continue;
    if (sessionId && approval.sessionId && approval.sessionId !== sessionId) continue;
    if (approval.intent?.kind === 'plan-review') return approval;
  }
  return null;
}

/**
 * 判断当前会话是否「仅因原生 plan-review 等待确认」而停在 waiting_approval（无其他阻塞工具/提问审批）。
 * 为 true 时前端可将输入栏视为非阻塞态，允许用户直接发消息续改计划或点「仅保留方案」瞬间解阻。
 */
export function isWaitingOnlyForPlanReview(
  status: SessionSummary['status'] | string | undefined,
  approvals: Record<string, Approval>,
  sessionId?: string | null,
): boolean {
  if (status !== 'waiting_approval') return false;
  let hasPlanReview = false;
  for (const approval of Object.values(approvals)) {
    if (approval.resolution) continue;
    if (sessionId && approval.sessionId && approval.sessionId !== sessionId) continue;
    if (approval.intent?.kind === 'plan-review') {
      hasPlanReview = true;
    } else {
      return false;
    }
  }
  return hasPlanReview;
}

export type PlanTurnLifecycle = 'streaming' | 'superseded' | 'approved' | 'kept' | 'pending';

export interface PlanTurnLike {
  id: string;
  role: string;
  text?: string;
  blocks?: ReadonlyArray<{
    kind: string;
    text?: string;
    name?: string;
    summary?: string;
    snapshot?: Approval;
    input?: Record<string, unknown>;
    detail?: unknown;
  }>;
  status?: string;
  streaming?: boolean;
  meta?: {
    plan?: boolean;
    planApproved?: boolean;
    planKept?: boolean;
    planSuperseded?: boolean;
  };
}

export interface ResolvePlanTurnOptions {
  planTurnIds?: Record<string, boolean>;
  approvedPlanTurnIds?: Record<string, boolean>;
  keptPlanTurnIds?: Record<string, boolean>;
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

  if (Boolean(options?.keptPlanTurnIds?.[turn.id]) || isPlanTurnKeptMeta(turn)) {
    return 'kept';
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

export interface ExecutionWalkthroughSummary {
  /** 执行阶段最终总结正文（Markdown） */
  text: string;
  /** 本次执行阶段调用的工具次数 */
  toolCount: number;
  /** 自动识别出的涉及文件列表（去重，展示前几项） */
  touchedFiles: string[];
  /** 正文行数 */
  lineCount: number;
}

const FILE_TOOL_RE = /(?:write|edit|patch|create|delete|remove|apply|save|str_replace|file)/i;

function extractPathFromToolBlock(block: NonNullable<PlanTurnLike['blocks']>[number]): string[] {
  const out: string[] = [];
  const input = block.input;
  if (input && typeof input === 'object') {
    for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename', 'TargetFile']) {
      const value = input[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        out.push(value.trim());
      }
    }
  }
  const detail = block.detail;
  if (detail && typeof detail === 'object') {
    const rec = detail as Record<string, unknown>;
    if (typeof rec.path === 'string' && rec.path.trim()) out.push(rec.path.trim());
    if (typeof rec.filePath === 'string' && rec.filePath.trim()) out.push(rec.filePath.trim());
    if (Array.isArray(rec.files)) {
      for (const f of rec.files) {
        if (f && typeof f === 'object' && typeof (f as Record<string, unknown>).path === 'string') {
          const p = String((f as Record<string, unknown>).path).trim();
          if (p) out.push(p);
        }
      }
    }
  }
  if (out.length === 0 && typeof block.summary === 'string' && block.name && FILE_TOOL_RE.test(block.name)) {
    const match = block.summary.match(/([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})/);
    if (match?.[1]) out.push(match[1]);
  }
  return out;
}

/**
 * 零额外轮次提炼「执行完成报告（Walkthrough）」：
 * - 若回合内含已批准的原生 `plan-review` 审批卡，仅统计审批卡**之后**的工具与总结文本；
 * - 设有静默降噪门槛：至少调用过 1 次工具，或输出 ≥ 140 字的结构化多行总结，避免简短回复套大卡。
 */
export function summarizeExecutionWalkthrough(
  turn: PlanTurnLike | { blocks?: ReadonlyArray<Block>; status?: string; streaming?: boolean } | undefined,
): ExecutionWalkthroughSummary | null {
  if (!turn || turn.streaming || turn.status === 'streaming') return null;
  const blocks = (turn.blocks ?? []) as NonNullable<PlanTurnLike['blocks']>;
  if (blocks.length === 0) return null;

  let startIdx = 0;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    if (b?.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review') {
      if (!isPlanReviewApprovalApproved(b.snapshot)) return null;
      startIdx = i + 1;
      break;
    }
  }

  let toolCount = 0;
  const fileSet = new Set<string>();
  const textParts: string[] = [];
  for (let i = startIdx; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (!b) continue;
    if (b.kind === 'tool') {
      toolCount += 1;
      for (const p of extractPathFromToolBlock(b)) {
        const clean = p.trim();
        if (clean) fileSet.add(clean);
      }
    } else if (b.kind === 'text' && typeof b.text === 'string' && b.text.trim().length > 0) {
      textParts.push(b.text.trim());
    }
  }

  const text = textParts.join('\n\n').trim();
  if (!text) return null;
  const nonEmptyLines = text.split('\n').filter((line) => line.trim().length > 0);
  const looksStructured =
    text.length >= 140 && (nonEmptyLines.length >= 4 || /^#{1,3}\s|^[-*•]\s|^\d+\.\s/m.test(text));

  if (toolCount < 1 && !looksStructured) return null;
  return {
    text,
    toolCount,
    touchedFiles: Array.from(fileSet),
    lineCount: nonEmptyLines.length,
  };
}
