import type { ConversationLink } from '../lib/handoff';
import type { SessionDetail, SessionSummary } from '../protocol';
import type { SessionSource } from './sessionList';

export type EngineOrigin = 'light' | 'proot' | 'remote';

export interface ColdResumeInput {
  lastActiveSessionId: string | null | undefined;
  preferredEngineMode?: 'light' | 'full';
  sessionEngineMap?: Record<string, EngineOrigin>;
  sessions: SessionSummary[];
  sessionCache: Partial<Record<SessionSource, SessionSummary[]>>;
  detailSnapshots: Map<string, SessionDetail>;
  links: ConversationLink[];
}

export interface ColdResumeResolution {
  sessionId: string | null;
  detail: SessionDetail | null;
  summary?: SessionSummary;
  source?: SessionSource;
  engineOrigin?: EngineOrigin;
  fromActiveFallback: boolean;
  wasInterruptedRun: boolean;
}

const ALL_SOURCES: readonly SessionSource[] = ['phone-light', 'phone-proot', 'computer'];

function isActiveStatus(status: SessionSummary['status'] | undefined): boolean {
  return status === 'running' || status === 'waiting_approval';
}

function sourceToOrigin(source: SessionSource | undefined): EngineOrigin | undefined {
  if (source === 'phone-light') return 'light';
  if (source === 'phone-proot') return 'proot';
  if (source === 'computer') return 'remote';
  return undefined;
}

function hasPendingQuestionOrApproval(detail: SessionDetail | undefined): boolean {
  const lastTurn = detail?.turns[detail.turns.length - 1];
  if (!lastTurn) return false;
  return lastTurn.blocks.some(
    (b) => b.kind === 'approval' && (!b.snapshot?.resolution || b.snapshot.resolution.by === 'timeout'),
  );
}

function findCachedEntry(
  targetId: string,
  input: Pick<ColdResumeInput, 'sessions' | 'sessionCache' | 'detailSnapshots' | 'links'>,
): { summary?: SessionSummary; source?: SessionSource; detail?: SessionDetail; resolvedId: string } {
  const linked = input.links.find(
    (l) => l.id === targetId || l.lightSessionId === targetId || l.fullSessionId === targetId,
  );
  const resolvedId = linked?.id ?? targetId;
  const directDetail =
    input.detailSnapshots.get(resolvedId) ?? input.detailSnapshots.get(targetId);

  for (const src of ALL_SOURCES) {
    const list = input.sessionCache[src] ?? [];
    const hit = list.find((s) => s.id === resolvedId || s.id === targetId);
    if (hit) {
      return {
        resolvedId,
        summary: hit,
        source: src,
        ...(directDetail ? { detail: directDetail } : {}),
      };
    }
  }
  const top = input.sessions.find((s) => s.id === resolvedId || s.id === targetId);
  return {
    resolvedId,
    ...(top ? { summary: top } : {}),
    ...(directDetail ? { detail: directDetail } : {}),
  };
}

/**
 * 冷启动恢复目标决策（策略 A）：
 * 1. 若上次退出前停留在会话页（lastActiveSessionId 为非空字符串），优先直接恢复该会话；
 * 2. 若用户曾回到首页（lastActiveSessionId === null），检查缓存里是否仍有 running / waiting_approval 会话；
 * 3. 同时判定该会话所属引擎来源（light / proot / remote）以及是否属于生成中途被杀的中断回合。
 */
export function resolveColdResumeTarget(input: ColdResumeInput): ColdResumeResolution {
  const pool: SessionSummary[] = [
    ...input.sessions,
    ...(input.sessionCache['phone-light'] ?? []),
    ...(input.sessionCache['phone-proot'] ?? []),
    ...(input.sessionCache.computer ?? []),
    ...[...input.detailSnapshots.values()],
  ];

  let resumeId: string | null = null;
  let fromActiveFallback = false;

  if (typeof input.lastActiveSessionId === 'string' && input.lastActiveSessionId.trim()) {
    resumeId = input.lastActiveSessionId;
  } else if (input.lastActiveSessionId === null) {
    const active = pool
      .filter((s) => isActiveStatus(s.status))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    if (active[0]?.id) {
      resumeId = active[0].id;
      fromActiveFallback = true;
    }
  } else if (input.lastActiveSessionId === undefined) {
    const active = pool
      .filter((s) => isActiveStatus(s.status))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const sorted = pool.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    resumeId = active[0]?.id ?? sorted[0]?.id ?? null;
  }

  if (!resumeId) {
    return {
      sessionId: null,
      detail: null,
      fromActiveFallback: false,
      wasInterruptedRun: false,
    };
  }

  const found = findCachedEntry(resumeId, input);
  const cachedDetail = found.detail;
  const fallbackSummary: SessionSummary = found.summary ?? {
    id: resumeId,
    title: '恢复对话中…',
    presetId: 'light',
    workspaceId: '',
    hostId: 'local',
    status: fromActiveFallback ? 'running' : 'idle',
    updatedAt: Date.now(),
    unread: 0,
    preview: '',
  };

  const detail: SessionDetail = cachedDetail ?? {
    ...fallbackSummary,
    turns: [],
    contract: { tools: [], net: 'allow' },
  };

  const mapOrigin =
    input.sessionEngineMap?.[found.resolvedId] ?? input.sessionEngineMap?.[resumeId];
  const linkedObj = input.links.find((l) => l.id === found.resolvedId || l.id === resumeId);
  const linkOrigin: EngineOrigin | undefined = linkedObj
    ? linkedObj.activeSide === 'full'
      ? 'proot'
      : 'light'
    : undefined;
  const inferredFromPref: EngineOrigin | undefined =
    !found.source && !mapOrigin && !linkOrigin && input.preferredEngineMode === 'full'
      ? 'proot'
      : undefined;
  const engineOrigin =
    linkOrigin ?? mapOrigin ?? sourceToOrigin(found.source) ?? inferredFromPref;

  const statusBeforeKill = cachedDetail?.status ?? found.summary?.status;
  const wasInterruptedRun =
    statusBeforeKill === 'running' && !hasPendingQuestionOrApproval(detail);

  return {
    sessionId: resumeId,
    detail,
    ...(found.summary ? { summary: found.summary } : {}),
    ...(found.source ? { source: found.source } : {}),
    ...(engineOrigin ? { engineOrigin } : {}),
    fromActiveFallback,
    wasInterruptedRun,
  };
}
