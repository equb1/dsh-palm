/**
 * 真引擎桥：对外说「我们的协议」，对内调真 dsh 的 HTTP/WS。
 *
 * 这一层就是 docs/02-architecture.md 里的"桥接层"——
 * UI 永远只连这里，dsh 换版本时改的是桥，不是界面。
 */
import { createServer } from 'node:http';
import { dirname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { WebSocketServer, WebSocket } from 'ws';

import type {
  AccountState,
  Capabilities,
  CatalogProvider,
  EngineEvent,
  ProviderModel,
  ProviderRow,
  Method,
  Approval,
  Block,
  ModelOption,
  Preset,
  ProtocolError,
  RequestParams,
  SessionDetail,
  SessionSummary,
  Turn,
  Workspace,
} from '../../../app/src/protocol';
import { PROTOCOL_VERSION, eventSessionId } from '../../../app/src/protocol';
import { clipToolDetail, compactToolInput, toolDetailLimitFor } from '../../../app/src/protocol/toolDetail';
import { DshRealClient, type RealSessionListItem } from './dshClient';
import {
  addUsage,
  assistantMessageInfo,
  contentText,
  mergeAssistantContent,
  projectRecords,
  readContent,
  usageFrom,
  type RealRecord,
} from './project';
import {
  estimateTokens,
  estimateToolBlockTokens,
  metricsFromDshProjections,
} from '../../../app/src/lib/usageMetrics';
import { promptWithProotFiles, PROOT_WORKSPACE_ROOT } from './promptParts';
import { deleteWorkspace, listWorkspace, renameWorkspace } from './workspaceFs';
import { readSessionLogBuffer } from './logReader';
import { SessionSearchIndex } from './searchIndex';
import { buildSessionSearchText, matchSessionText } from './sessionSearch';
import {
  deleteSessionDir,
  findSessionDir,
  latestSessionLog,
  projectKey,
  readSessionLogFile,
  resolveDshHome,
  sessionDirFor,
} from './sessionFs';
import { makeNodeBackend } from '../../../app/src/engine/fs/nodeBackend';
import { createWorkspaceMount } from '../../../app/src/engine/fs/mount';
import { ShellRunner as ShellRunnerClass } from '../../../app/src/engine/shell/bash';
import { canonicalRunId, canonicalTurnId, liveBlockId, mergeLiveTurn } from '../../../app/src/protocol/turns';
import {
  buildWebFrontendEndpoint,
  isLoopbackAddress,
  WebFrontendError,
} from '../../../app/src/lib/webFrontend';
import { DeviceStore } from './devices';
import { loadBridgeIdentity } from './identity';
import { advertiseBridge, type BridgeAdvertiser } from './discovery';

export interface RealBridgeOptions {
  /** 真 dsh 的根地址，例如 http://127.0.0.1:8899 */
  baseUrl: string;
  /** 启动时打印的那个 token */
  token: string;
  port?: number;
  /** 配对码；传空字符串表示关闭鉴权（只在本机调试时用） */
  pairCode?: string;
  /** 设备密钥文件路径；不给就不发设备密钥，只认配对码 */
  devicesFile?: string;
  /** 工作区真实路径；默认 proot 的 /root/work，测试可传临时目录 */
  workspaceRoot?: string;
  /** dsh 数据目录；默认 $DSH_HOME 或 ~/.dsh，测试可传临时目录 */
  dshHome?: string;
  /** 宿主身份文件；默认跟设备密钥同目录，测试可传临时文件 */
  identityFile?: string;
  /** 覆盖广播名称；默认 os.hostname() */
  hostName?: string;
  /** 关掉 mDNS（测试/受限网络）；桌面默认开，手机默认关 */
  advertise?: boolean;
  /** 宿主形态；HostService 会传 phone，桌面默认 desktop */
  hostKind?: 'phone' | 'desktop';
  /** 跨端 Vault 备份目录；默认 ~/.dsh-palm/vault */
  vaultDir?: string;
}

const HOST_ID = 'host-real-dsh';

interface WorkspaceView {
  workspaceId?: string;
  path?: string;
  title?: string;
  sessionIds?: string[];
  createdAt?: number;
  updatedAt?: number;
}

let seq = 0;
const EVENT_BUFFER_LIMIT = 500;
const eventBuffer: EngineEvent[] = [];
const clients = new Set<WebSocket>();

function broadcast<K extends string>(event: K, data: unknown): void {
  seq += 1;
  const msg = { type: 'event', v: PROTOCOL_VERSION, event, seq, data } as EngineEvent;
  if (event !== 'device.paired') {
    eventBuffer.push(msg);
    if (eventBuffer.length > EVENT_BUFFER_LIMIT) {
      eventBuffer.splice(0, eventBuffer.length - EVENT_BUFFER_LIMIT);
    }
  }
  const raw = JSON.stringify(msg);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(raw);
  }
}

function presetFromId(id: string, isDefault?: boolean): Preset {
  const known: Record<string, { name: string; glyph: string; tagline: string }> = {
    standard: { name: '标准', glyph: '标', tagline: '宿主预设 · standard' },
    minimal: { name: '精简', glyph: '简', tagline: '宿主预设 · minimal' },
    ptc: { name: 'PTC', glyph: 'P', tagline: '宿主预设 · ptc' },
    cordis: { name: 'Cordis', glyph: 'C', tagline: '宿主预设 · cordis' },
  };
  const meta = known[id] ?? { name: id, glyph: id.slice(0, 1).toUpperCase(), tagline: '宿主预设' };
  return {
    id,
    name: meta.name,
    glyph: meta.glyph,
    tagline: isDefault ? `${meta.tagline}（默认）` : meta.tagline,
    version: 'host',
    builtin: true,
    // 真宿主的工具面我们不知道，也没有工具白名单的概念 —— 如实留空，别假装知道
    contract: { tools: [], net: 'allow' },
    modelPolicy: {},
  };
}

function basename(p: string | undefined): string {
  if (!p) return '';
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** 用户回合的展示文案：附件计数与模型看到的正文分开算 */
function userDisplayText(cleanText: string, rawText: string, extraCount: number): string {
  if (cleanText.length > 0) return extraCount > 0 ? `${cleanText}\n[已附带 ${extraCount} 个文件]` : rawText;
  return extraCount > 0 ? `[已发送 ${extraCount} 个附件]` : rawText;
}

/** 工具参数可能是 JSON 字符串或对象；实时 tool 行也要有可读摘要 */
function summarizeToolArgs(raw: unknown): string {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return String(value).replace(/\s+/g, ' ').trim().slice(0, 60);
    }
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const key of ['query', 'command', 'cmd', 'path', 'file_path', 'filePath', 'url', 'text', 'prompt']) {
      const v = o[key];
      if (typeof v === 'string' && v.trim()) return v.replace(/\s+/g, ' ').trim().slice(0, 60);
    }
    const first = Object.values(o).find((v) => typeof v === 'string' && v.trim());
    if (typeof first === 'string') return first.replace(/\s+/g, ' ').trim().slice(0, 60);
  }
  return '';
}

function isEmptyUnnamedSession(item: RealSessionListItem): boolean {
  if (item.running) return false;
  const v = item.projections?.values;
  if (v?.title?.trim()) return false;
  const turns = v?.sessionStats?.turns ?? 0;
  const steps = v?.sessionStats?.steps ?? 0;
  return turns <= 0 && steps <= 0;
}

function fallbackTitleFromTurns(turns: Turn[]): string | null {
  for (const turn of turns) {
    if (turn.role !== 'user') continue;
    const raw = turn.blocks
      .filter((b): b is Extract<Turn['blocks'][number], { kind: 'text' }> => b.kind === 'text')
      .map((b) => b.text)
      .join(' ')
      .replace(/\[dsh-handoff:[^\]]+\][\s\S]*?(?:用户本轮问题：|\n\n)/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!raw) continue;
    return raw.length > 26 ? `${raw.slice(0, 26)}…` : raw;
  }
  return null;
}

function toSummary(
  item: RealSessionListItem,
  workspaceId?: string,
  pinned = false,
  hostId = HOST_ID,
): SessionSummary {
  const v = item.projections?.values;
  const title = v?.title?.trim();
  const stats = v?.sessionStats;
  const bits: string[] = [];
  if (stats?.turns) bits.push(`${stats.turns} 轮`);
  if (stats?.steps) bits.push(`${stats.steps} 步`);
  const preview = bits.length > 0 ? bits.join(' · ') : basename(v?.workingDirectory ?? item.cwd);
  const metrics = metricsFromDshProjections(v);
  const planProj = v?.plan;
  const planMode =
    planProj && typeof planProj === 'object'
      ? {
          active: planProj.active === true,
          ...(typeof planProj.pending === 'boolean' ? { pending: planProj.pending } : {}),
          native: true,
        }
      : undefined;
  return {
    id: item.sessionId,
    title: title && title.length > 0 ? title : '(未命名会话)',
    presetId: v?.agentPreset ?? 'standard',
    workspaceId: workspaceId || basename(v?.workingDirectory ?? item.cwd) || 'workspace',
    hostId,
    status: item.running ? 'running' : 'idle',
    updatedAt: item.updatedAt,
    unread: 0,
    preview,
    ...(pinned ? { pinned: true } : {}),
    ...(metrics ? { metrics } : {}),
    ...(planMode ? { planMode } : {}),
  };
}

interface StoredVaultEntry {
  key: string;
  updatedAt: number;
  size: number;
  engine: 'light' | 'full' | 'meta' | 'workspace';
  title?: string;
}

function sanitizeVaultDeviceId(raw: string): string {
  const cleaned = String(raw ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return cleaned || 'default-device';
}

function resolveVaultFilePath(filesDir: string, key: string): string | null {
  const raw = String(key ?? '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || raw.length > 320 || /[\u0000-\u001f\u007f]/.test(raw)) {
    return null;
  }
  const segments = raw.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  const target = resolve(filesDir, ...segments);
  if (target !== filesDir && !target.startsWith(filesDir + sep)) return null;
  return target;
}

async function loadVaultManifestFile(manifestPath: string): Promise<Record<string, StoredVaultEntry>> {
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as { entries?: Record<string, StoredVaultEntry> };
    return parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
  } catch {
    return {};
  }
}

export interface RealBridge {
  port: number;
  close(): Promise<void>;
}

export async function startRealBridge(options: RealBridgeOptions): Promise<RealBridge> {
  const workspaceRoot = options.workspaceRoot ?? PROOT_WORKSPACE_ROOT;
  const dshHome = resolveDshHome(options.dshHome);
  const identity = loadBridgeIdentity(options.identityFile, options.hostName);
  const hostId = identity.hostId;
  const hostKind = options.hostKind ?? (process.env.DSH_PALM_HOST_KIND === 'phone' ? 'phone' : 'desktop');
  const client = new DshRealClient(options.baseUrl, options.token);
  await client.login();

  /** 已经删掉、但上游内存里可能还留着的会话：列表/详情/搜索都过滤掉 */
  const tombstones = new Set<string>();
  const searchIndex = new SessionSearchIndex(dshHome);
  /** workspace/follow 的最新快照；列表和建会话都要用它做 session → workspace 映射 */
  let workspaceViews: WorkspaceView[] = [];
  let workspaceList: Workspace[] = [];
  let pinnedSessions = new Set<string>();
  let archivedSessions = new Set<string>();
  /** 默认会话 cwd；文件页/终端用它当根，避免停在 /root/work 这层容器 */
  let sessionCwd = '';
  let workspaceFetch: Promise<WorkspaceView[]> | null = null;

  function rebuildWorkspaceIndex(views: WorkspaceView[]): void {
    workspaceViews = views;
    const byIdByPath = new Map<string, string>();
    const bySession = new Map<string, string>();
    for (const view of views) {
      const id = String(view.workspaceId ?? '');
      const path = String(view.path ?? '');
      if (!id) continue;
      if (path) byIdByPath.set(path, id);
      for (const sessionId of view.sessionIds ?? []) {
        if (typeof sessionId === 'string' && sessionId) bySession.set(sessionId, id);
      }
    }
    workspaceIdByPath = byIdByPath;
    workspaceIdBySession = bySession;
  }

  let workspaceIdByPath = new Map<string, string>();
  let workspaceIdBySession = new Map<string, string>();

  /** 工作区快照的 sessionIds 又会变；映射每次刷新都重建 */
  async function fetchWorkspaceViews(): Promise<{ ok: boolean; items: WorkspaceView[] }> {
    if (workspaceFetch) {
      const items = await workspaceFetch;
      return { ok: true, items };
    }
    let receivedBaseline = false;
    workspaceFetch = new Promise<WorkspaceView[]>((resolve) => {
      let done = false;
      let dispose: (() => void) | null = null;
      const finish = (list: WorkspaceView[], ok: boolean): void => {
        if (done) return;
        done = true;
        receivedBaseline = ok;
        clearTimeout(timer);
        if (dispose) dispose();
        resolve(list);
      };
      dispose = client.openStream('workspace/follow', {}, (value) => {
        const v = value as {
          type?: string;
          value?: {
            items?: WorkspaceView[];
            archivedSessionIds?: string[];
            pinnedSessionIds?: string[];
          };
        };
        if (v.type !== 'baseline') return;
        archivedSessions = new Set((v.value?.archivedSessionIds ?? []).filter((id): id is string => typeof id === 'string'));
        pinnedSessions = new Set((v.value?.pinnedSessionIds ?? []).filter((id): id is string => typeof id === 'string'));
        finish(v.value?.items ?? [], true);
      });
      const timer = setTimeout(() => {
        dispose?.();
        finish([], false);
      }, 8_000);
    }).finally(() => {
      workspaceFetch = null;
    });
    const items = await workspaceFetch;
    return { ok: receivedBaseline, items };
  }

  async function refreshWorkspaces(): Promise<WorkspaceView[]> {
    const res = await fetchWorkspaceViews().catch(() => ({ ok: false, items: [] as WorkspaceView[] }));
    if (!res.ok) return workspaceViews;
    rebuildWorkspaceIndex(res.items);
    workspaceList = res.items
      .map((view) => ({
        id: String(view.workspaceId ?? ''),
        name: String(view.title ?? view.path ?? ''),
        root: String(view.path ?? ''),
        presetIds: [],
      }))
      .filter((workspace) => workspace.id.length > 0);
    return res.items;
  }

  function sessionWorkingDir(item: RealSessionListItem): string {
    return item.projections?.values?.workingDirectory ?? item.cwd ?? '';
  }

  function rememberSessionCwd(item: RealSessionListItem): void {
    const cwd = sessionWorkingDir(item);
    if (!sessionCwd && cwd) sessionCwd = cwd;
  }

  /** 文件页/终端的根：优先会话真实 cwd，而不是 /root/work 这层“项目容器” */
  function activeWorkspaceRoot(): string {
    if (sessionCwd) return sessionCwd;
    const first = workspaceViews.find((view) => typeof view.path === 'string' && view.path.length > 0);
    return first?.path ?? workspaceRoot;
  }

  function workspaceIdFor(item: RealSessionListItem): string {
    const mapped = workspaceIdBySession.get(item.sessionId);
    if (mapped) return mapped;
    const cwd = item.projections?.values?.workingDirectory ?? item.cwd;
    if (cwd) {
      const byPath = workspaceIdByPath.get(cwd);
      if (byPath) return byPath;
    }
    return basename(cwd) || 'workspace';
  }

  await refreshWorkspaces().catch(() => undefined);

  type PendingEvent = {
    eventId: string;
    agentId: string;
    sessionId: string;
    kind: 'approval' | 'question';
    /** 一次提问可能带多个问题，作答时必须每个都给一条 */
    questionIds?: string[];
    /** 待决卡片本体，重进会话时原样返回给客户端 */
    approval?: Approval;
  };
  /** 等待本客户端作答的 waterfall 事件，key 用 eventId（同时也是 Approval.id） */
  const pendingEvents = new Map<string, PendingEvent>();
  /** eventId <-> tool callId 双向映射，避免切页重建卡片时 ID 不一致导致重复或状态丢失 */
  const eventIdToCallId = new Map<string, string>();
  const callIdToEventId = new Map<string, string>();
  /** 已通过桥完成作答的 eventId/callId 集合，防止 tool/result 未落盘前 seedPendingQuestions 重建卡片 */
  const answeredQuestionIds = new Set<string>();
  let eventClientId = '';
  let eventsDispose: (() => void) | null = null;
  const readyWaiters: Array<() => void> = [];

  function resolveReadyWaiters(): void {
    while (readyWaiters.length > 0) {
      const fn = readyWaiters.shift();
      try {
        fn?.();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 把 $events 流里的 waterfall 帧翻成我们协议里的 approval.requested。
   * 只有这个通道能在"等待窗口内"作答；userQuestions/answer 只能补答超时后的。
   */
  function startEvents(): void {
    eventsDispose?.();
    eventsDispose = client.openEvents(
      (frame) => {
        const type = String(frame.type ?? '');
        if (type === 'ready') {
          eventClientId = String(frame.clientId ?? '');
          if (eventClientId) resolveReadyWaiters();
          return;
        }

        if (type === 'cancel' || type === 'waterfall-cancel' || type === 'waterfall/cancel' || type === 'event-cancelled') {
          const cancelledId = String(frame.eventId ?? '');
          if (!cancelledId) return;
          const pending = pendingEvents.get(cancelledId);
          pendingEvents.delete(cancelledId);
          const linkedCallId = eventIdToCallId.get(cancelledId) ?? questionWaitCallIds.get(cancelledId);
          eventIdToCallId.delete(cancelledId);
          questionWaitCallIds.delete(cancelledId);
          if (linkedCallId) {
            callIdToEventId.delete(linkedCallId);
            pendingQuestions.delete(linkedCallId);
            releaseQuestionWait(linkedCallId);
          }
          if (pending) {
            broadcast('approval.resolved', {
              sessionId: pending.sessionId,
              approvalId: cancelledId,
              decision: 'reject',
              by: 'timeout',
              at: Date.now(),
            });
            if (linkedCallId && linkedCallId !== cancelledId) {
              broadcast('approval.resolved', {
                sessionId: pending.sessionId,
                approvalId: linkedCallId,
                decision: 'reject',
                by: 'timeout',
                at: Date.now(),
              });
            }
          }
          return;
        }

        if (type === 'emit') {
          const emitEvent = String(frame.event ?? '');
          if (emitEvent === 'plan/mode') {
            const args = (frame.args ?? frame.payload ?? {}) as Record<string, unknown>;
            const sid = String(frame.agentId ?? args.agentId ?? args.sessionId ?? '');
            if (sid) {
              const active = args.active === true || args.enabled === true || args.inPlanMode === true;
              const pending = typeof args.pending === 'boolean' ? args.pending : undefined;
              broadcast('session.planMode', {
                sessionId: sid,
                active,
                ...(pending !== undefined ? { pending } : {}),
                native: true,
              });
            }
          }
          return;
        }

        if (type !== 'waterfall') return;

        const eventId = String(frame.eventId ?? '');
        const agentId = String(frame.agentId ?? '');
        const event = String(frame.event ?? '');
        const request = (frame.request ?? {}) as Record<string, unknown>;
        if (!eventId) return;

        if (event === 'user-questions/request') {
          const list = Array.isArray(request.questions) ? (request.questions as Array<Record<string, any>>) : [];
          const q = list[0] ?? {};
          const options = Array.isArray(q.options)
            ? (q.options as Array<Record<string, any>>)
                .map((o) => ({
                  label: String(o.label ?? ''),
                  description: typeof o.description === 'string' ? o.description : undefined,
                }))
                .filter((o) => o.label.length > 0)
            : [];
          const waitCallId = String(
            (request.wait as Record<string, unknown> | undefined)?.callId ?? request.callId ?? '',
          );
          if (waitCallId) {
            questionWaitCallIds.set(eventId, waitCallId);
            eventIdToCallId.set(eventId, waitCallId);
            callIdToEventId.set(waitCallId, eventId);
            pendingQuestions.delete(waitCallId);
            claimQuestionWait(agentId, waitCallId);
          }
          const alreadyPending = pendingEvents.has(eventId);
          const qTitle = typeof q.header === 'string' && q.header.length > 0 ? q.header : '需要你选一下';
          const qSummary = String(q.question ?? '');
          const qId = String(q.id ?? '');
          // 若 $events 重连重放为同一个提问生成了新 eventId，清理旧条目防止重复挂起与重复通知
          let replacedPrevId: string | null = null;
          for (const [prevId, existing] of pendingEvents) {
            if (prevId === eventId) continue;
            if (existing.sessionId !== agentId || existing.kind !== 'question') continue;
            const prevCallId = existing.approval?.callId ?? eventIdToCallId.get(prevId) ?? questionWaitCallIds.get(prevId);
            const sameByCall = Boolean(waitCallId && prevCallId && waitCallId === prevCallId);
            const sameByQid = Boolean(qId && existing.approval?.questionId && existing.approval.questionId === qId);
            const sameByText =
              existing.approval?.title === qTitle &&
              existing.approval?.summary === qSummary &&
              (qSummary.length > 0 || qTitle.length > 0);
            if (sameByCall || sameByQid || sameByText) {
              replacedPrevId = prevId;
              pendingEvents.delete(prevId);
              eventIdToCallId.delete(prevId);
              questionWaitCallIds.delete(prevId);
              break;
            }
          }
          const approval: Approval = {
            id: eventId,
            ...(waitCallId ? { callId: waitCallId } : {}),
            sessionId: agentId,
            runId: '',
            createdAt: pendingEvents.get(eventId)?.approval?.createdAt ?? Date.now(),
            kind: 'question',
            title: qTitle,
            summary: qSummary,
            risk: 'low',
            actions: [],
            options,
            multiSelect: q.multiSelect === true,
            questionId: qId,
            ...(q.intent && typeof q.intent === 'object'
              ? {
                  intent: {
                    kind: String((q.intent as Record<string, unknown>).kind ?? ''),
                    approve: String((q.intent as Record<string, unknown>).approve ?? ''),
                    ...(typeof (q.intent as Record<string, unknown>).callId === 'string'
                      ? { callId: String((q.intent as Record<string, unknown>).callId) }
                      : waitCallId
                        ? { callId: waitCallId }
                        : {}),
                  },
                }
              : {}),
            ...(typeof q.detail === 'string' ? { detail: q.detail } : {}),
          };
          pendingEvents.set(eventId, {
            eventId,
            agentId,
            sessionId: agentId,
            kind: 'question',
            questionIds: list.map((item) => String(item.id ?? '')),
            approval,
          });
          if (!alreadyPending) {
            // 即使是重连替换旧 eventId，也推一次新 id 给客户端以便原地刷新最新 eventId（客户端按语义去重不会叠卡或重复通知）
            if (!replacedPrevId || replacedPrevId !== eventId) {
              broadcast('approval.requested', { approval });
            }
          }
          return;
        }

        if (event === 'approval/request') {
          // 实测字段：{ toolName, callId?, reason?: string, displayReason?: { zh?, en? } }
          const toolName = String(request.toolName ?? 'tool');
          const toolCallId = typeof request.callId === 'string' ? request.callId : '';
          const rawReason = typeof request.reason === 'string' ? request.reason : '';
          const display = (request.displayReason ?? {}) as Record<string, unknown>;
          const summary =
            (typeof display.zh === 'string' && display.zh) ||
            (typeof display.en === 'string' && display.en) ||
            rawReason ||
            '这个操作需要你确认';
          if (toolCallId) {
            eventIdToCallId.set(eventId, toolCallId);
            callIdToEventId.set(toolCallId, eventId);
          }
          const alreadyPending = pendingEvents.has(eventId);
          for (const [prevId, existing] of pendingEvents) {
            if (prevId === eventId) continue;
            if (existing.sessionId !== agentId || existing.kind !== 'approval') continue;
            const prevCallId = existing.approval?.callId ?? eventIdToCallId.get(prevId);
            const sameByCall = Boolean(toolCallId && prevCallId && toolCallId === prevCallId);
            const sameByText =
              existing.approval?.title === '要执行：' + toolName &&
              existing.approval?.summary === summary;
            if (sameByCall || sameByText) {
              pendingEvents.delete(prevId);
              eventIdToCallId.delete(prevId);
              break;
            }
          }
          const liveTool = toolCallId
            ? liveTurns
                .get(agentId)
                ?.blocks.find(
                  (b): b is Extract<Block, { kind: 'tool' }> =>
                    b.kind === 'tool' && b.callId === toolCallId,
                )
            : undefined;
          const liveCmd = (() => {
            const inp = liveTool?.input;
            if (inp && typeof inp === 'object') {
              for (const key of ['command', 'cmd', 'script', 'CommandLine']) {
                const v = (inp as Record<string, unknown>)[key];
                if (typeof v === 'string' && v.trim()) return v.trim();
              }
            }
            if (liveTool?.summary && liveTool.summary.trim()) return liveTool.summary.trim();
            return '';
          })();
          const approval: Approval = {
            id: eventId,
            ...(toolCallId ? { callId: toolCallId } : {}),
            sessionId: agentId,
            runId: '',
            createdAt: pendingEvents.get(eventId)?.approval?.createdAt ?? Date.now(),
            kind: 'approval',
            title: '要执行：' + toolName,
            command: liveCmd || rawReason || undefined,
            risk: 'medium',
            summary,
            actions: ['approve', 'reject'],
          };
          pendingEvents.set(eventId, {
            eventId,
            agentId,
            sessionId: agentId,
            kind: 'approval',
            approval,
          });
          if (!alreadyPending) {
            broadcast('approval.requested', { approval });
          }
        }
      },
      {
        onDisconnect: () => {
          eventClientId = '';
        },
      },
    );
  }

  /** 强制重连 $events 并等待新 clientId 与未决 waterfall 重放窗口 */
  async function reconnectEvents(timeoutMs = 2500): Promise<boolean> {
    eventClientId = '';
    const readyPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    startEvents();
    await readyPromise;
    if (!eventClientId) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    return Boolean(eventClientId);
  }

  /** 回答一个 waterfall 事件（clientId 失效时自动重连 $events 并重试一次） */
  async function answerEvent(
    approvalId: string,
    outcome: { kind: 'result'; value?: unknown } | { kind: 'next' },
    resolution?: { decision: 'approve' | 'reject'; by?: string; selected?: string[]; custom?: string },
  ): Promise<boolean> {
    let canonicalId = callIdToEventId.get(approvalId) ?? approvalId;
    let pending = pendingEvents.get(canonicalId);
    if (!pending) return false;

    if (!eventClientId) {
      await reconnectEvents(2500);
      canonicalId = callIdToEventId.get(approvalId) ?? approvalId;
      pending = pendingEvents.get(canonicalId);
      if (!pending || !eventClientId) return false;
    }

    try {
      await client.submitEventResult({ clientId: eventClientId, eventId: pending.eventId, outcome });
    } catch {
      const reconnected = await reconnectEvents(2500);
      if (!reconnected) return false;
      canonicalId = callIdToEventId.get(approvalId) ?? approvalId;
      pending = pendingEvents.get(canonicalId);
      if (!pending || !eventClientId) return false;
      await client.submitEventResult({ clientId: eventClientId, eventId: pending.eventId, outcome });
    }

    pendingEvents.delete(canonicalId);
    answeredQuestionIds.add(canonicalId);
    const linkedCallId = eventIdToCallId.get(canonicalId) ?? questionWaitCallIds.get(canonicalId);
    eventIdToCallId.delete(canonicalId);
    questionWaitCallIds.delete(canonicalId);
    if (linkedCallId) {
      answeredQuestionIds.add(linkedCallId);
      callIdToEventId.delete(linkedCallId);
      pendingQuestions.delete(linkedCallId);
      releaseQuestionWait(linkedCallId);
    }
    const now = Date.now();
    const resolvedPayload = {
      sessionId: pending.sessionId,
      decision: resolution?.decision ?? ('approve' as const),
      by: resolution?.by ?? 'user',
      ...(resolution?.selected ? { selected: resolution.selected } : {}),
      ...(resolution?.custom ? { custom: resolution.custom } : {}),
      at: now,
    };
    broadcast('approval.resolved', { ...resolvedPayload, approvalId: canonicalId });
    if (linkedCallId && linkedCallId !== canonicalId) {
      broadcast('approval.resolved', { ...resolvedPayload, approvalId: linkedCallId });
    }
    return true;
  }

  startEvents();

  /* ---------------- 账号：本机模式下的浏览器 OAuth ---------------- */

  let accountWatchDispose: (() => void) | null = null;

  /** 把宿主给的账号快照收窄成我们协议里的形状（脏数据直接丢掉） */
  function asAccountState(value: unknown): AccountState | null {
    if (!value || typeof value !== 'object') return null;
    const v = value as Record<string, unknown>;
    if (v.status !== 'signed-out' && v.status !== 'credential-stored') return null;
    const rawAttempt = v.attempt;
    const attempt =
      rawAttempt && typeof rawAttempt === 'object'
        ? (() => {
            const a = rawAttempt as Record<string, unknown>;
            if (typeof a.id !== 'string' || typeof a.phase !== 'string') return null;
            return {
              id: a.id,
              phase: a.phase,
              ...(typeof a.authorizeUrl === 'string' ? { authorizeUrl: a.authorizeUrl } : {}),
              ...(typeof a.expiresAt === 'number' ? { expiresAt: a.expiresAt } : {}),
              ...(typeof a.errorCode === 'string' ? { errorCode: a.errorCode } : {}),
            } as AccountState['attempt'];
          })()
        : null;
    const links = (v.links ?? {}) as Record<string, unknown>;
    const rawUser = (v.user ?? v.profile) as Record<string, unknown> | undefined;
    const user = {
      ...(rawUser && typeof rawUser === 'object' && typeof rawUser.phone === 'string'
        ? { phone: rawUser.phone }
        : {}),
      ...(rawUser && typeof rawUser === 'object' && typeof rawUser.phoneNumber === 'string'
        ? { phoneNumber: rawUser.phoneNumber }
        : {}),
      ...(rawUser && typeof rawUser === 'object' && typeof rawUser.maskedPhone === 'string'
        ? { maskedPhone: rawUser.maskedPhone }
        : {}),
      ...(rawUser && typeof rawUser === 'object' && typeof rawUser.email === 'string'
        ? { email: rawUser.email }
        : {}),
      ...(rawUser && typeof rawUser === 'object' && typeof rawUser.name === 'string'
        ? { name: rawUser.name }
        : {}),
      ...(typeof v.phone === 'string' ? { phone: v.phone } : {}),
      ...(typeof v.phoneNumber === 'string' ? { phoneNumber: v.phoneNumber } : {}),
      ...(typeof v.maskedPhone === 'string' ? { maskedPhone: v.maskedPhone } : {}),
      ...(typeof v.email === 'string' ? { email: v.email } : {}),
    };
    return {
      status: v.status,
      attempt,
      links: {
        usageUrl: typeof links.usageUrl === 'string' ? links.usageUrl : 'https://platform.deepseek.com/usage',
        topUpUrl: typeof links.topUpUrl === 'string' ? links.topUpUrl : 'https://platform.deepseek.com/top_up',
      },
      ...(user && Object.keys(user).length > 0 ? { user } : {}),
    };
  }

  /**
   * 订阅宿主上的 `account/watch`。
   *
   * `authorizeUrl` 是 startSignIn 之后才生成的，HTTP 调用当场拿不到，
   * 只能从这个流里收——所以登录过程中界面必须看到它。
   */
  function startAccountWatch(): void {
    if (accountWatchDispose) return;
    accountWatchDispose = client.openStream('account/watch', {}, (value) => {
      const next = asAccountState(value);
      if (!next) return;
      emitAccount(next);
    });
  }

  /**
   * 登录回调必须落在"浏览器够得着"的 loopback 地址上。
   *
   * 本机模式：浏览器和引擎在同一台手机上，用引擎自己的地址就行。
   * 连电脑模式：浏览器在手机上、回调在电脑上，这条路走不通——
   * 那时登录本来也不该由手机发起（用宿主自己的界面登录，手机只读 status）。
   */
  function callbackOrigin(): string | null {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:') return null;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    return `${url.protocol}//${url.hostname}:${url.port || '80'}`;
  }

  /**
   * 浏览器 OAuth 的本地回调中继。
   *
   * 上游 dsh 的 /oauth/callback 只接受 code+state；用户拒绝授权时浏览器会
   * 带 error=access_denied 回来，上游直接 400 并让 attempt 等到 600s 超时。
   * 桥起一个自己的 loopback 端口：成功时把 query 原样转给上游，失败时立刻
   * 调 account/cancelSignIn，让 App 的 1s 轮询马上看到 cancelled。
   */
  let signInRelay: { origin: string; close: () => Promise<void> } | null = null;

  async function signInCallbackOrigin(): Promise<string> {
    const upstreamOrigin = callbackOrigin();
    if (!upstreamOrigin) {
      throw Object.assign(new Error('这个宿主不在这台设备上，没法从手机完成登录'), {
        code: 'unsupported' satisfies ProtocolError['code'],
        hint: '连电脑时请在那台电脑的 dsh 界面里登录；手机只显示登录状态。',
      });
    }
    if (signInRelay) return signInRelay.origin;

    const relay = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || url.pathname !== '/oauth/callback') {
        res.writeHead(404, { 'cache-control': 'no-store' }).end();
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        // 不把 error_description 反射进 HTML；只给一个固定的人话页面。
        void (async () => {
          try {
            const state = await accountRpc<{ attempt?: { id?: string } }>('account/getState', {});
            const attemptId = state?.attempt?.id;
            if (attemptId) await accountRpc('account/cancelSignIn', { attemptId });
          } catch {
            /* 取消失败也让浏览器看到固定页面；App 侧仍会走超时兜底 */
          }
        })();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(
          '<!doctype html><meta charset="utf-8"><title>已取消授权</title>'
            + '<body style="font:16px system-ui;padding:32px">已取消授权，请回到锦囊重新登录。</body>',
        );
        return;
      }

      // 成功：保持 query 原样转发；上游只校验 code/state，不校验 Host。
      const target = new URL('/oauth/callback', upstreamOrigin);
      target.search = url.search;
      void fetch(target, { redirect: 'manual' })
        .then(async (upstream) => {
          const body = Buffer.from(await upstream.arrayBuffer());
          const headers: Record<string, string> = {};
          upstream.headers.forEach((value, key) => {
            if (key === 'content-length' || key === 'transfer-encoding') return;
            headers[key] = value;
          });
          res.writeHead(upstream.status, headers);
          res.end(body);
        })
        .catch(() => {
          if (!res.headersSent) res.writeHead(502, { 'cache-control': 'no-store' });
          res.end('登录回调转发失败，请回到锦囊重试。');
        });
    });

    await new Promise<void>((resolve, reject) => {
      relay.once('error', reject);
      relay.listen(0, '127.0.0.1', () => resolve());
    });
    const address = relay.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    signInRelay = {
      origin: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve) => relay.close(() => resolve())),
    };
    return signInRelay.origin;
  }

  /** 账号 RPC 都要带客户端身份（宿主的平台请求头由它派生） */
  const accountClient = () => ({
    version: '0.1.0',
    locale: 'zh-CN',
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  });

  /** 同一条账号快照只推一次：流和显式广播会重，界面不该因此重渲染 */
  let lastAccountJson = '';
  function emitAccount(account: AccountState): void {
    const json = JSON.stringify(account);
    if (json === lastAccountJson) return;
    lastAccountJson = json;
    broadcast('account.updated', { account });
  }

  /** 老宿主没有账号方法时，把网关的 invocation-unavailable 翻成人话 */
  async function accountRpc<T>(method: string, args: unknown = {}): Promise<T> {
    try {
      return await client.rpc<T>(method, args);
    } catch (err) {
      const message = (err as Error).message ?? '';
      if (message.includes('invocation-unavailable') || message.includes('404')) {
        throw Object.assign(new Error('这个宿主的版本还不支持账号登录'), {
          code: 'unsupported' satisfies ProtocolError['code'],
          hint: '先在上面填 API Key 用着；或者把宿主上的 dsh 升级到支持账号的版本。',
        });
      }
      throw err;
    }
  }

  /* ---------------- 模型提供商（llm-pi-ai） ---------------- */

  type SettingsNamespace = {
    ns: string;
    value?: Record<string, unknown>;
    user?: Record<string, unknown>;
    base?: Record<string, unknown>;
    revision?: number;
  };

  async function describeNamespace(ns: string): Promise<SettingsNamespace | undefined> {
    const d = await client.rpc<{ namespaces?: SettingsNamespace[] }>('settings/describe', {});
    return (d.namespaces ?? []).find((n) => n.ns === ns);
  }

  function normalizeModel(raw: unknown): ProviderModel | null {
    if (!raw || typeof raw !== 'object') return null;
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== 'string' || m.id.length === 0) return null;
    return {
      id: m.id,
      ...(typeof m.name === 'string' ? { name: m.name } : {}),
      ...(typeof m.contextWindow === 'number' ? { contextWindow: m.contextWindow } : {}),
      ...(typeof m.maxTokens === 'number' ? { maxTokens: m.maxTokens } : {}),
    };
  }

  /** 和官方 UI 一致：路由 id → 凭据 ref */
  function keyRefFor(id: string): string {
    return id.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY';
  }

  /** 内置目录（llm/listConfigurableProviders 里挂在 llm-pi-ai 下的那些） */
  let catalogCache: CatalogProvider[] | null = null;
  async function catalogProviders(): Promise<CatalogProvider[]> {
    if (catalogCache) return catalogCache;
    const list = await client.rpc<Array<Record<string, unknown>>>('llm/listConfigurableProviders', {});
    catalogCache = list
      .filter((p) => p.settingsNs === 'llm-pi-ai' && typeof p.provider === 'string')
      .map((p) => {
        const auth = (p.nativeAuth ?? {}) as { env?: unknown };
        return {
          id: String(p.provider),
          displayName: typeof p.displayName === 'string' ? p.displayName : String(p.provider),
          ...(typeof p.defaultBaseURL === 'string' ? { defaultBaseURL: p.defaultBaseURL } : {}),
          ...(Array.isArray(auth.env) ? { env: auth.env.filter((e): e is string => typeof e === 'string') } : {}),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    return catalogCache;
  }

  /** 读 llm-pi-ai 里已添加的提供商，补上目录归属、模型和 Key 状态 */
  async function providerRows(): Promise<ProviderRow[]> {
    const ns = await describeNamespace('llm-pi-ai');
    const providers = (ns?.value?.providers ?? {}) as Record<string, Record<string, unknown>>;
    const catalog = await catalogProviders().catch(() => [] as CatalogProvider[]);
    const catalogById = new Map(catalog.map((c) => [c.id, c]));

    // 目录型提供商的模型来自 modelCatalog（适配器给），自定义渠道的模型存在 settings 里
    const catalog2 = await client
      .rpc<{ groups?: Array<{ id?: string; models?: Array<Record<string, unknown>> }> }>('session/modelCatalog', {})
      .catch(() => ({ groups: [] }));
    const modelsByProvider = new Map<string, ProviderModel[]>();
    for (const group of catalog2.groups ?? []) {
      if (typeof group.id !== 'string') continue;
      modelsByProvider.set(
        group.id,
        (group.models ?? []).map(normalizeModel).filter((m): m is ProviderModel => m != null),
      );
    }

    const rows: ProviderRow[] = Object.entries(providers).map(([id, p]) => {
      const meta = catalogById.get(id);
      const stored = Array.isArray(p.models)
        ? p.models.map(normalizeModel).filter((m): m is ProviderModel => m != null)
        : [];
      return {
        id,
        displayName:
          typeof p.displayName === 'string' && p.displayName.length > 0
            ? p.displayName
            : (meta?.displayName ?? id),
        api: typeof p.api === 'string' ? p.api : 'openai-completions',
        baseURL:
          typeof p.baseURL === 'string' ? p.baseURL : (meta?.defaultBaseURL ?? ''),
        models: stored.length > 0 ? stored : (modelsByProvider.get(id) ?? []),
        ...(typeof p.apiKeyEnv === 'string' && p.apiKeyEnv.length > 0 ? { apiKeyEnv: p.apiKeyEnv } : {}),
        configured: p.apiKeyEnv == null,
        source: meta ? 'catalog' : 'custom',
      };
    });

    const refs = rows.map((r) => r.apiKeyEnv).filter((r): r is string => typeof r === 'string');
    if (refs.length > 0) {
      const status = await client
        .rpc<Record<string, { configured?: boolean }>>('credentials/describe', { refs })
        .catch(() => ({}) as Record<string, { configured?: boolean }>);
      for (const row of rows) {
        if (row.apiKeyEnv) row.configured = status[row.apiKeyEnv]?.configured === true;
      }
    }
    return rows;
  }

  const [presetList, sessionList] = await Promise.all([
    client.listAgentPresets().catch(() => ({ presets: [] as Array<{ id: string; isDefault?: boolean }> })),
    client.listSessions().catch(() => ({ items: [] as RealSessionListItem[] })),
  ]);

  for (const item of sessionList.items) rememberSessionCwd(item);
  console.log(
    `  已连上真 dsh：${sessionList.items.length} 个会话，${presetList.presets.length} 个宿主预设`
      + (sessionCwd ? `，工作区 ${sessionCwd}` : ''),
  );

  const presets = presetList.presets.map((p) => presetFromId(p.id, p.isDefault));
  /**
   * 手机侧的锦囊 id（`light` / 只读 …）和电脑宿主的预设（`standard` / `ptc` …）不是一套。
   * 建会话时遇到不认识的 id 就落到宿主默认预设，别把手机 id 直接塞给 `session/create`。
   */
  const defaultPresetId = presetList.presets.find((p) => p.isDefault)?.id ?? presets[0]?.id ?? '';

  function resolveHostPreset(requested: string | undefined): string {
    const want = String(requested ?? '').trim();
    if (want && presets.some((p) => p.id === want)) return want;
    return defaultPresetId;
  }

  function capabilities(): Capabilities {
    // 桥和引擎都在手机里（baseUrl 是 loopback）时，别把宿主说成"桌面"
    const local = callbackOrigin() !== null;
    return {
      protocol: PROTOCOL_VERSION,
      host: {
        id: hostId,
        kind: hostKind,
        name: identity.name,
        platform: 'dsh-web',
        engineVersion: '0.2.1-rc.5',
        fingerprint: identity.fingerprint,
      },
      events: ['engine.status', 'session.created', 'session.updated', 'account.updated'],
      // 桥实际实现了这些动作；switch_preset 不在内（真宿主没有会话内换预设）
      actions: ['approve', 'reject', 'steer', 'stop', 'create_session'],
      presets,
      workspaces: workspaceList,
      limits: { maxAttachmentMB: 20, maxFetchFileMB: 50 },
    };
  }

  /* ---------------- 实时流：把 assistant-stream 帧翻成我们的事件 ---------------- */

  let followDispose: (() => void) | null = null;
  let followSessionId: string | null = null;
  let liveTurn: Turn | null = null;
  let liveRunId = '';
  /** 每个 assistant-stream 步骤都从 block index 0 重新开始，id 必须带上步骤号才不撞车 */
  let liveStep = 0;
  /** 当前流式步骤在宿主里的真实 step 号；assistant/message 的 content index 按它对齐 */
  let liveStepNo = 0;
  /** 正在流式的回合按会话存一份，sessions.get 时补进快照，避免重进会话看到两份 */
  const liveTurns = new Map<string, Turn>();
  /** 记录每轮真实起始时间（sessions.send 受理或流 start 时），避免出错/重连丢失 durationMs */
  const runStartedAtBySession = new Map<string, number>();
  const stepStartAtBySession = new Map<string, number>();
  const firstDeltaAtBySession = new Map<string, number>();
  const turnTtftMsBySession = new Map<string, number>();
  const turnLlmMsBySession = new Map<string, number>();
  const turnDecodeMsBySession = new Map<string, number>();
  const turnToolMsBySession = new Map<string, number>();
  const blockStartAtById = new Map<string, number>();
  const toolStartAtByCallId = new Map<string, number>();
  const blockIdsBySession = new Map<string, Map<number, string>>();
  const blockIdByIndex = new Map<number, string>();

  function getSessionBlockIds(sid: string): Map<number, string> {
    let map = blockIdsBySession.get(sid);
    if (!map) {
      map = new Map<number, string>();
      blockIdsBySession.set(sid, map);
    }
    return map;
  }
  /** 非流式 assistant/message 可能与流式帧/重连快照重复，按事件指纹去重 */
  const seenAssistant = new Set<string>();
  /** 已收尾的 run，防止迟到的 turn/end 或 assistant/message 把回合重新拉起来 */
  const finishedRuns = new Map<string, Set<string>>();
  /** 还没回答的 ask_user_question，按工具调用 id 存 */
  const pendingQuestions = new Map<string, Approval>();
  /** 每个待回答问题的 attachWait 流，回答后要关掉 */
  const waitStreams = new Map<string, () => void>();
  /** waterfall eventId → ask_user_question 的 wait callId */
  const questionWaitCallIds = new Map<string, string>();

  /**
   * 手机端用户可能锁屏/切后台很久。dsh 的 timed 提问到点会变成 continued，
   * 卡片就消失了；用 userQuestions/attachWait 把等待流挂住，超时也不会丢。
   * 这是 dsh-go 的做法，桥进程活着就一直挂着。
   */
  function claimQuestionWait(sessionId: string, callId: string): void {
    if (!callId || waitStreams.has(callId)) return;
    try {
      waitStreams.set(callId, client.attachWait(sessionId, callId));
    } catch {
      /* 问题已经 continued/结束：不挂也不影响当前卡片 */
    }
  }

  function releaseQuestionWait(...callIds: string[]): void {
    for (const callId of callIds) {
      const close = waitStreams.get(callId);
      if (!close) continue;
      waitStreams.delete(callId);
      try {
        close();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 把 ask_user_question 的工具调用翻成一张"请选择"卡片。
   * 参数形状（实测）：
   *   { questions: [{ id, header?, question, options?: [{label, description?}], multi_select? }] }
   * 目前只取第一个问题——绝大多数场景就是一个问题。
   */
  function questionFromToolCall(sessionId: string, callId: string, argsJson: string): Approval | null {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(argsJson) as Record<string, unknown>;
    } catch {
      return null;
    }
    const list = Array.isArray(args.questions) ? (args.questions as Array<Record<string, unknown>>) : [];
    const q = list[0];
    if (!q) return null;
    const options = Array.isArray(q.options)
      ? (q.options as Array<Record<string, unknown>>)
          .map((o) => ({ label: String(o.label ?? ''), description: typeof o.description === 'string' ? o.description : undefined }))
          .filter((o) => o.label.length > 0)
      : [];
    return {
      id: callId,
      sessionId,
      runId: liveRunId,
      createdAt: Date.now(),
      kind: 'question',
      title: typeof q.header === 'string' && q.header.length > 0 ? q.header : '需要你选一下',
      summary: String(q.question ?? ''),
      risk: 'low',
      actions: [],
      options,
      multiSelect: q.multi_select === true,
      questionId: String(q.id ?? ''),
    };
  }

  function startFollow(sessionId: string): void {
    const sameSession = followSessionId === sessionId;
    if (sameSession && followDispose) {
      liveTurn = liveTurns.get(sessionId) ?? liveTurn;
      liveRunId = liveTurn?.runId ?? liveRunId;
      return;
    }
    // 换会话时保留 liveTurn 与对应会话的 blockId 映射；切走再切回不会丢流式状态
    followDispose?.();
    followDispose = null;
    followSessionId = sessionId;
    liveTurn = liveTurns.get(sessionId) ?? null;
    liveRunId = liveTurn?.runId ?? '';
    const blockIds = getSessionBlockIds(sessionId);
    blockIdByIndex.clear();
    for (const [idx, bId] of blockIds.entries()) {
      blockIdByIndex.set(idx, bId);
    }
    if (!sameSession && !liveTurn) {
      liveStep = 0;
      liveStepNo = 0;
    }

    followDispose = client.follow(sessionId, (value) => {
      try {
        handleFollowValue(sessionId, value);
      } catch {
        /* 单帧出错不影响整条流 */
      }
    });
  }

  function markRunFinished(sessionId: string, runId: string): void {
    if (!runId) return;
    const set = finishedRuns.get(sessionId) ?? new Set<string>();
    set.add(runId);
    finishedRuns.set(sessionId, set);
  }

  function wasRunFinished(sessionId: string, runId: string): boolean {
    return finishedRuns.get(sessionId)?.has(runId) ?? false;
  }

  function reviveRun(sessionId: string, runId: string): void {
    finishedRuns.get(sessionId)?.delete(runId);
  }

  function pruneEmptyLiveBlocks(turn: Turn): void {
    turn.blocks = turn.blocks.filter((block) => {
      if (block.kind !== 'text' && block.kind !== 'thinking') return true;
      return block.text.trim().length > 0 || block.done === true;
    });
  }

  function beginLiveTurn(
    sessionId: string,
    runId: string,
    createdAt: number,
    usage?: Turn['usage'],
  ): Turn {
    const startedAt = runStartedAtBySession.get(sessionId) ?? createdAt;
    runStartedAtBySession.set(sessionId, startedAt);
    liveRunId = runId;
    liveTurn = {
      id: canonicalTurnId(runId),
      runId,
      role: 'assistant',
      createdAt: startedAt,
      blocks: [],
      status: 'streaming',
      ...(usage ? { usage } : {}),
    };
    liveTurns.set(sessionId, liveTurn);
    reviveRun(sessionId, runId);
    broadcast('run.started', { sessionId, runId, turnId: liveTurn.id });
    return liveTurn;
  }

  function finishLiveTurn(
    sessionId: string,
    runIdHint: string | undefined,
    finalReason: 'done' | 'stopped' | 'error',
    errMsg = '',
    usage?: Turn['usage'],
  ): void {
    const turn = liveTurn;
    if (turn) addUsage(turn, usage);
    const runId = turn?.runId ?? runIdHint ?? liveRunId;
    if (runId) markRunFinished(sessionId, runId);
    const startedAt = runStartedAtBySession.get(sessionId) ?? turn?.createdAt;
    const durationMs = typeof startedAt === 'number' ? Math.max(1, Date.now() - startedAt) : undefined;
    runStartedAtBySession.delete(sessionId);
    const ttftMs = turnTtftMsBySession.get(sessionId);
    const llmMs = turnLlmMsBySession.get(sessionId);
    const decodeMs = turnDecodeMsBySession.get(sessionId);
    const toolMs = turnToolMsBySession.get(sessionId);
    stepStartAtBySession.delete(sessionId);
    firstDeltaAtBySession.delete(sessionId);
    turnTtftMsBySession.delete(sessionId);
    turnLlmMsBySession.delete(sessionId);
    turnDecodeMsBySession.delete(sessionId);
    turnToolMsBySession.delete(sessionId);

    const turnMeta = {
      ...(durationMs ? { durationMs } : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(llmMs !== undefined ? { llmMs } : {}),
      ...(decodeMs !== undefined ? { decodeMs } : {}),
      ...(toolMs !== undefined ? { toolMs } : {}),
      ...(turn?.usage?.outputTokens ? { decodeTokens: turn.usage.outputTokens } : {}),
    };

    if (!turn) {
      broadcast('run.finished', {
        sessionId,
        runId: runId || 'run',
        reason: finalReason,
        ...(usage ? { usage } : {}),
        ...(durationMs ? { durationMs } : {}),
        ...(Object.keys(turnMeta).length > 0 ? { meta: turnMeta } : {}),
        ...(errMsg ? { error: errMsg } : {}),
      });
    } else {
      turn.status = finalReason;
      if (finalReason === 'error' && errMsg && turn.blocks.length === 0) {
        turn.blocks.push({
          kind: 'text',
          id: `${runId || 'run'}:live:error`,
          text: `错误：${errMsg}`,
        });
      }
      pruneEmptyLiveBlocks(turn);
      turn.meta = {
        steps: turn.blocks.length,
        durationMs: durationMs ?? Math.max(1, Date.now() - turn.createdAt),
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        ...(llmMs !== undefined ? { llmMs } : {}),
        ...(decodeMs !== undefined ? { decodeMs } : {}),
        ...(toolMs !== undefined ? { toolMs } : {}),
        ...(turn.usage?.outputTokens ? { decodeTokens: turn.usage.outputTokens } : {}),
      };
      let preview = '';
      for (let i = turn.blocks.length - 1; i >= 0; i -= 1) {
        const block = turn.blocks[i];
        if (block && block.kind === 'text' && block.text.trim()) {
          preview = block.text.replace(/\s+/g, ' ').trim().slice(0, 120);
          break;
        }
      }
      broadcast('block.appended', { sessionId, runId: runId || 'run', turn });
      broadcast('run.finished', {
        sessionId,
        runId: runId || 'run',
        reason: finalReason,
        usage: turn.usage ?? usage,
        ...(durationMs ? { durationMs } : {}),
        meta: turn.meta,
        ...(errMsg ? { error: errMsg } : {}),
        ...(preview ? { preview } : {}),
      });
    }

    // 异步刷新一次列表投影，把官方 tokenUsage / sessionStats(tok/s) / contextPressure 推给客户端
    void client
      .listSessions()
      .then(({ items }) => {
        const found = items.find((s) => s.sessionId === sessionId);
        if (found) {
          broadcast('session.updated', {
            session: toSummary(found, workspaceIdFor(found), pinnedSessions.has(sessionId), hostId),
          });
        }
      })
      .catch(() => undefined);

    liveTurns.delete(sessionId);
    blockIdsBySession.delete(sessionId);
    liveTurn = null;
    liveRunId = '';
    liveStepNo = 0;
    blockIdByIndex.clear();
  }

  /**
   * 非流式 assistant/message：真引擎不保证每次都走 assistant-stream 增量。
   * 最终 message.content 是权威全文，用它覆盖同一步骤的流式块；工具调用按 callId 去重。
   */
  function handleAssistantMessage(
    sessionId: string,
    ev: { type?: string; seq?: number; time?: number },
    d: Record<string, unknown>,
  ): void {
    const info = assistantMessageInfo(ev, d);
    if (!info) return;
    const key = `${sessionId}:${info.key}`;
    if (seenAssistant.has(key)) return;

    const hintedRunId = info.runId ?? liveTurn?.runId ?? liveRunId;
    if (hintedRunId && !liveTurn && wasRunFinished(sessionId, hintedRunId)) return;
    seenAssistant.add(key);

    const entries = readContent(info.message.content);
    if (!liveTurn && entries.length === 0 && !info.usage) return;

    if (!liveTurn) {
      const runId = info.runId ?? canonicalRunId(info.turn, crypto.randomUUID())!;
      beginLiveTurn(sessionId, runId, Date.now(), info.usage);
      liveStepNo = info.step;
      blockIdByIndex.clear();
    } else if (info.runId && liveTurn.runId && info.runId !== liveTurn.runId) {
      finishLiveTurn(sessionId, liveTurn.runId, 'done');
      beginLiveTurn(sessionId, info.runId, Date.now(), info.usage);
      liveStepNo = info.step;
      blockIdByIndex.clear();
    } else {
      if (info.runId && !liveTurn.runId) {
        liveTurn.runId = info.runId;
        liveTurn.id = canonicalTurnId(info.runId);
        liveRunId = info.runId;
      }
      liveRunId = liveTurn.runId ?? liveRunId;
      if (info.step >= 0 && info.step !== liveStepNo) {
        liveStepNo = info.step;
        blockIdByIndex.clear();
      }
      addUsage(liveTurn, info.usage);
    }

    const turn = liveTurn;
    if (!turn) return;
    const now = Date.now();
    const stepStart = stepStartAtBySession.get(sessionId);
    const firstDelta = firstDeltaAtBySession.get(sessionId);
    if (typeof stepStart === 'number' && now > stepStart) {
      turnLlmMsBySession.set(sessionId, (turnLlmMsBySession.get(sessionId) ?? 0) + (now - stepStart));
      const decodeAnchor = typeof firstDelta === 'number' && firstDelta >= stepStart ? firstDelta : stepStart;
      if (now > decodeAnchor) {
        turnDecodeMsBySession.set(sessionId, (turnDecodeMsBySession.get(sessionId) ?? 0) + (now - decodeAnchor));
      }
    }
    const runId = turn.runId ?? liveRunId;
    const sameStep = info.step < 0 || info.step === liveStepNo;
    const streamBlockIds = sameStep ? blockIdByIndex : undefined;
    const streamPrefix = sameStep ? `${runId}:live:${liveStep}:` : '';
    const messagePrefix = `${runId}:msg:${info.step}:`;

    const merged = mergeAssistantContent(turn, info.message.content, {
      textBlockId: (index) => `${runId}:msg:${info.step}:b${index}`,
      toolBlockId: (index, callId) =>
        callId ? `${runId}:tool:${callId}` : `${runId}:tool:msg:${info.step}:${index}`,
      streamBlockIds,
      findTextBlock: (entry, index) => {
        const streamId = streamBlockIds?.get(index);
        if (streamId) {
          const found = turn.blocks.find((b) => b.id === streamId);
          if (found && (found.kind === 'text' || found.kind === 'thinking')) return found;
        }
        const sameMessageBlock = turn.blocks.find(
          (b): b is Extract<Block, { kind: 'text' | 'thinking' }> =>
            (b.kind === 'text' || b.kind === 'thinking') &&
            b.kind === entry.kind &&
            b.id === `${messagePrefix}b${index}`,
        );
        if (sameMessageBlock) return sameMessageBlock;
        if (!streamPrefix) return undefined;
        for (let i = turn.blocks.length - 1; i >= 0; i -= 1) {
          const block = turn.blocks[i]!;
          if (block.kind !== entry.kind) continue;
          if (!block.id.startsWith(streamPrefix) && !block.id.startsWith(messagePrefix)) continue;
          if (!block.text || block.text === entry.text) return block;
          if (block.text.length >= 20 && entry.text?.startsWith(block.text)) return block;
        }
        return undefined;
      },
      markDone: true,
    });

    broadcast('block.appended', { sessionId, runId, turn });
    for (const block of merged.updated) {
      broadcast('block.updated', { sessionId, runId, turnId: turn.id, block });
    }
  }

  function handleFollowValue(sessionId: string, value: Record<string, unknown>): void {
    if (process.env.DSH_PALM_DEBUG) {
      const evType = (value as { event?: { type?: string } }).event?.type;
      console.error('[follow]', String(value.type), evType ?? '');
    }
    // 重连/打开 follow 时若回合已在 snapshot 截止前结束，补发终态避免永远卡在"等待模型"
    if (value.type === 'snapshot') {
      const records = Array.isArray((value as { records?: unknown[] }).records)
        ? ((value as { records: RealRecord[] }).records)
        : [];
      const activeTurn = liveTurns.get(sessionId);
      if (activeTurn?.runId && records.length > 0) {
        const endRecord = [...records].reverse().find((rec) => {
          const ev = rec?.event as { type?: string; data?: Record<string, unknown> } | undefined;
          if (ev?.type !== 'turn/end') return false;
          const runId = canonicalRunId(ev.data?.turn);
          return runId === activeTurn.runId;
        });
        if (endRecord) {
          const proj = projectRecords(records, { finalizeUnfinished: true });
          const matched = [...proj.turns].reverse().find((t) => t.role === 'assistant' && t.runId === activeTurn.runId);
          if (matched) {
            liveTurn = { ...activeTurn, blocks: matched.blocks, usage: matched.usage ?? activeTurn.usage };
            liveTurns.set(sessionId, liveTurn);
          }
          handleFollowValue(sessionId, endRecord as unknown as Record<string, unknown>);
        }
      }
      return;
    }
    // 真引擎的事件（turn/end 之类）
    if (value.type === 'event') {
      const ev = (value as { event?: { type?: string; data?: Record<string, unknown> } }).event;
      if (ev?.type === 'session/title') {
        const nextTitle = typeof ev.data?.title === 'string' ? ev.data.title.trim() : '';
        if (nextTitle) {
          void client
            .listSessions()
            .then(({ items }) => {
              const found = items.find((s) => s.sessionId === sessionId);
              if (found) {
                const summary = toSummary(found, undefined, false, hostId);
                summary.title = nextTitle;
                broadcast('session.updated', { session: summary });
              }
            })
            .catch(() => undefined);
        }
        return;
      }
      if (ev?.type === 'assistant/message') {
        handleAssistantMessage(sessionId, ev, (ev.data ?? {}) as Record<string, unknown>);
        return;
      }
      if (ev?.type === 'tool/call') {
        const d = (ev.data ?? {}) as Record<string, unknown>;
        const runId = canonicalRunId(d.turn);
        if (!liveTurn) {
          beginLiveTurn(
            sessionId,
            runId ?? canonicalRunId(d.turn, crypto.randomUUID())!,
            Date.now(),
          );
        } else if (runId && liveTurn.runId && runId !== liveTurn.runId) {
          finishLiveTurn(sessionId, liveTurn.runId, 'done');
          beginLiveTurn(sessionId, runId, Date.now());
        }
        const turn = liveTurn!;
        liveRunId = turn.runId ?? liveRunId;
        const name = String(d.name ?? 'tool');
        const args = summarizeToolArgs(d.arguments);
        const toolInput = compactToolInput(name, d.arguments);
        const callId = typeof d.callId === 'string' ? d.callId : '';
        if (callId && !toolStartAtByCallId.has(callId)) toolStartAtByCallId.set(callId, Date.now());
        const existing = callId
          ? turn.blocks.find(
              (b): b is Extract<Block, { kind: 'tool' }> =>
                b.kind === 'tool' && b.callId === callId,
            )
          : undefined;
        if (existing) {
          if ((!existing.name || existing.name === 'tool') && name) existing.name = name;
          if (!existing.summary) existing.summary = args;
          if (!existing.input && toolInput) existing.input = toolInput;
          broadcast('block.updated', {
            sessionId,
            runId: liveRunId,
            turnId: turn.id,
            block: existing,
          });
          return;
        }
        turn.blocks.push({
          kind: 'tool',
          id: `${liveRunId}:tool:${callId || crypto.randomUUID()}`,
          ...(callId ? { callId } : {}),
          name,
          summary: args,
          state: 'running',
          ...(toolInput ? { input: toolInput } : {}),
        });
        broadcast('block.appended', { sessionId, runId: liveRunId, turn });
        return;
      }
      if (ev?.type === 'tool/result') {
        const d = (ev.data ?? {}) as Record<string, unknown>;
        const msg = (d.message ?? {}) as Record<string, unknown>;
        const callId = String(msg.toolCallId ?? d.callId ?? '');
        const turn = liveTurn;
        if (!turn || !callId) return;
        const text = contentText(msg.content);
        let block = turn.blocks.find(
          (b): b is Extract<Block, { kind: 'tool' }> =>
            b.kind === 'tool' && b.callId === callId,
        );
        const appended = !block;
        if (!block) {
          block = {
            kind: 'tool',
            id: `${liveRunId}:tool:${callId}`,
            callId,
            name: String(msg.name ?? d.name ?? 'tool'),
            summary: '',
            state: 'running',
          };
          turn.blocks.push(block);
        }
        block.state = msg.isError === true ? 'error' : 'done';
        if (text) block.detail = clipToolDetail(text, toolDetailLimitFor(block.name));
        const toolStartedAt = toolStartAtByCallId.get(callId);
        if (toolStartedAt !== undefined) {
          toolStartAtByCallId.delete(callId);
          const dur = Math.max(1, Date.now() - toolStartedAt);
          block.durationMs = dur;
          turnToolMsBySession.set(sessionId, (turnToolMsBySession.get(sessionId) ?? 0) + dur);
        }
        const estTok = estimateToolBlockTokens(block);
        if (estTok > 0) {
          block.tokens = estTok;
          block.estimatedTokens = true;
        }
        if (appended) {
          broadcast('block.appended', { sessionId, runId: liveRunId, turn });
        } else {
          broadcast('block.updated', {
            sessionId,
            runId: liveRunId,
            turnId: turn.id,
            block,
          });
        }
        return;
      }
      if (ev?.type === 'turn/end') {
        // 真引擎的收尾原因：completed / stop / aborted（用户中断）/ stopped / error
        const reason = (ev.data?.reason ?? {}) as Record<string, unknown>;
        const kind = typeof reason.kind === 'string' ? reason.kind : '';
        const finalReason: 'done' | 'stopped' | 'error' =
          kind === 'completed' || kind === 'stop' || kind === ''
            ? 'done'
            : kind === 'aborted' || kind === 'stopped'
              ? 'stopped'
              : 'error';
        const failure = (reason.failure ?? {}) as Record<string, unknown>;
        const errMsg =
          typeof reason.message === 'string' && reason.message.trim()
            ? reason.message.trim()
            : typeof failure.message === 'string' && failure.message.trim()
              ? failure.message.trim()
              : '';
        const runIdHint = canonicalRunId(ev.data?.turn, liveTurn?.runId ?? liveRunId);
        const usage = usageFrom(ev.data?.usage);

        if (runIdHint && !liveTurn && wasRunFinished(sessionId, runIdHint)) return;
        if (liveTurn && runIdHint && liveTurn.runId && liveTurn.runId !== runIdHint) {
          // 旧回合的 turn/end 迟到：只补 run.finished，不误收当前回合
          markRunFinished(sessionId, runIdHint);
          broadcast('run.finished', {
            sessionId,
            runId: runIdHint,
            reason: finalReason,
            ...(errMsg ? { error: errMsg } : {}),
          });
          return;
        }
        if (!liveTurn && finalReason === 'error') {
          const runId = runIdHint ?? canonicalRunId(ev.data?.turn, crypto.randomUUID())!;
          const startedAt = runStartedAtBySession.get(sessionId) ?? Date.now();
          liveRunId = runId;
          liveTurn = {
            id: canonicalTurnId(runId),
            runId,
            role: 'assistant',
            createdAt: startedAt,
            blocks: errMsg
              ? [{ kind: 'text', id: `${runId}:live:error`, text: `错误：${errMsg}` }]
              : [],
            status: 'error',
          };
          liveTurns.set(sessionId, liveTurn);
        }
        finishLiveTurn(sessionId, runIdHint, finalReason, errMsg, usage);
        return;
      }

      return;
    }

    if (value.type !== 'assistant-stream') return;
    const frame = (value as { frame?: Record<string, any> }).frame;
    if (!frame) return;

    if (frame.type === 'start') {
      const runId = canonicalRunId(frame.turn, String(frame.attemptId ?? crypto.randomUUID()))!;
      liveStep += 1;
      liveStepNo = typeof frame.step === 'number' ? frame.step : liveStep;
      const previous = liveTurn && liveTurn.runId === runId ? liveTurn : null;
      const now = Date.now();
      const startedAt = runStartedAtBySession.get(sessionId) ?? previous?.createdAt ?? now;
      runStartedAtBySession.set(sessionId, startedAt);
      stepStartAtBySession.set(sessionId, now);
      firstDeltaAtBySession.delete(sessionId);
      liveRunId = runId;
      liveTurn = {
        id: canonicalTurnId(runId),
        runId,
        role: 'assistant',
        createdAt: startedAt,
        blocks: [],
        status: 'streaming',
        ...(previous?.usage ? { usage: previous.usage } : {}),
      };
      blockIdByIndex.clear();
      getSessionBlockIds(sessionId).clear();
      liveTurns.set(sessionId, liveTurn);
      reviveRun(sessionId, runId);
      broadcast('run.started', { sessionId, runId: liveRunId, turnId: liveTurn.id });
      broadcast('block.appended', { sessionId, runId: liveRunId, turn: liveTurn });
      return;
    }

    if (frame.type !== 'chunk') return;
    if (!liveTurn) {
      liveTurn = liveTurns.get(sessionId) ?? null;
      if (!liveTurn) {
        liveTurn = beginLiveTurn(
          sessionId,
          liveRunId || canonicalRunId(undefined, crypto.randomUUID())!,
          Date.now(),
        );
      }
    }
    const chunk = (frame.chunk ?? {}) as Record<string, any>;
    const index = typeof chunk.index === 'number' ? chunk.index : 0;

    if (chunk.type === 'block-start') {
      const kind = chunk.blockType === 'reasoning' ? 'thinking' : 'text';
      const id = liveBlockId(liveRunId || 'run', liveStep, index);
      blockStartAtById.set(id, Date.now());
      blockIdByIndex.set(index, id);
      getSessionBlockIds(sessionId).set(index, id);
      liveTurn.blocks.push({ kind, id, text: '' } as Block);
      broadcast('block.appended', { sessionId, runId: liveRunId, turn: liveTurn });
      return;
    }

    if (chunk.type === 'reasoning-delta' || chunk.type === 'text-delta') {
      const text = typeof chunk.text === 'string' ? chunk.text : '';
      if (!text) return;
      const now = Date.now();
      if (!firstDeltaAtBySession.has(sessionId)) {
        firstDeltaAtBySession.set(sessionId, now);
        const stepStart = stepStartAtBySession.get(sessionId);
        if (!turnTtftMsBySession.has(sessionId) && typeof stepStart === 'number') {
          turnTtftMsBySession.set(sessionId, Math.max(1, now - stepStart));
        }
      }
      let blockId = blockIdByIndex.get(index) ?? getSessionBlockIds(sessionId).get(index);
      if (!blockId) {
        const kind = chunk.type === 'reasoning-delta' ? 'thinking' : 'text';
        blockId = liveBlockId(liveRunId || 'run', liveStep, index);
        blockStartAtById.set(blockId, now);
        blockIdByIndex.set(index, blockId);
        getSessionBlockIds(sessionId).set(index, blockId);
        liveTurn.blocks.push({ kind, id: blockId, text: '' } as Block);
        broadcast('block.appended', { sessionId, runId: liveRunId, turn: liveTurn });
      }
      const block = liveTurn.blocks.find((b) => b.id === blockId);
      if (block && (block.kind === 'text' || block.kind === 'thinking')) block.text += text;
      broadcast('block.delta', {
        sessionId,
        runId: liveRunId,
        turnId: liveTurn.id,
        blockId,
        op: 'append',
        text,
      });
      return;
    }

    if (chunk.type === 'block-end' && chunk.block) {
      const blockId = blockIdByIndex.get(index) ?? getSessionBlockIds(sessionId).get(index);
      const block = liveTurn.blocks.find((b) => b.id === blockId);
      if (block && (block.kind === 'text' || block.kind === 'thinking')) {
        const finalText = typeof chunk.block.text === 'string' ? chunk.block.text : '';
        if (finalText) block.text = finalText;
        if (block.kind === 'thinking') {
          const bStart = blockId ? blockStartAtById.get(blockId) : undefined;
          if (bStart !== undefined) {
            blockStartAtById.delete(blockId!);
            block.durationMs = Math.max(1, Date.now() - bStart);
          }
          const estTok = estimateTokens(block.text);
          if (estTok > 0) {
            block.tokens = estTok;
            block.estimatedTokens = true;
          }
        }
        broadcast('block.updated', { sessionId, runId: liveRunId, turnId: liveTurn.id, block });
      }
    }
  }

  /** 把用户刚发的话立刻推给客户端（真引擎的 user/message 不走 assistant-stream 那套） */
  function broadcastUserTurn(sessionId: string, text: string): void {
    const turn: Turn = {
      id: 'u-' + crypto.randomUUID(),
      role: 'user',
      createdAt: Date.now(),
      status: 'done',
      blocks: [{ kind: 'text', id: 'b-' + crypto.randomUUID(), text }],
    };
    broadcast('block.appended', { sessionId, runId: 'pending', turn });
  }

  /** 从会话记录里捞出"提了问但还没回答"的调用（重开会话时用） */
  function seedPendingQuestions(sessionId: string, records: RealRecord[]): void {
    const asked = new Map<string, string>(); // callId -> arguments
    const answered = new Set<string>();
    for (const rec of records) {
      const ev = rec?.event as { type?: string; data?: Record<string, unknown> } | undefined;
      if (!ev?.type || !ev.data) continue;
      if (ev.type === 'tool/call' && String(ev.data.name ?? '') === 'ask_user_question') {
        asked.set(String(ev.data.callId ?? ''), String(ev.data.arguments ?? ''));
      }
      if (ev.type === 'tool/result') {
        const msg = (ev.data.message ?? {}) as Record<string, unknown>;
        answered.add(String(msg.toolCallId ?? ev.data.toolCallId ?? ''));
      }
    }
    for (const [callId, argsJson] of asked) {
      if (answered.has(callId) || answeredQuestionIds.has(callId) || pendingQuestions.has(callId) || callIdToEventId.has(callId)) {
        continue;
      }
      const approval = questionFromToolCall(sessionId, callId, argsJson);
      if (!approval) continue;
      pendingQuestions.set(callId, approval);
      claimQuestionWait(sessionId, callId);
    }
  }

  type HandlerContext = {
    /** 这次请求是不是从本机 loopback 发来的 */
    localClient: boolean;
  };
  type Handler<M extends Method> = (params: RequestParams[M], ctx: HandlerContext) => Promise<unknown>;
  const unsupported = (name: string): never => {
    throw Object.assign(new Error(`${name} 在真引擎桥上还没实现`), {
      code: 'unsupported' satisfies ProtocolError['code'],
    });
  };

  type RoutableCatalog = {
    routableProviders?: string[];
    groups?: Array<{
      id?: string;
      models?: Array<{
        id?: string;
        reasoning?: { efforts?: Array<{ id?: string }>; defaultEffort?: string };
      }>;
    }>;
  };

  /** 完整引擎默认优先采用 low 推理等级（只要该模型支持 low），避免首开直接拉到 High。 */
  function resolveFullDefaultEffort(
    efforts: Array<{ id?: string }> | undefined,
    rawDefault: unknown,
  ): string | undefined {
    const ids = (efforts ?? [])
      .map((e) => (typeof e.id === 'string' ? e.id : ''))
      .filter((id) => id.length > 0);
    if (ids.includes('low')) return 'low';
    if (typeof rawDefault === 'string' && rawDefault.length > 0) return rawDefault;
    return undefined;
  }

  /** dsh 的 default 可能指向不可路由的 provider（deepseek-official 需要 API Key），
   *  但账号登录后真正可路由的是 deepseek-account；这里选 catalog 里第一个可路由模型。 */
  async function pickRoutableModel(): Promise<{
    provider: string;
    model: string;
    reasoningEffort?: string;
  } | null> {
    try {
      const catalog = await client.rpc<RoutableCatalog>('session/modelCatalog', {});
      const routable = new Set(catalog.routableProviders ?? []);
      for (const group of catalog.groups ?? []) {
        if (typeof group.id !== 'string' || !routable.has(group.id)) continue;
        const item = group.models?.[0];
        if (!item || typeof item.id !== 'string') continue;
        const preferredEffort = resolveFullDefaultEffort(
          item.reasoning?.efforts,
          item.reasoning?.defaultEffort,
        );
        return {
          provider: group.id,
          model: item.id,
          ...(preferredEffort ? { reasoningEffort: preferredEffort } : {}),
        };
      }
    } catch {
      // 目录拿不到就不改模型，让 dsh 自己报原错误
    }
    return null;
  }

  const routableCheckedSessions = new Set<string>();

  /** 老会话可能已经存了 deepseek-official；发消息前纠正一次，否则会报 MISSING_CREDENTIAL。 */
  async function ensureRoutableModel(sessionId: string): Promise<void> {
    if (routableCheckedSessions.has(sessionId)) return;
    try {
      await Promise.race([
        (async () => {
          const catalog = await client.rpc<RoutableCatalog>('session/modelCatalog', {});
          const routable = new Set(catalog.routableProviders ?? []);
          const { items } = await client.listSessions();
          const item = items.find((s) => s.sessionId === sessionId);
          const current = (item as { projections?: { values?: { modelSelection?: { next?: { provider?: string } } } } } | undefined)
            ?.projections?.values?.modelSelection?.next;
          if (current?.provider && routable.has(current.provider)) {
            routableCheckedSessions.add(sessionId);
            return;
          }
          const selection = await pickRoutableModel();
          if (!selection) return;
          await client.rpc('session/selectModel', {
            request: {
              sessionId,
              provider: selection.provider,
              model: selection.model,
              ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
            },
          });
          routableCheckedSessions.add(sessionId);
        })(),
        new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
      ]);
    } catch {
      // 尽力而为；失败时保留原始报错
    }
  }

  const handlers: { [M in Method]: Handler<M> } = {
    'capabilities.get': async () => capabilities(),

    'events.since': async ({ sinceSeq, sessionId }) => {
      const targetSeq = Number.isFinite(sinceSeq) ? Math.max(0, Math.trunc(sinceSeq)) : 0;
      const oldest = eventBuffer[0]?.seq ?? seq;
      const truncated = targetSeq > seq || (eventBuffer.length > 0 && targetSeq < oldest - 1);
      const events = truncated
        ? []
        : eventBuffer.filter((ev) => {
            if (ev.seq <= targetSeq) return false;
            if (!sessionId) return true;
            const sid = eventSessionId(ev.data);
            return !sid || sid === sessionId;
          });
      return { events, latestSeq: seq, truncated };
    },

    /**
     * 官方 Web 前端的入口 + token（M2.1）。
     * 只有「连桥的客户端在本机 loopback」且「上游 dsh 也在 loopback」才下发；
     * 远程配对进来的客户端拿不到 token，明确 unsupported。
     */
    'web.session': async (_params, ctx) => {
      if (!ctx.localClient) {
        throw new WebFrontendError(
          'unsupported',
          '官方 Web 入口只在本机提供：远程连接不接收 Web token',
          '请在手机 App（本机完整引擎）里打开实验室；远程宿主请直接在电脑浏览器访问。',
        );
      }
      return buildWebFrontendEndpoint(options.baseUrl, options.token);
    },

    'sessions.list': async () => {
      const { items } = await client.listSessions();
      for (const item of items) rememberSessionCwd(item);
      const sessions = items
        .filter(
          (item) =>
            !tombstones.has(item.sessionId) &&
            !archivedSessions.has(item.sessionId) &&
            !isEmptyUnnamedSession(item),
        )
        .map((item) => toSummary(item, workspaceIdFor(item), pinnedSessions.has(item.sessionId), hostId))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return { sessions };
    },

    'sessions.get': async ({ sessionId }) => {
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item || tombstones.has(sessionId)) {
        throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      }

      const snap = await client.snapshot(sessionId);
      const records = (snap?.records ?? []) as RealRecord[];
      const proj = projectRecords(records, { finalizeUnfinished: !item.running });
      if (!item.running) {
        liveTurns.delete(sessionId);
        blockIdsBySession.delete(sessionId);
      }
      const live = item.running ? liveTurns.get(sessionId) : undefined;

      const detail: SessionDetail = {
        ...toSummary(item, workspaceIdFor(item), pinnedSessions.has(sessionId), hostId),
        turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
        contract: { tools: [], net: 'allow' },
      };
      if (snap?.header?.agentPreset) detail.presetId = snap.header.agentPreset;
      if (proj.title) {
        detail.title = proj.title;
      } else if (detail.title === '(未命名会话)') {
        const derived = fallbackTitleFromTurns(detail.turns);
        if (derived) detail.title = derived;
      }
      const currentPermission = item.projections?.values?.permissions?.currentValue;
      if (typeof currentPermission === 'string') detail.permission = currentPermission;
      const modelSel = item.projections?.values?.modelSelection;
      const chosen = modelSel?.next ?? modelSel?.lastUsed;
      if (chosen?.provider && chosen?.model) {
        detail.model = {
          provider: String(chosen.provider),
          model: String(chosen.model),
          ...(typeof chosen.reasoningEffort === 'string' ? { reasoningEffort: chosen.reasoningEffort } : {}),
        };
      }

      // 桥重启后 live pendingQuestions 会清空；从会话记录里补回"提了问但还没有
      // tool/result"的卡片。answered 集合会跳过已经答过/已超时的调用，不会重复弹。
      seedPendingQuestions(sessionId, records);

      // 有未决审批/提问时，detail 也要是等待态，并把卡片块补进回合（按 id/callId 去重）
      const pendingByKey = new Map<string, Approval>();
      for (const p of pendingEvents.values()) {
        if (p.approval && p.approval.sessionId === sessionId) {
          pendingByKey.set(p.approval.id, p.approval);
        }
      }
      for (const q of pendingQuestions.values()) {
        if (q.sessionId !== sessionId) continue;
        if (callIdToEventId.has(q.id) || pendingByKey.has(q.id)) continue;
        pendingByKey.set(q.id, q);
      }
      const pending = [...pendingByKey.values()];
      if (pending.length > 0) {
        let turns = detail.turns.slice();
        for (const a of pending) {
          const block: Block = {
            kind: 'approval',
            id: 'ap-' + a.id,
            approvalId: a.id,
            snapshot: a,
          };
          let placed = false;
          for (let i = turns.length - 1; i >= 0; i--) {
            const turn = turns[i]!;
            if (turn.role !== 'assistant') continue;
            const existingIdx = turn.blocks.findIndex(
              (b) =>
                b.kind === 'approval' &&
                (b.approvalId === a.id || (a.callId ? b.approvalId === a.callId : false)),
            );
            if (existingIdx >= 0) {
              const existingBlock = turn.blocks[existingIdx] as Extract<Block, { kind: 'approval' }>;
              if (!existingBlock.snapshot?.resolution) {
                const updatedBlocks = turn.blocks.slice();
                updatedBlocks[existingIdx] = {
                  ...existingBlock,
                  approvalId: a.id,
                  snapshot: a,
                };
                turns[i] = { ...turn, blocks: updatedBlocks };
              }
              placed = true;
              break;
            }
            turns[i] = { ...turn, blocks: [...turn.blocks, block] };
            placed = true;
            break;
          }
          if (!placed) {
            turns.push({
              id: canonicalTurnId('approval:' + a.id),
              runId: 'approval:' + a.id,
              role: 'assistant',
              createdAt: Date.now(),
              blocks: [block],
              status: 'streaming',
            });
          }
        }
        detail.turns = turns;
        detail.status = 'waiting_approval';
      }

      // 打开（或切换）这个会话的实时流，之后的新回合会以事件形式推给客户端
      startFollow(sessionId);
      return { session: detail };
    },

    // 真引擎建会话：工作区由客户端指定；没给才回退到默认/已有工作区
    'sessions.create': async ({ presetId, title, workspaceId: requestedWorkspaceId }) => {
      const agentPreset = resolveHostPreset(presetId);
      let selectedWorkspaceId = String(requestedWorkspaceId ?? '').trim();
      let workspaceTitle = '';

      // 轻引擎的合成 id `'workspace'` 只在轻引擎内部有效，不能透传给 dsh
      if (
        selectedWorkspaceId === 'workspace' &&
        !workspaceViews.some((view) => view.workspaceId === 'workspace')
      ) {
        selectedWorkspaceId = '';
      }

      if (selectedWorkspaceId) {
        if (workspaceViews.length === 0) await refreshWorkspaces().catch(() => []);
        const known = workspaceViews.find((view) => view.workspaceId === selectedWorkspaceId);
        workspaceTitle = known?.title ?? known?.path ?? '';
      } else {
        // dsh 在已有会话或删除过默认工作区时，workspace/initializeDefault 会合法返回 undefined
        const ws = await client
          .rpc<{ workspace?: { workspaceId?: string; title?: string } } | undefined>(
            'workspace/initializeDefault',
            {},
          )
          .catch(() => undefined);
        const initId = ws?.workspace?.workspaceId ? String(ws.workspace.workspaceId) : '';
        if (initId) {
          selectedWorkspaceId = initId;
          workspaceTitle = ws?.workspace?.title ?? '';
        } else {
          const views =
            workspaceViews.length > 0
              ? workspaceViews
              : await refreshWorkspaces().catch(() => [] as WorkspaceView[]);
          const activeRoot = activeWorkspaceRoot();
          const preferred =
            views.find((view) => view.workspaceId && view.path === activeRoot) ??
            views.find((view) => Boolean(view.workspaceId));
          if (preferred?.workspaceId) {
            selectedWorkspaceId = String(preferred.workspaceId);
            workspaceTitle = preferred.title ?? preferred.path ?? '';
          } else {
            const fallbackDir = activeRoot
              ? resolve(activeRoot)
              : resolve(workspaceRoot, 'deepseek-harness');
            await mkdir(fallbackDir, { recursive: true });
            const created = await client
              .rpc<{ workspace?: WorkspaceView } | undefined>('workspace/create', {
                request: { path: fallbackDir },
              })
              .catch(() => undefined);
            const createdView = created?.workspace;
            if (createdView?.workspaceId) {
              selectedWorkspaceId = String(createdView.workspaceId);
              workspaceTitle = String(createdView.title ?? createdView.path ?? '');
              workspaceViews = [
                ...workspaceViews.filter((item) => item.workspaceId !== selectedWorkspaceId),
                createdView,
              ];
              rebuildWorkspaceIndex(workspaceViews);
              if (createdView.path) workspaceIdByPath.set(createdView.path, selectedWorkspaceId);
              workspaceList = [
                ...workspaceList.filter((item) => item.id !== selectedWorkspaceId),
                {
                  id: selectedWorkspaceId,
                  name: workspaceTitle || fallbackDir,
                  root: String(createdView.path ?? fallbackDir),
                  presetIds: [],
                },
              ];
            }
          }
        }
      }

      if (!selectedWorkspaceId) {
        throw Object.assign(
          new Error('未能初始化工作区：请在侧栏「工作区」里新建或选择一个工作区后重试。'),
          { code: 'internal' satisfies ProtocolError['code'] },
        );
      }
      const sessionId = 'session-' + crypto.randomUUID();
      try {
        await client.rpc('session/create', {
          request: {
            workspaceId: selectedWorkspaceId,
            sessionId,
            ...(agentPreset ? { agentPreset } : {}),
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('agent-preset/not-found')) {
          const known = presets.map((preset) => preset.id).join(' / ') || '（电脑宿主没有预设）';
          throw Object.assign(new Error(`电脑宿主没有锦囊「${presetId}」，可用：${known}`), {
            code: 'bad_request' satisfies ProtocolError['code'],
          });
        }
        throw error;
      }
      workspaceIdBySession.set(sessionId, selectedWorkspaceId);
      const selection = await pickRoutableModel();
      if (selection) {
        await client
          .rpc('session/selectModel', {
            request: {
              sessionId,
              provider: selection.provider,
              model: selection.model,
              ...(selection.reasoningEffort
                ? { reasoningEffort: selection.reasoningEffort }
                : {}),
            },
          })
          .then(() => {
            routableCheckedSessions.add(sessionId);
          })
          .catch(() => undefined);
      }
      const session: SessionSummary = {
        id: sessionId,
        title: title ?? '新会话',
        presetId: agentPreset || presetId,
        workspaceId: selectedWorkspaceId,
        hostId,
        status: 'idle',
        updatedAt: Date.now(),
        unread: 0,
        preview: workspaceTitle,
      };
      broadcast('session.created', { session });
      return { session };
    },

    'sessions.import': async () => {
      // M2.2：真 dsh 没有公开的事件导入 API，不能假装原生回放。
      // App 只能把结构化 replay 渲染进 seed 文本后走 sessions.send。
      throw Object.assign(new Error('完整引擎不支持原生事件导入'), {
        code: 'unsupported' satisfies ProtocolError['code'],
        hint: '交接包已降级为 seed 文本；需要原生回放请等真宿主提供导入接口',
      });
    },

    'sessions.appendImport': async () => {
      // 自动回轻的落地端是轻引擎；完整引擎只持有正文，不做原生导入。
      throw Object.assign(new Error('完整引擎不支持原地追加导入'), {
        code: 'unsupported' satisfies ProtocolError['code'],
        hint: '自动回轻由轻引擎的 sessions.appendImport 完成；完整引擎只提供 sessions.get 快照',
      });
    },

    'sessions.compact': async ({ sessionId }) => {
      try {
        await client.rpc('commands/execute', {
          agentId: sessionId,
          line: '/compact',
          submittedAttachments: [],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/nothing|short|empty|不需要|过短/i.test(msg)) {
          const { items } = await client.listSessions();
          const item = items.find((s) => s.sessionId === sessionId);
          if (!item) throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
          const snap = await client.snapshot(sessionId);
          const proj = projectRecords((snap?.records ?? []) as RealRecord[], { finalizeUnfinished: !item.running });
          const live = liveTurns.get(sessionId);
          const detail: SessionDetail = {
            ...toSummary(item, undefined, false, hostId),
            turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
            contract: { tools: [], net: 'allow' },
          };
          return { session: detail, compacted: false, removed: 0 };
        }
        throw Object.assign(new Error('完整引擎不支持手动压缩'), {
          code: 'unsupported' satisfies ProtocolError['code'],
          hint: '完整引擎由 DSH 自动压缩上下文',
        });
      }
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      const snap = await client.snapshot(sessionId);
      const proj = projectRecords((snap?.records ?? []) as RealRecord[], { finalizeUnfinished: !item.running });
      const live = liveTurns.get(sessionId);
      const detail: SessionDetail = {
        ...toSummary(item, undefined, false, hostId),
        turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
        contract: { tools: [], net: 'allow' },
      };
      return { session: detail, compacted: true, removed: 0 };
    },

    // 真引擎的发消息：session/prompt。mode=queue 排队，steer 立刻插入当前回合。
    'sessions.send': async ({ sessionId, text, attachments, files }) => {
      const recordedHere = !runStartedAtBySession.has(sessionId) && !liveTurns.has(sessionId);
      if (recordedHere) runStartedAtBySession.set(sessionId, Date.now());
      try {
        startFollow(sessionId);
        await ensureRoutableModel(sessionId);
        const cleanText = text.trim();
        const attList = attachments ?? [];
        const fileList = files ?? [];
        // 附件由原生收件复制进 workspace/uploads，这里只把 /root/work 下的路径告诉模型，
        // 不再走 fileUploads/upload 的 base64（旧客户端的 receipts 继续兼容）。
        const promptText = promptWithProotFiles(cleanText, fileList);
        broadcastUserTurn(sessionId, userDisplayText(cleanText, text, attList.length + fileList.length));
        const parts: Array<Record<string, unknown>> = [
          { type: 'text', text: promptText.length > 0 ? promptText : '请查看并处理我上传的附件。' },
        ];
        for (const receiptId of attList) parts.push({ type: 'file', receiptId });
        await client.rpc('session/prompt', {
          request: {
            requestId: crypto.randomUUID(),
            sessionId,
            mode: 'queue',
            content: parts,
          },
        });
        return { accepted: true as const, runId: crypto.randomUUID() };
      } catch (err) {
        if (recordedHere && !liveTurns.has(sessionId)) {
          runStartedAtBySession.delete(sessionId);
        }
        throw err;
      }
    },

    'sessions.steer': async ({ sessionId, text, attachments, files }) => {
      startFollow(sessionId);
      const cleanText = text.trim();
      const attList = attachments ?? [];
      const fileList = files ?? [];
      const promptText = promptWithProotFiles(cleanText, fileList);
      broadcastUserTurn(sessionId, userDisplayText(cleanText, text, attList.length + fileList.length));
      // DSH 的 `mode=steer` 是投递到 next-step：它不会中断正在执行的工具，
      // 但也不会丢消息。不要在这里先 cancel——真机验证 cancel 会让模型把
      // 整轮（包括已经跑过的 bash）重做一遍，反而更差。
      const parts: Array<Record<string, unknown>> = [
        { type: 'text', text: promptText.length > 0 ? promptText : '请查看并处理我上传的附件。' },
      ];
      for (const receiptId of attList) parts.push({ type: 'file', receiptId });
      await client.rpc('session/prompt', {
        request: {
          requestId: crypto.randomUUID(),
          sessionId,
          mode: 'steer',
          content: parts,
        },
      });
      return { accepted: true as const };
    },
    // 中断当前回合：session/cancel
    'sessions.stop': async ({ sessionId }) => {
      await client.rpc('session/cancel', { request: { sessionId } });
      const now = Date.now();
      const resolvedIds = new Set<string>();
      const emitCancelled = (approvalId: string): void => {
        if (!approvalId || resolvedIds.has(approvalId)) return;
        resolvedIds.add(approvalId);
        broadcast('approval.resolved', {
          sessionId,
          approvalId,
          decision: 'reject',
          by: 'user',
          custom: 'cancelled',
          at: now,
        });
      };
      for (const [id, event] of pendingEvents) {
        if (event.sessionId !== sessionId) continue;
        pendingEvents.delete(id);
        emitCancelled(id);
        const linkedCallId = eventIdToCallId.get(id) ?? questionWaitCallIds.get(id);
        eventIdToCallId.delete(id);
        questionWaitCallIds.delete(id);
        if (linkedCallId) {
          callIdToEventId.delete(linkedCallId);
          releaseQuestionWait(linkedCallId);
          emitCancelled(linkedCallId);
        }
      }
      for (const [id, question] of pendingQuestions) {
        if (question.sessionId !== sessionId) continue;
        pendingQuestions.delete(id);
        releaseQuestionWait(id);
        emitCancelled(id);
      }
      return { accepted: true as const };
    },
    'sessions.setPreset': async () => unsupported('sessions.setPreset'),
    // 交接只从轻引擎发起；完整引擎侧没有可回退的历史。
    // TODO(1.4): 真宿主侧交接（跨设备）后置。
    'sessions.handoff': async () => unsupported('sessions.handoff'),

    'sessions.rename': async ({ sessionId, title }) => {
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        throw Object.assign(new Error('标题不能为空'), { code: 'bad_request' satisfies ProtocolError['code'] });
      }
      await client.rpc('session/rename', { request: { sessionId, title: trimmed } });
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      const snap = await client.snapshot(sessionId);
      const proj = projectRecords((snap?.records ?? []) as RealRecord[], {
        finalizeUnfinished: !item.running,
      });
      const live = liveTurns.get(sessionId);
      return {
        session: {
          ...toSummary(item, workspaceIdFor(item), pinnedSessions.has(sessionId), hostId),
          turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
          contract: { tools: [], net: 'allow' },
        },
      };
    },

    'sessions.pin': async ({ sessionId, pinned }) => {
      await client.rpc(pinned ? 'workspace/pinSession' : 'workspace/unpinSession', { sessionId });
      if (pinned) pinnedSessions.add(sessionId);
      else pinnedSessions.delete(sessionId);
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (item) {
        broadcast('session.updated', {
          session: toSummary(item, workspaceIdFor(item), pinnedSessions.has(sessionId), hostId),
        });
      }
      return { ok: true as const };
    },

    'sessions.archive': async ({ sessionId, archived }) => {
      await client.rpc(archived ? 'workspace/archiveSession' : 'workspace/unarchiveSession', {
        sessionId,
        ...(archived ? { stopActivity: true } : {}),
      });
      if (archived) archivedSessions.add(sessionId);
      else archivedSessions.delete(sessionId);
      return { ok: true as const };
    },

    'sessions.delete': async ({ sessionId }) => {
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) {
        throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      }
      const pending = [...pendingEvents.values()].some((event) => event.sessionId === sessionId)
        || [...pendingQuestions.values()].some((question) => question.sessionId === sessionId);
      if (item.running || pending) {
        throw Object.assign(new Error('这个会话正在运行，先停止再删除'), {
          code: 'bad_request' satisfies ProtocolError['code'],
        });
      }

      const cwd = item.projections?.values?.workingDirectory ?? item.cwd ?? '';
      const dir = (await sessionDirFor(dshHome, cwd, sessionId)) ?? (await findSessionDir(dshHome, sessionId));
      if (dir) await deleteSessionDir(dir);

      // 上游没有 delete API：用 tombstone 立刻从列表/详情/搜索里隐藏；
      // 目录删掉后即使宿主内存里还留着会话，也不会再被写回。
      tombstones.add(sessionId);
      workspaceIdBySession.delete(sessionId);
      pinnedSessions.delete(sessionId);
      archivedSessions.delete(sessionId);
      liveTurns.delete(sessionId);
      finishedRuns.delete(sessionId);
      if (followSessionId === sessionId) {
        followDispose?.();
        followDispose = null;
        followSessionId = null;
        liveTurn = null;
      }
      for (const [id, event] of pendingEvents) {
        if (event.sessionId === sessionId) pendingEvents.delete(id);
      }
      for (const [id, question] of pendingQuestions) {
        if (question.sessionId === sessionId) pendingQuestions.delete(id);
      }
      return { ok: true as const };
    },

    'sessions.search': async ({ query, limit }) => {
      const q = query.trim().toLowerCase();
      if (!q) {
        throw Object.assign(new Error('搜索词不能为空'), { code: 'bad_request' satisfies ProtocolError['code'] });
      }
      if (q.length > 100) {
        throw Object.assign(new Error('搜索词太长'), { code: 'bad_request' satisfies ProtocolError['code'] });
      }
      const max = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50);
      const { items } = await client.listSessions();
      const rawMap = new Map(items.map((item) => [item.sessionId, item]));
      const results = await searchIndex.search({
        query: q,
        limit: max,
        tombstones,
        items: items.map((item) => {
          const summary = toSummary(item, workspaceIdFor(item), pinnedSessions.has(item.sessionId), hostId);
          return {
            sessionId: item.sessionId,
            title: summary.title,
            updatedAt: item.updatedAt,
            running: Boolean(item.running),
          };
        }),
        resolveLog: async (searchable) => {
          const raw = rawMap.get(searchable.sessionId);
          if (!raw) return null;
          const cwd = raw.projections?.values?.workingDirectory ?? raw.cwd ?? '';
          const dir =
            (await sessionDirFor(dshHome, cwd, raw.sessionId)) ?? (await findSessionDir(dshHome, raw.sessionId));
          if (!dir) return null;
          return latestSessionLog(dir);
        },
        readLogBuffer: readSessionLogFile,
      });
      return { results };
    },

    'sessions.rewind': async ({ sessionId, turnId }) => {
      const result = (await handlers['sessions.get']({ sessionId }, {} as HandlerContext)) as {
        session: SessionDetail;
      };
      const session = result.session;
      const turnIndex = session.turns.findIndex((t: Turn) => t.id === turnId);
      if (turnIndex >= 0) {
        session.turns = session.turns.slice(0, turnIndex);
      }
      return { session };
    },

    'shell.run': async ({ command }) => {
      const text = String(command ?? '');
      if (!text.trim()) {
        throw Object.assign(new Error('命令不能为空'), { code: 'bad_request' satisfies ProtocolError['code'] });
      }
      if (text.length > 2_000) {
        throw Object.assign(new Error('命令太长（最多 2000 字）'), {
          code: 'bad_request' satisfies ProtocolError['code'],
        });
      }
      const mount = await createWorkspaceMount({
        backend: makeNodeBackend(activeWorkspaceRoot()),
        readOnly: true,
      });
      const runner = new ShellRunnerClass({
        fs: mount.fs,
        cwd: '/workspace',
        timeoutMs: 15_000,
        maxOutputChars: 20_000,
        beforeRun: () => mount.workspace.refreshIndex(),
      });
      const result = await runner.run(text);
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        ms: result.ms,
        timedOut: result.timedOut,
        truncated: result.truncated,
      };
    },

    'workspaces.list': async () => {
      await refreshWorkspaces();
      return { workspaces: workspaceList };
    },

    'workspaces.create': async ({ path }) => {
      const raw = String(path ?? '').trim();
      if (!raw) {
        throw Object.assign(new Error('工作区名称不能为空'), { code: 'bad_request' satisfies ProtocolError['code'] });
      }
      const rootPath = resolve(workspaceRoot);
      const absolute = raw.startsWith('/') ? resolve(raw) : resolve(rootPath, raw);
      try {
        await stat(absolute);
      } catch {
        // 手机上的新工作区只允许落在 /root/work 下；其他路径必须是已存在的目录。
        if (absolute !== rootPath && !absolute.startsWith(rootPath + sep)) {
          throw Object.assign(new Error('新工作区路径必须在工作区根目录下'), {
            code: 'bad_request' satisfies ProtocolError['code'],
          });
        }
        await mkdir(absolute, { recursive: true });
      }
      const created = await client.rpc<{ workspace?: WorkspaceView } | undefined>(
        'workspace/create',
        { request: { path: absolute } },
      );
      const view = created?.workspace ?? {};
      const workspace: Workspace = {
        id: String(view.workspaceId ?? ''),
        name: String(view.title ?? view.path ?? absolute),
        root: String(view.path ?? absolute),
        presetIds: [],
      };
      if (!workspace.id) {
        throw Object.assign(new Error('宿主没有返回新工作区信息'), {
          code: 'internal' satisfies ProtocolError['code'],
        });
      }
      if (workspace.id) {
        workspaceViews = [...workspaceViews.filter((item) => item.workspaceId !== workspace.id), view];
        rebuildWorkspaceIndex(workspaceViews);
        workspaceIdByPath.set(workspace.root, workspace.id);
        workspaceList = [...workspaceList.filter((item) => item.id !== workspace.id), workspace];
      }
      return { workspace };
    },
    'workspaces.rename': async ({ workspaceId, title }) => {
      const cleanTitle = String(title ?? '').trim();
      if (!workspaceId || !cleanTitle) {
        throw Object.assign(new Error('工作区 ID 和新名称不能为空'), {
          code: 'bad_request' satisfies ProtocolError['code'],
        });
      }
      const res = await client.rpc<{ workspace?: WorkspaceView } | undefined>('workspace/rename', {
        request: { workspaceId, title: cleanTitle },
      });
      const view = res?.workspace ?? {};
      const id = String(view.workspaceId ?? workspaceId);
      const workspace: Workspace = {
        id,
        name: String(view.title ?? cleanTitle),
        root: String(view.path ?? workspaceList.find((w) => w.id === id)?.root ?? ''),
        presetIds: [],
      };
      workspaceViews = workspaceViews.map((item) => (item.workspaceId === id ? { ...item, ...view, title: workspace.name } : item));
      rebuildWorkspaceIndex(workspaceViews);
      workspaceList = workspaceList.map((item) => (item.id === id ? workspace : item));
      return { workspace };
    },
    'workspaces.delete': async ({ workspaceId }) => {
      if (!workspaceId) {
        throw Object.assign(new Error('工作区 ID 不能为空'), {
          code: 'bad_request' satisfies ProtocolError['code'],
        });
      }
      await client.rpc<{ deleted?: boolean }>('workspace/delete', {
        request: { workspaceId },
      });
      workspaceViews = workspaceViews.filter((item) => item.workspaceId !== workspaceId);
      rebuildWorkspaceIndex(workspaceViews);
      workspaceList = workspaceList.filter((item) => item.id !== workspaceId);
      return { deleted: true as const };
    },
    'workspaces.reorder': async ({ workspaceId, beforeWorkspaceId }) => {
      if (!workspaceId) {
        throw Object.assign(new Error('工作区 ID 不能为空'), {
          code: 'bad_request' satisfies ProtocolError['code'],
        });
      }
      const res = await client.rpc<{ workspaceIds?: string[] } | undefined>('workspace/insertBefore', {
        request: { workspaceId, ...(beforeWorkspaceId ? { beforeWorkspaceId } : {}) },
      });
      const workspaceIds = Array.isArray(res?.workspaceIds)
        ? res.workspaceIds.filter((id): id is string => typeof id === 'string')
        : workspaceList.map((w) => w.id);
      if (workspaceIds.length > 0) {
        const rank = new Map(workspaceIds.map((id, idx) => [id, idx]));
        workspaceList = [...workspaceList].sort(
          (a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999),
        );
      }
      return { workspaceIds };
    },
    'attachments.upload': async ({ sessionId, data, name }) => {
      const cleanBase64 = data.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      const value = await client.rpc<{ receiptId?: string; file?: { name?: string } }>('fileUploads/upload', {
        agentId: sessionId,
        request: { data: cleanBase64, ...(name ? { name } : {}) },
      });
      const receiptId = String(value.receiptId ?? '');
      if (!receiptId) throw Object.assign(new Error('宿主没有返回上传回执'), { code: 'internal' satisfies ProtocolError['code'] });
      return { receiptId, ...(value.file?.name ? { name: value.file.name } : name ? { name } : {}) };
    },

    'permissions.list': async () => {
      const catalog = await client.rpc<{
        options?: Array<{ value?: string; name?: string; description?: string }>;
        defaultPreset?: string;
      }>('permissionPresets/catalog', {});
      const options = (catalog.options ?? [])
        .map((o) => ({
          value: String(o.value ?? ''),
          name: String(o.name ?? o.value ?? ''),
          ...(typeof o.description === 'string' ? { description: o.description } : {}),
        }))
        .filter((o) => o.value.length > 0);
      return { options, default: catalog.defaultPreset };
    },

    'sessions.setPermission': async ({ sessionId, preset }) => {
      // 真引擎用 /permission 命令切换（沙箱模式 + 审批策略一起换，并且写进会话事件）
      await client.rpc('commands/execute', {
        agentId: sessionId,
        line: '/permission ' + preset,
        submittedAttachments: [],
      });
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      const snap = await client.snapshot(sessionId);
      const proj = projectRecords((snap?.records ?? []) as RealRecord[], {
        finalizeUnfinished: !item.running,
      });
      const live = liveTurns.get(sessionId);
      const detail: SessionDetail = {
        ...toSummary(item, undefined, false, hostId),
        turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
        contract: { tools: [], net: 'allow' },
      };
      detail.permission = preset;
      return { session: detail };
    },

    'models.list': async () => {
      type Catalog = {
        default?: { provider?: string; model?: string; reasoningEffort?: string };
        groups?: Array<{
          id?: string;
          name?: string;
          models?: Array<{
            id?: string;
            name?: string;
            description?: string;
            reasoning?: { efforts?: Array<{ id?: string; name?: string; description?: string }>; defaultEffort?: string };
          }>;
        }>;
      };
      const catalog = await client.rpc<Catalog>('session/modelCatalog', {});
      const models: ModelOption[] = [];
      for (const group of catalog.groups ?? []) {
        for (const item of group.models ?? []) {
          const efforts = (item.reasoning?.efforts ?? [])
            .map((e) => ({
              id: String(e.id ?? ''),
              name: String(e.name ?? e.id ?? ''),
              description: typeof e.description === 'string' ? e.description : undefined,
            }))
            .filter((e) => e.id.length > 0);
          models.push({
            provider: String(group.id ?? ''),
            providerName: String(group.name ?? group.id ?? ''),
            id: String(item.id ?? ''),
            name: String(item.name ?? item.id ?? ''),
            description: typeof item.description === 'string' ? item.description : undefined,
            efforts,
            defaultEffort: resolveFullDefaultEffort(efforts, item.reasoning?.defaultEffort),
          });
        }
      }
      const fallback = catalog.default;
      const fallbackOption =
        fallback?.provider && fallback.model
          ? models.find((m) => m.provider === fallback.provider && m.id === fallback.model)
          : undefined;
      const fallbackRoutable =
        Boolean(fallback?.provider) && models.some((m) => m.provider === fallback?.provider);
      const first = models[0];
      const fallbackEffort = resolveFullDefaultEffort(
        fallbackOption?.efforts,
        fallback?.reasoningEffort ?? fallbackOption?.defaultEffort,
      );
      const defaultChoice =
        fallback?.provider && fallback.model && fallbackRoutable
          ? {
              provider: fallback.provider,
              model: fallback.model,
              ...(fallbackEffort ? { reasoningEffort: fallbackEffort } : {}),
            }
          : first
            ? {
                provider: first.provider,
                model: first.id,
                ...(first.defaultEffort ? { reasoningEffort: first.defaultEffort } : {}),
              }
            : undefined;
      return { models, default: defaultChoice };
    },

    'sessions.setModel': async ({ sessionId, provider, model, reasoningEffort }) => {
      await client.rpc('session/selectModel', {
        request: { sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
      });
      routableCheckedSessions.delete(sessionId);
      // 回一个刷新过的会话详情，界面直接换状态
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      const snap = await client.snapshot(sessionId);
      const proj = projectRecords((snap?.records ?? []) as RealRecord[], {
        finalizeUnfinished: !item.running,
      });
      const live = liveTurns.get(sessionId);
      const detail: SessionDetail = {
        ...toSummary(item, undefined, false, hostId),
        turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
        contract: { tools: [], net: 'allow' },
      };
      detail.model = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
      return { session: detail };
    },
    'sessions.setPlanMode': async ({ sessionId, active, prompt }) => {
      const cleanPrompt = prompt?.trim() ?? '';
      const line = active ? (cleanPrompt ? `/plan ${cleanPrompt}` : '/plan') : '/plan off';
      const cmdResult = await client.rpc<Record<string, unknown> | boolean | undefined>('commands/execute', {
        agentId: sessionId,
        line,
        submittedAttachments: [],
      });
      if (
        cmdResult === undefined ||
        (typeof cmdResult === 'object' && cmdResult !== null && cmdResult.ok === false)
      ) {
        throw Object.assign(new Error('当前宿主不支持原生计划模式（commands/execute）'), {
          code: 'unsupported' satisfies ProtocolError['code'],
        });
      }
      const { items } = await client.listSessions();
      const item = items.find((s) => s.sessionId === sessionId);
      if (!item) {
        throw Object.assign(new Error('会话不存在'), { code: 'not_found' satisfies ProtocolError['code'] });
      }
      const snap = await client.snapshot(sessionId);
      const proj = projectRecords((snap?.records ?? []) as RealRecord[], {
        finalizeUnfinished: !item.running,
      });
      const live = liveTurns.get(sessionId);
      const detail: SessionDetail = {
        ...toSummary(item, workspaceIdFor(item), pinnedSessions.has(sessionId), hostId),
        turns: live ? mergeLiveTurn(proj.turns, live) : proj.turns,
        contract: { tools: [], net: 'allow' },
        planMode: {
          active: item.projections?.values?.plan?.active ?? active,
          ...(typeof item.projections?.values?.plan?.pending === 'boolean'
            ? { pending: item.projections.values.plan.pending }
            : {}),
          native: true,
        },
      };
      broadcast('session.planMode', {
        sessionId,
        active: detail.planMode!.active,
        ...(detail.planMode!.pending !== undefined ? { pending: detail.planMode!.pending } : {}),
        native: true,
      });
      return { session: detail, native: true };
    },
    'approvals.list': async ({ sessionId }: { sessionId?: string }) => {
      const out: Approval[] = [];
      const seen = new Set<string>();
      const add = (a: Approval): void => {
        if (sessionId && a.sessionId !== sessionId) return;
        if (seen.has(a.id)) return;
        seen.add(a.id);
        out.push(a);
      };
      for (const a of pendingQuestions.values()) add(a);
      for (const p of pendingEvents.values()) if (p.approval) add(p.approval);
      return { approvals: out };
    },

    // 回答 ask_user_question：回执会被 steer 进 agent，成为一条 user 消息。
    //
    // 时序（实测）：真引擎的提问在「等待窗口内」只接受宿主进程内的 waterfall 处理器作答，
    // 远端客户端拿不到；窗口结束、工具返回 pending 之后，问题变成 continued，才能用
    // userQuestions/answer 补答。所以这里先乐观返回，真正的交付在后台重试。
    // 回答提问：优先走 $events 的 waterfall 通道（窗口内立即生效）。
    // 只有那张卡片已经不在了（比如过了很久才点）才退回 userQuestions/answer 补答。
    'questions.answer': async ({ sessionId, callId, answers }) => {
      let eventId = callIdToEventId.get(callId) ?? callId;
      let toolCallId = eventIdToCallId.get(eventId) ?? questionWaitCallIds.get(eventId) ?? callId;
      let pending = pendingEvents.get(eventId);
      if (!pending) {
        // 恢复出来的卡片 id 可能是 callId 或问题 id，按多种索引反查 waterfall 事件
        const qid = answers[0]?.id;
        for (const [id, p] of pendingEvents) {
          if (p.sessionId !== sessionId) continue;
          if (
            p.approval?.id === callId ||
            p.approval?.callId === callId ||
            (qid && p.approval?.questionId === qid)
          ) {
            eventId = id;
            toolCallId = eventIdToCallId.get(id) ?? p.approval?.callId ?? callId;
            pending = p;
            break;
          }
        }
      }
      const allIds = pending?.questionIds ?? [];
      const complete = allIds.length > 1 ? allIds.map((id) => answers.find((a) => a.id === id) ?? { id, selected: [] as string[] }) : answers;
      const first = answers[0];
      const resolution = {
        decision: 'approve' as const,
        by: 'user',
        ...(Array.isArray(first?.selected) ? { selected: first.selected } : {}),
        ...(first?.custom ? { custom: first.custom } : {}),
      };
      const viaEvent = await answerEvent(
        eventId,
        { kind: 'result', value: { answers: complete } },
        resolution,
      ).catch(() => false);
      if (viaEvent) return { accepted: true as const };

      const accepted = await client.rpc<boolean>('userQuestions/answer', {
        agentId: sessionId,
        callId: toolCallId,
        answer: { answers: complete },
      });
      if (accepted !== true) {
        // 可能在断线重连窗口期，强制重连一次 $events 等 replay 后再试 waterfall
        const replayed = await reconnectEvents(1500).catch(() => false);
        if (replayed) {
          const retryId = callIdToEventId.get(toolCallId) ?? eventId;
          const retryOk = await answerEvent(
            retryId,
            { kind: 'result', value: { answers: complete } },
            resolution,
          ).catch(() => false);
          if (retryOk) return { accepted: true as const };
        }
        throw Object.assign(new Error('这条提问等待窗口已关闭或已失效'), {
          code: 'not_found' satisfies ProtocolError['code'],
        });
      }

      pendingEvents.delete(eventId);
      pendingQuestions.delete(toolCallId);
      pendingQuestions.delete(callId);
      eventIdToCallId.delete(eventId);
      callIdToEventId.delete(toolCallId);
      questionWaitCallIds.delete(eventId);
      answeredQuestionIds.add(eventId);
      answeredQuestionIds.add(toolCallId);
      releaseQuestionWait(toolCallId, callId);
      const now = Date.now();
      broadcast('approval.resolved', { sessionId, approvalId: toolCallId, ...resolution, at: now });
      if (eventId !== toolCallId) {
        broadcast('approval.resolved', { sessionId, approvalId: eventId, ...resolution, at: now });
      }
      return { accepted: true as const };
    },

    // 审批：同样走 $events，真引擎只接受 'allowed-once' 这一种批准
    'approvals.resolve': async ({ approvalId, decision }) => {
      const viaEvent = await answerEvent(
        approvalId,
        {
          kind: 'result',
          value: decision === 'approve' ? 'allowed-once' : 'rejected',
        },
        { decision, by: 'user' },
      ).catch(() => false);
      if (!viaEvent) {
        throw Object.assign(new Error('这条审批已经失效'), { code: 'not_found' satisfies ProtocolError['code'] });
      }
      return { accepted: true as const };
    },
    'presets.list': async () => ({ presets }),

    'credentials.describe': async ({ refs }) => {
      const raw = await client.rpc<Record<string, { configured?: boolean; writable?: boolean }>>(
        'credentials/describe',
        { refs },
      );
      return {
        credentials: Object.fromEntries(
          Object.entries(raw).map(([k, v]) => [k, { configured: v.configured === true, writable: v.writable !== false }]),
        ),
      };
    },

    'credentials.set': async ({ ref, value }) => {
      // 真引擎拒绝空值（schema 要求 value 至少 1 个字符），清除走 unset
      if (value.trim().length === 0) {
        await client.rpc('credentials/unset', { ref });
        return { ok: true as const };
      }
      await client.rpc('credentials/set', { ref, value });
      return { ok: true as const };
    },

    'credentials.unset': async ({ ref }) => {
      await client.rpc('credentials/unset', { ref });
      return { ok: true as const };
    },

    'account.state': async () => {
      startAccountWatch();
      const account = asAccountState(await accountRpc('account/getState', {}));
      if (!account) throw Object.assign(new Error('宿主返回了无法识别的账号状态'), { code: 'internal' satisfies ProtocolError['code'] });
      return { account };
    },

    'account.signIn': async () => {
      const origin = await signInCallbackOrigin();
      startAccountWatch();
      // 实测：account/startSignIn 是真正的方法名（login / signIn / startLogin 都不存在）
      const account = asAccountState(
        await accountRpc('account/startSignIn', {
          client: accountClient(),
          callbackOrigin: origin,
          loginSource: 'web',
        }),
      );
      if (!account) throw Object.assign(new Error('宿主返回了无法识别的账号状态'), { code: 'internal' satisfies ProtocolError['code'] });
      emitAccount(account);
      return { account };
    },

    'account.cancelSignIn': async ({ attemptId }) => {
      const account = asAccountState(await accountRpc('account/cancelSignIn', { attemptId }));
      if (!account) throw Object.assign(new Error('宿主返回了无法识别的账号状态'), { code: 'internal' satisfies ProtocolError['code'] });
      emitAccount(account);
      return { account };
    },

    'providers.list': async () => ({ providers: await providerRows() }),

    'providers.catalog': async () => ({ providers: await catalogProviders() }),

    'providers.discover': async ({ baseURL, api, apiKey }) => {
      const raw = await client.rpc<unknown>('llm/discoverModels', {
        settingsNs: 'llm-pi-ai',
        request: { baseURL, api, ...(apiKey ? { apiKey } : {}) },
      });
      const list = Array.isArray(raw) ? raw : ((raw as { models?: unknown[] } | null)?.models ?? []);
      return {
        models: list.map(normalizeModel).filter((m): m is ProviderModel => m != null),
      };
    },

    'providers.save': async (params) => {
      routableCheckedSessions.clear();
      const ns = await describeNamespace('llm-pi-ai');
      const providers = (ns?.value?.providers ?? {}) as Record<string, Record<string, unknown>>;
      const existing = providers[params.id];
      const keyRef =
        typeof existing?.apiKeyEnv === 'string' && existing.apiKeyEnv.length > 0
          ? existing.apiKeyEnv
          : keyRefFor(params.id);

      if (params.mode === 'catalog') {
        // 目录型：只记录 apiKeyEnv（可选改地址），协议和模型交给适配器
        const profile = {
          ...(params.apiKey.trim().length > 0
            ? { apiKeyEnv: keyRef }
            : existing?.apiKeyEnv
              ? { apiKeyEnv: existing.apiKeyEnv }
              : {}),
          ...(params.baseURL && params.baseURL.trim().length > 0 ? { baseURL: params.baseURL.trim() } : {}),
        };
        await client.rpc('settings/mutate', {
          ns: 'llm-pi-ai',
          ops: [{ op: 'set', path: ['providers', params.id], value: profile }],
        });
        if (params.apiKey.trim().length > 0) {
          await client.rpc('credentials/set', { ref: keyRef, value: params.apiKey.trim() });
        }
        return { providers: await providerRows() };
      }

      const profile = {
        ...(params.displayName && params.displayName.trim().length > 0
          ? { displayName: params.displayName.trim() }
          : {}),
        ...(params.apiKey && params.apiKey.trim().length > 0
          ? { apiKeyEnv: keyRef }
          : existing?.apiKeyEnv
            ? { apiKeyEnv: existing.apiKeyEnv }
            : {}),
        api: params.api,
        baseURL: params.baseURL.trim(),
        models: params.models.map((m) => ({ ...m })),
      };
      await client.rpc('settings/mutate', {
        ns: 'llm-pi-ai',
        ops: [{ op: 'set', path: ['providers', params.id], value: profile }],
      });
      if (params.apiKey && params.apiKey.trim().length > 0) {
        await client.rpc('credentials/set', { ref: keyRef, value: params.apiKey.trim() });
      }
      return { providers: await providerRows() };
    },

    'providers.remove': async ({ id }) => {
      routableCheckedSessions.clear();
      const ns = await describeNamespace('llm-pi-ai');
      const existing = ((ns?.value?.providers ?? {}) as Record<string, Record<string, unknown>>)[id];
      const keyRef = typeof existing?.apiKeyEnv === 'string' && existing.apiKeyEnv.length > 0 ? existing.apiKeyEnv : keyRefFor(id);
      await client.rpc('credentials/unset', { ref: keyRef }).catch(() => undefined);
      await client.rpc('settings/mutate', {
        ns: 'llm-pi-ai',
        ops: [{ op: 'unset', path: ['providers', id] }],
      });
      return { providers: await providerRows() };
    },

    'fs.list': async ({ path }: { path?: string }) => listWorkspace(activeWorkspaceRoot(), path),
    'fs.rename': async ({ path, to }: { path: string; to: string }) => {
      await renameWorkspace(activeWorkspaceRoot(), path, to);
      return { ok: true as const };
    },
    'fs.delete': async ({ path }: { path: string }) => {
      await deleteWorkspace(activeWorkspaceRoot(), path);
      return { ok: true as const };
    },

    'account.signOut': async () => {
      routableCheckedSessions.clear();
      const account = asAccountState(await accountRpc('account/signOut', { client: accountClient() }));
      if (!account) throw Object.assign(new Error('宿主返回了无法识别的账号状态'), { code: 'internal' satisfies ProtocolError['code'] });
      emitAccount(account);
      return { account };
    },

    'vault.manifest': async ({ deviceId }) => {
      const base = options.vaultDir ? resolve(options.vaultDir) : resolve(homedir(), '.dsh-palm', 'vault');
      const devDir = resolve(base, sanitizeVaultDeviceId(deviceId));
      const map = await loadVaultManifestFile(resolve(devDir, 'manifest.json'));
      const entries = Object.values(map).sort((a, b) => b.updatedAt - a.updatedAt);
      return { entries };
    },

    'vault.push': async ({ deviceId, entries }) => {
      const base = options.vaultDir ? resolve(options.vaultDir) : resolve(homedir(), '.dsh-palm', 'vault');
      const devDir = resolve(base, sanitizeVaultDeviceId(deviceId));
      const filesDir = resolve(devDir, 'files');
      await mkdir(filesDir, { recursive: true });
      const manifestPath = resolve(devDir, 'manifest.json');
      const map = await loadVaultManifestFile(manifestPath);
      let stored = 0;

      for (const item of entries ?? []) {
        const target = resolveVaultFilePath(filesDir, item.key);
        if (!target) continue;
        const buf =
          item.encoding === 'base64'
            ? Buffer.from(item.content, 'base64')
            : Buffer.from(item.content, 'utf8');
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, buf);
        map[item.key] = {
          key: item.key,
          updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
          size: buf.byteLength,
          engine: item.engine,
          ...(item.title ? { title: item.title } : {}),
        };
        stored += 1;
      }

      await writeFile(manifestPath, JSON.stringify({ version: 1, entries: map }, null, 2), 'utf8');
      return { stored, total: Object.keys(map).length };
    },

    'vault.pull': async ({ deviceId, keys }) => {
      const base = options.vaultDir ? resolve(options.vaultDir) : resolve(homedir(), '.dsh-palm', 'vault');
      const devDir = resolve(base, sanitizeVaultDeviceId(deviceId));
      const filesDir = resolve(devDir, 'files');
      const map = await loadVaultManifestFile(resolve(devDir, 'manifest.json'));
      const wantKeys =
        Array.isArray(keys) && keys.length > 0 ? keys : Object.keys(map);
      const out: Array<{
        key: string;
        encoding: 'utf8' | 'base64';
        content: string;
        updatedAt: number;
        engine: 'light' | 'full' | 'meta' | 'workspace';
        title?: string;
      }> = [];

      for (const key of wantKeys) {
        const meta = map[key];
        const target = resolveVaultFilePath(filesDir, key);
        if (!target) continue;
        try {
          const buf = await readFile(target);
          const isText = key.endsWith('.json') || key.endsWith('.txt') || key.endsWith('.md');
          out.push({
            key,
            encoding: isText ? 'utf8' : 'base64',
            content: isText ? buf.toString('utf8') : buf.toString('base64'),
            updatedAt: meta?.updatedAt ?? Date.now(),
            engine: meta?.engine ?? 'light',
            ...(meta?.title ? { title: meta.title } : {}),
          });
        } catch {
          // ignore missing file
        }
      }
      return { entries: out };
    },
  };

  const http = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, bridge: 'real', host: hostId, name: identity.name, kind: hostKind }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<h1>dsh-palm real bridge</h1><p>WS: <code>ws://&lt;host&gt;:${options.port ?? 0}/ws</code></p>`);
  });

  const wss = new WebSocketServer({ server: http, path: '/ws' });

  /**
   * 客户端保活：手机 Wi-Fi 断掉时发不出 FIN，服务端会留下半开连接（ESTABLISHED 且永远不关）。
   * 每 20s ping 一次，上一轮没回 pong 就 terminate；RN/OkHttp 会自动回 pong。
   */
  const aliveClients = new Map<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (aliveClients.get(ws) === false) {
        ws.terminate();
        clients.delete(ws);
        aliveClients.delete(ws);
        continue;
      }
      aliveClients.set(ws, false);
      try {
        ws.ping();
      } catch {
        /* 发不出去就等下一轮 terminate */
      }
    }
  }, 20_000);
  // RN/DOM 类型下 setInterval 返回 number（Node 下是 Timeout）；有 unref 就 unref
  (heartbeat as unknown as { unref?: () => void }).unref?.();

  // 注意：只有配了配对码才启用设备密钥。否则 DSH_PALM_NO_PAIR=1 会形同虚设——
  // 设备存储一存在，下面的鉴权分支就会强制要求密钥。
  const deviceStore =
    options.devicesFile && (options.pairCode ?? '').length > 0 ? new DeviceStore(options.devicesFile) : null;

  wss.on('connection', (ws, req) => {
    // 鉴权顺序：
    //   1) ?key=<设备密钥> 命中 -> 直接放行（之后都不用再输配对码）
    //   2) ?pair=<配对码> 命中 -> 放行，并发一把新设备密钥给客户端存下来
    //   3) 两个都不对 -> 4001
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    const expected = options.pairCode ?? '';
    let issuedKey: string | null = null;
    if (expected.length > 0 || deviceStore) {
      const key = url.searchParams.get('key') ?? '';
      const pair = url.searchParams.get('pair') ?? '';
      const knownDevice = key.length > 0 && deviceStore ? deviceStore.verify(key) : null;
      const pairOk = expected.length > 0 && pair === expected;
      if (!knownDevice && !pairOk) {
        ws.close(4001, '需要配对码');
        return;
      }
      if (!knownDevice && pairOk && deviceStore) issuedKey = deviceStore.issue().key;
    }

    clients.add(ws);
    aliveClients.set(ws, true);
    ws.on('pong', () => aliveClients.set(ws, true));
    ws.on('close', () => {
      clients.delete(ws);
      aliveClients.delete(ws);
    });
    if (issuedKey) {
      // 客户端收到后自己存起来，下次用 ?key= 连
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'event',
          event: 'device.paired',
          data: { key: issuedKey, hostId },
        }));
      }
    }
    broadcast('engine.status', { state: 'ready' });

    ws.on('message', (raw) => {
      let msg: { type?: string; id?: string; method?: string; params?: unknown };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type !== 'req' || !msg.id) return;
      const id = msg.id;
      const method = msg.method as Method;
      const send = (payload: unknown): void => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
      };

      if (!(method in handlers)) {
        send({
          type: 'res', v: PROTOCOL_VERSION, id, ok: false,
          error: { code: 'unsupported', message: `不支持的方法：${String(method)}` } satisfies ProtocolError,
        });
        return;
      }

      const handler = handlers[method] as (p: unknown, ctx: HandlerContext) => Promise<unknown>;
      handler(msg.params ?? {}, { localClient: isLoopbackAddress(req.socket.remoteAddress) })
        .then((result) => send({ type: 'res', v: PROTOCOL_VERSION, id, ok: true, result }))
        .catch((err: { code?: ProtocolError['code']; message?: string; hint?: string }) =>
          send({
            type: 'res', v: PROTOCOL_VERSION, id, ok: false,
            error: {
              code: err.code ?? 'internal',
              message: err.message ?? '内部错误',
              ...(typeof err.hint === 'string' ? { hint: err.hint } : {}),
            } satisfies ProtocolError,
          }),
        );
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 8788, '0.0.0.0', () => resolve());
  });

  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : (options.port ?? 8788);

  let advertiser: BridgeAdvertiser | null = null;
  const shouldAdvertise = options.advertise ?? hostKind === 'desktop';
  if (shouldAdvertise) {
    advertiser = advertiseBridge({
      port,
      hostId,
      name: identity.name,
      kind: hostKind,
      fingerprint: identity.fingerprint,
    });
  }

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        advertiser?.close();
        advertiser = null;
        eventsDispose?.();
        accountWatchDispose?.();
        accountWatchDispose = null;
        followDispose?.();
        followDispose = null;
        void signInRelay?.close();
        signInRelay = null;
        clearInterval(heartbeat);
        for (const ws of clients) ws.close();
        wss.close();
        http.close(() => resolve());
      }),
  };
}
