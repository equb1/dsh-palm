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
