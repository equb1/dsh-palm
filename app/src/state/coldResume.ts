import type { ConversationLink } from '../lib/handoff';
import type { SessionDetail, SessionSummary } from '../protocol';
import type { SessionSource } from './sessionList';

export interface ColdResumeInput {
  lastActiveSessionId: string | null | undefined;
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
  fromActiveFallback: boolean;
}

const ALL_SOURCES: readonly SessionSource[] = ['phone-light', 'phone-proot', 'computer'];

function isActiveStatus(status: SessionSummary['status'] | undefined): boolean {
  return status === 'running' || status === 'waiting_approval';
}

function findCachedEntry(
  targetId: string,
  input: Pick<ColdResumeInput, 'sessions' | 'sessionCache' | 'detailSnapshots' | 'links'>,
): { summary?: SessionSummary; source?: SessionSource; detail?: SessionDetail } {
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
      return { summary: hit, source: src, ...(directDetail ? { detail: directDetail } : {}) };
    }
  }
  const top = input.sessions.find((s) => s.id === resolvedId || s.id === targetId);
  return {
    ...(top ? { summary: top } : {}),
    ...(directDetail ? { detail: directDetail } : {}),
  };
}

/**
 * 冷启动恢复目标决策（策略 A）：
 * 1. 若上次退出前停留在会话页（lastActiveSessionId 为非空字符串），优先直接恢复该会话（即使详情尚未落盘）；
 * 2. 若用户曾回到首页（lastActiveSessionId === null），检查缓存里是否仍有 running / waiting_approval 会话；
 *    若有，优先直达最近一条未完成/待审批会话；仅全部空闲且从首页退出时留首页；
 * 3. 兼容无 lastActiveSessionId 字段的旧缓存：优先未完成会话，其次按最近更新时间挑第一条。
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

  return {
    sessionId: resumeId,
    detail,
    ...(found.summary ? { summary: found.summary } : {}),
    ...(found.source ? { source: found.source } : {}),
    fromActiveFallback,
  };
}
