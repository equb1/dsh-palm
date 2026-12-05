/**
 * FullRuntimeModule（按需挂载 / 用完自动卸载的本地执行能力模块状态机 · 纯函数，Node 可测）。
 *
 * 面向「单一统一模式」的核心抽象：
 * - 日常对话由轻量主核直连处理，本地执行容器（proot + DSH）默认不加载、零内存占用；
 * - 任一能力需求（复杂代码/文件回合、原生 /plan、终端、文件操作）通过 `acquireFullModuleLease` 申请租约；
 * - 全部租约归零后进入短冷却窗口（默认 120s，避免连续追问反复冷启），冷却到期自动触发卸载释放内存。
 */

import type { EngineMode, PrewarmTier } from './engineManager';

/** 全部租约归零后的短冷却卸载窗口（2 分钟） */
export const FULL_MODULE_UNMOUNT_COOLDOWN_MS = 120_000;

export type FullModuleLeaseKind = 'turn' | 'plan' | 'terminal' | 'files' | 'manual';

export interface FullModuleLeaseEntry {
  id: string;
  kind: FullModuleLeaseKind;
  acquiredAt: number;
  reason?: string;
}

export interface FullModuleSnapshot {
  /** 当前持有中的能力租约表 */
  leases: Record<string, FullModuleLeaseEntry>;
  /** 所有租约归零的时间戳；仍有租约或从未挂载过时为 null */
  releasedAt: number | null;
  /** 最近一次挂载原因（供行内状态胶囊展示） */
  lastReason: string | null;
}

export function createFullModuleState(): FullModuleSnapshot {
  return {
    leases: {},
    releasedAt: null,
    lastReason: null,
  };
}

export function fullModuleLeaseCount(state: FullModuleSnapshot): number {
  return Object.keys(state.leases).length;
}

export function acquireFullModuleLease(
  state: FullModuleSnapshot,
  entry: { id: string; kind: FullModuleLeaseKind; reason?: string; now?: number },
): FullModuleSnapshot {
  const id = entry.id.trim();
  if (!id) return state;
  const existing = state.leases[id];
  const now = entry.now ?? Date.now();
  if (
    existing &&
    existing.kind === entry.kind &&
    existing.reason === entry.reason &&
    state.releasedAt === null
  ) {
    return state;
  }
  return {
    leases: {
      ...state.leases,
      [id]: {
        id,
        kind: entry.kind,
        acquiredAt: existing?.acquiredAt ?? now,
        ...(entry.reason ? { reason: entry.reason } : {}),
      },
    },
    releasedAt: null,
    lastReason: entry.reason ?? state.lastReason,
  };
}

export function releaseFullModuleLease(
  state: FullModuleSnapshot,
  leaseId: string,
  now?: number,
): FullModuleSnapshot {
  if (!(leaseId in state.leases)) return state;
  const nextLeases = { ...state.leases };
  delete nextLeases[leaseId];
  const remaining = Object.keys(nextLeases).length;
  return {
    leases: nextLeases,
    releasedAt: remaining === 0 ? (now ?? Date.now()) : null,
    lastReason: state.lastReason,
  };
}

export function clearAllFullModuleLeases(
  state: FullModuleSnapshot,
  now?: number,
): FullModuleSnapshot {
  if (Object.keys(state.leases).length === 0) return state;
  return {
    leases: {},
    releasedAt: now ?? Date.now(),
    lastReason: state.lastReason,
  };
}

/**
 * 判定当前是否满足「租约归零 + 短冷却到期 → 自动卸载本地执行模块」条件。
 * - `tier === 'always'`（常备档）尊重用户设置不自动卸载；
 * - 仍有活跃回合、待决审批、未归零租约或连接电脑宿主时绝不卸载。
 */
export function canUnmountFullModule(
  state: FullModuleSnapshot,
  params: {
    now: number;
    engineMode: EngineMode;
    prootWarm: boolean;
    tier: PrewarmTier;
    busy: boolean;
    pendingApprovals: number;
    isRemote?: boolean;
    cooldownMs?: number;
  },
): boolean {
  if (!params.prootWarm) return false;
  if (params.tier === 'always') return false;
  if (params.isRemote) return false;
  if (params.busy || params.pendingApprovals > 0) return false;
  if (params.engineMode === 'starting-proot') return false;
  if (Object.keys(state.leases).length > 0) return false;
  if (state.releasedAt === null) return false;
  const cooldown = params.cooldownMs ?? FULL_MODULE_UNMOUNT_COOLDOWN_MS;
  return params.now - state.releasedAt >= cooldown;
}

export function describeFullModuleStatus(
  state: FullModuleSnapshot,
  engineMode: EngineMode,
  prootWarm: boolean,
): 'unloaded' | 'mounting' | 'active' | 'cooling' {
  if (engineMode === 'starting-proot') return 'mounting';
  if (!prootWarm && engineMode !== 'full') return 'unloaded';
  if (Object.keys(state.leases).length > 0) return 'active';
  return state.releasedAt !== null ? 'cooling' : 'active';
}
