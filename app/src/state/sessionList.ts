/**
 * 统一会话列表：把手机轻引擎、手机完整引擎、电脑宿主三处来源合并成行，
 * 行上带 source，抽屉按「手机 / 电脑」分组，点击时按 source 打开。
 *
 * 纯函数，方便单测；真实列表仍以当前连接源的 `sessions.list` 为准，
 * 其他来源用上次缓存（切换前会存一份）。
 */
import { conversationOriginOf } from '../lib/handoff';
import type { ConversationLink } from '../lib/handoff';
import type { SessionSummary } from '../protocol';

/** 协议层仍只有 light/full；UI 层用 source 区分手机与电脑 */
export type SessionSource = 'phone-light' | 'phone-proot' | 'computer';

export interface SessionRow extends SessionSummary {
  source: SessionSource;
  /** 协议层目标：本机轻 / 本机完整 / 远程电脑都走 full */
  engine: 'light' | 'full';
}

export function sourceToEngine(source: SessionSource): 'light' | 'full' {
  return source === 'phone-light' ? 'light' : 'full';
}

export interface SessionLinkRef {
  id: string;
  lightSessionId: string;
  fullSessionId?: string;
  /** 当前可写侧；缺省时按行 source 处理 */
  activeSide?: 'light' | 'full';
  /** 出身（旧 link 没有时按 handoffDirection/lightSessionId 推断） */
  origin?: ConversationLink['origin'];
  handoffDirection?: ConversationLink['handoffDirection'];
  /** 轻出身在完整侧的租约；有 pendingReturn 表示自动回轻失败待重试 */
  pendingReturn?: ConversationLink['pendingReturn'];
}

/** 会话行 / 顶栏角标用的引擎标签 */
export interface SessionEngineTag {
  side: 'light' | 'full';
  /** 轻 / 完整 / 完整·临时 / 完整·待回轻 */
  label: string;
  /** 轻出身会话正在完整侧临时跑（自动回轻的租约） */
  temporary: boolean;
  /** 自动回轻失败，等待重试 */
  pendingReturn: boolean;
}

/**
 * 标签规则：
 * - 轻侧一律「轻」；
 * - 轻出身临时在完整侧跑 → 「完整·临时」，自动回轻失败 → 「完整·待回轻」；
 * - 完整出身 → 「完整」（永不自动回轻）。
 */
export function engineTagForLink(link?: SessionLinkRef): SessionEngineTag | null {
  if (!link) return null;
  const side: 'light' | 'full' = link.activeSide === 'full' ? 'full' : 'light';
  if (side === 'light') {
    return { side, label: '快速', temporary: false, pendingReturn: false };
  }
  if (conversationOriginOf(link) === 'light') {
    const pendingReturn = Boolean(link.pendingReturn);
    return {
      side,
      label: pendingReturn ? '完整·待回快速' : '完整·临时',
      temporary: true,
      pendingReturn,
    };
  }
  return { side, label: '完整', temporary: false, pendingReturn: false };
}

/**
 * 同一个逻辑会话在轻/完整两份缓存里可能各有一行。这里统一成逻辑行：
 * - id 永远用 link.id，避免“标签按物理 id 找不到 link”；
 * - source 按 link.activeSide 推导，保证标签和点击行为一致；
 * - 内容取排序后最新的一行，但 id/source 不跟着物理行漂移。
 */
export function dedupeLinkedRows(rows: SessionRow[], links: SessionLinkRef[]): SessionRow[] {
  const seen = new Set<string>();
  const result: SessionRow[] = [];
  for (const row of rows) {
    if (row.source === 'computer') {
      result.push(row);
      continue;
    }
    const link = links.find(
      (item) =>
        item.id === row.id || item.lightSessionId === row.id || item.fullSessionId === row.id,
    );
    if (link) {
      const key = `link:${link.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const normalizedSource: SessionSource =
        link.activeSide === 'light'
          ? 'phone-light'
          : link.activeSide === 'full'
            ? 'phone-proot'
            : row.source;
      result.push({
        ...row,
        id: link.id,
        source: normalizedSource,
        engine: sourceToEngine(normalizedSource),
      });
      continue;
    }
    const key = `${row.source}:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(row);
  }
  result.sort((a, b) => b.updatedAt - a.updatedAt);
  return result;
}

/** 过滤历史遗留的 0 轮空壳「(未命名会话)」缓存行（保留运行中或已有轮次的会话） */
export function isStaleUnnamedRow(session: SessionSummary): boolean {
  if (session.status === 'running' || session.status === 'waiting_approval') return false;
  if (session.title.trim() !== '(未命名会话)') return false;
  return !/\d+\s*[轮步]/.test(session.preview ?? '');
}

export function mergeSessionRows(
  current: SessionSummary[],
  currentSource: SessionSource,
  cached: Array<{ source: SessionSource; sessions: SessionSummary[] }>,
): SessionRow[] {
  const rows: SessionRow[] = [];
  const seen = new Set<string>();

  const push = (session: SessionSummary, source: SessionSource): void => {
    if (isStaleUnnamedRow(session)) return;
    // 同一 source 下同一个 id 只出现一次；不同 source 允许同名 id 并存
    const key = `${source}:${session.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ ...session, source, engine: sourceToEngine(source) });
  };

  for (const session of current) push(session, currentSource);
  for (const group of cached) {
    for (const session of group.sessions) push(session, group.source);
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}
