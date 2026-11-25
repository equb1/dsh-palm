import type { SessionSummary, Workspace } from '../protocol';

export type WorkspaceSortMode = 'manual' | 'recent' | 'name' | 'sessions';

export interface WorkspaceMetaState {
  pins: Record<string, boolean>;
  groups: Record<string, string>;
  order: string[];
  sortMode: WorkspaceSortMode;
}

export interface WorkspaceStats {
  sessionCount: number;
  lastUpdatedAt: number;
}

export const DEFAULT_WORKSPACE_META: WorkspaceMetaState = {
  pins: {},
  groups: {},
  order: [],
  sortMode: 'manual',
};

export function normalizeWorkspaceMeta(raw: unknown): WorkspaceMetaState {
  if (!raw || typeof raw !== 'object') {
    return { pins: {}, groups: {}, order: [], sortMode: 'manual' };
  }
  const obj = raw as Record<string, unknown>;
  const pins: Record<string, boolean> = {};
  if (obj.pins && typeof obj.pins === 'object') {
    for (const [id, v] of Object.entries(obj.pins as Record<string, unknown>)) {
      if (v === true && id) pins[id] = true;
    }
  }
  const groups: Record<string, string> = {};
  if (obj.groups && typeof obj.groups === 'object') {
    for (const [id, v] of Object.entries(obj.groups as Record<string, unknown>)) {
      if (typeof v === 'string') {
        const clean = v.trim().slice(0, 24);
        if (clean && id) groups[id] = clean;
      }
    }
  }
  const order: string[] = [];
  if (Array.isArray(obj.order)) {
    const seen = new Set<string>();
    for (const item of obj.order) {
      if (typeof item === 'string' && item && !seen.has(item)) {
        seen.add(item);
        order.push(item);
      }
    }
  }
  const sortMode: WorkspaceSortMode =
    obj.sortMode === 'recent' || obj.sortMode === 'name' || obj.sortMode === 'sessions'
      ? obj.sortMode
      : 'manual';
  return { pins, groups, order, sortMode };
}

export function mergeWorkspaceMeta(
  base: WorkspaceMetaState,
  override: WorkspaceMetaState,
): WorkspaceMetaState {
  const orderSet = new Set<string>();
  const order: string[] = [];
  for (const id of [...override.order, ...base.order]) {
    if (id && !orderSet.has(id)) {
      orderSet.add(id);
      order.push(id);
    }
  }
  return {
    pins: { ...base.pins, ...override.pins },
    groups: { ...base.groups, ...override.groups },
    order,
    sortMode: override.sortMode !== 'manual' ? override.sortMode : base.sortMode,
  };
}

export function computeWorkspaceStats(
  workspaces: Workspace[],
  sessions: Array<Pick<SessionSummary, 'workspaceId' | 'updatedAt'>>,
): Record<string, WorkspaceStats> {
  const stats: Record<string, WorkspaceStats> = {};
  for (const ws of workspaces) {
    stats[ws.id] = { sessionCount: 0, lastUpdatedAt: 0 };
  }
  for (const s of sessions) {
    if (!s.workspaceId) continue;
    const entry = stats[s.workspaceId] ?? { sessionCount: 0, lastUpdatedAt: 0 };
    entry.sessionCount += 1;
    if (s.updatedAt > entry.lastUpdatedAt) entry.lastUpdatedAt = s.updatedAt;
    stats[s.workspaceId] = entry;
  }
  return stats;
}

export function orderWorkspaces(
  workspaces: Workspace[],
  meta: WorkspaceMetaState,
  stats: Record<string, WorkspaceStats> = {},
): Workspace[] {
  const manualRank = new Map<string, number>();
  meta.order.forEach((id, idx) => manualRank.set(id, idx));
  const originalRank = new Map<string, number>();
  workspaces.forEach((ws, idx) => originalRank.set(ws.id, idx));

  const compareWithinTier = (a: Workspace, b: Workspace): number => {
    const statA = stats[a.id] ?? { sessionCount: 0, lastUpdatedAt: 0 };
    const statB = stats[b.id] ?? { sessionCount: 0, lastUpdatedAt: 0 };
    if (meta.sortMode === 'recent') {
      if (statB.lastUpdatedAt !== statA.lastUpdatedAt) {
        return statB.lastUpdatedAt - statA.lastUpdatedAt;
      }
    } else if (meta.sortMode === 'sessions') {
      if (statB.sessionCount !== statA.sessionCount) {
        return statB.sessionCount - statA.sessionCount;
      }
      if (statB.lastUpdatedAt !== statA.lastUpdatedAt) {
        return statB.lastUpdatedAt - statA.lastUpdatedAt;
      }
    } else if (meta.sortMode === 'name') {
      const cmp = a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (cmp !== 0) return cmp;
    }
    const rankA = manualRank.get(a.id);
    const rankB = manualRank.get(b.id);
    if (rankA !== undefined && rankB !== undefined && rankA !== rankB) return rankA - rankB;
    if (rankA !== undefined && rankB === undefined) return -1;
    if (rankA === undefined && rankB !== undefined) return 1;
    return (originalRank.get(a.id) ?? 0) - (originalRank.get(b.id) ?? 0);
  };

  return [...workspaces].sort((a, b) => {
    const pinA = meta.pins[a.id] === true ? 0 : 1;
    const pinB = meta.pins[b.id] === true ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;
    return compareWithinTier(a, b);
  });
}

export function workspaceGroupNames(
  groups: Record<string, string>,
  validWorkspaceIds?: Set<string>,
): string[] {
  const names = new Set<string>();
  for (const [id, group] of Object.entries(groups)) {
    if (validWorkspaceIds && !validWorkspaceIds.has(id)) continue;
    const clean = group.trim();
    if (clean) names.add(clean);
  }
  return Array.from(names).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

export function reorderWorkspaceIds(
  currentOrder: string[],
  workspaces: Workspace[],
  workspaceId: string,
  target: 'up' | 'down',
): { order: string[]; beforeWorkspaceId?: string } {
  const base: string[] = [];
  const seen = new Set<string>();
  for (const id of currentOrder) {
    if (workspaces.some((w) => w.id === id) && !seen.has(id)) {
      seen.add(id);
      base.push(id);
    }
  }
  for (const ws of workspaces) {
    if (!seen.has(ws.id)) {
      seen.add(ws.id);
      base.push(ws.id);
    }
  }
  const index = base.indexOf(workspaceId);
  if (index < 0) return { order: base };
  const swapIndex = target === 'up' ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= base.length) return { order: base };
  const next = [...base];
  [next[index], next[swapIndex]] = [next[swapIndex]!, next[index]!];
  const newPos = next.indexOf(workspaceId);
  const beforeWorkspaceId = newPos + 1 < next.length ? next[newPos + 1] : undefined;
  return { order: next, beforeWorkspaceId };
}
