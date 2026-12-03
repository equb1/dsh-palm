import type {
  AccountState,
  Approval,
  Capabilities,
  EngineEvent,
  EventName,
  EventPayloads,
  Method,
  ModelOption,
  Preset,
  ProtocolError,
  RequestParams,
  RequestResults,
  SessionDetail,
  SessionSummary,
  Workspace,
} from '../protocol';
import { PROTOCOL_VERSION } from '../protocol';
import type { ConnectionState, EngineTransport } from './client';
import {
  assistantMessageInfo,
  contentText,
  projectRecords,
  readContent,
  type RealRecord,
} from './dshProject';
import { metricsFromDshProjections } from './usageMetrics';

type Listener<K extends EventName> = (data: EventPayloads[K], event: EngineEvent<K>) => void;

export interface DirectDshOptions {
  baseUrl: string;
  token: string;
  webSocketImpl?: new (url: string, protocols?: string | string[], options?: unknown) => WebSocketLike;
  fetchImpl?: typeof fetch;
}

type WebSocketLike = {
  readyState: number;
  close(): void;
  send(data: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
};

interface DshSessionRow {
  sessionId: string;
  updatedAt?: number;
  running?: boolean;
  cwd?: string;
  projections?: {
    values?: {
      title?: string | null;
      agentPreset?: string;
      permissions?: { currentValue?: string };
      workingDirectory?: string;
      modelSelection?: {
        lastUsed?: { provider?: string; model?: string; reasoningEffort?: string } | null;
        next?: { provider?: string; model?: string; reasoningEffort?: string } | null;
      };
    };
  };
}

function makeUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveLowEffort(
  efforts: Array<{ id?: string }> | undefined,
  rawDefault: unknown,
): string | undefined {
  const ids = (efforts ?? [])
    .map((e) => (typeof e.id === 'string' ? e.id : ''))
    .filter(Boolean);
  if (ids.includes('low')) return 'low';
  return typeof rawDefault === 'string' && rawDefault ? rawDefault : undefined;
}

function defaultPreset(id: string): Preset {
  return {
    id,
    name: id === 'standard' ? '标准' : id,
    glyph: '⚡',
    tagline: '桌面端预设',
    version: '1',
    builtin: true,
    contract: { tools: [] },
    modelPolicy: {},
  };
}

/**
 * 方案 A：免脚本直连原生桌面版 DSH Web（`http(s)://.../?token=...`）。
 *
 * 直接对接官方 HTTP `/api/*` 与 WebSocket `/api/remote.mux`，复用 `engine/src/real/project`
 * 做回合投影，不需要在电脑运行额外的桥接进程。
 */
export class DirectDshTransport implements EngineTransport {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly wsCtor?: DirectDshOptions['webSocketImpl'];

  private cookie = '';
  private state: ConnectionState = 'idle';
  private _caps: Capabilities | null = null;
  private seq = 0;
  private eventClientId = '';
  private muxWs: WebSocketLike | null = null;
  private closed = false;
  private activeFollow: { sessionId: string; streamId: string } | null = null;
  private lastAssistantSeq = new Map<string, number>();
  private toolCallsById = new Map<string, { name: string; command?: string }>();
  private workspaceBySession = new Map<string, string>();
  private workspacesCache: Workspace[] = [];
  private listeners = new Map<string, Set<(data: unknown, event: EngineEvent) => void>>();
  private anyListeners = new Set<(event: EngineEvent) => void>();
  private stateListeners = new Set<(s: ConnectionState, detail?: string) => void>();

  constructor(options: DirectDshOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.wsCtor = options.webSocketImpl;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get caps(): Capabilities | null {
    return this._caps;
  }

  get lastSeq(): number {
    return this.seq;
  }

  async connect(): Promise<Capabilities> {
    this.closed = false;
    this.setState('connecting');
    await this.authenticate();

    const [presetsRes] = await Promise.all([
      this.rpc<{ presets?: Array<{ id: string }> }>('agentPresets/list').catch(() => ({ presets: [] })),
      this.openMux(),
    ]);

    const presets: Preset[] = (presetsRes.presets ?? []).map((p) => defaultPreset(p.id));
    const caps: Capabilities = {
      protocol: PROTOCOL_VERSION,
      host: {
        id: `dsh-direct:${this.baseUrl}`,
        name: '电脑 DeepSeek (直连)',
        kind: 'desktop',
        platform: 'desktop',
        engineVersion: 'direct',
      },
      events: ['session.created', 'session.updated', 'block.delta', 'run.finished', 'approval.requested'],
      actions: ['approve', 'reject', 'steer', 'stop', 'create_session'],
      presets: presets.length > 0 ? presets : [defaultPreset('standard')],
      workspaces: this.workspacesCache,
      limits: { maxAttachmentMB: 20, maxFetchFileMB: 10 },
    };
    this._caps = caps;
    this.setState('connected');
    return caps;
  }

  async request<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]> {
    switch (method) {
      case 'capabilities.get':
        return (this._caps ?? (await this.connect())) as RequestResults[M];
      case 'sessions.list': {
        const { items } = await this.rpc<{ items?: DshSessionRow[] }>('session/list', { _request: {} });
        const sessions: SessionSummary[] = (items ?? []).map((item) => this.toSummary(item));
        return { sessions } as RequestResults[M];
      }
      case 'sessions.get': {
        const { sessionId } = params as RequestParams['sessions.get'];
        this.startSessionFollow(sessionId);
        const detail = await this.fetchSessionDetail(sessionId);
        return { session: detail } as RequestResults[M];
      }
      case 'sessions.create': {
        const { presetId, workspaceId } = params as RequestParams['sessions.create'];
        let targetWs = workspaceId || this.workspacesCache[0]?.id;
        if (!targetWs) {
          const init = await this.rpc<{ workspace?: { workspaceId?: string } }>(
            'workspace/initializeDefault',
            {},
          ).catch(() => undefined);
          targetWs = init?.workspace?.workspaceId;
        }
        if (!targetWs) throw new Error('电脑端 DSH 暂无可用工作区，请先在桌面端新建工作区');
        const sessionId = `session-${makeUuid()}`;
        await this.rpc('session/create', {
          request: {
            workspaceId: targetWs,
            sessionId,
            agentPreset: presetId || 'standard',
          },
        });
        const session = this.toSummary({
          sessionId,
          updatedAt: Date.now(),
          running: false,
          projections: { values: { title: '新会话', agentPreset: presetId || 'standard' } },
        });
        this.emit('session.created', { session });
        return { session } as RequestResults[M];
      }
      case 'sessions.send': {
        const { sessionId, text } = params as RequestParams['sessions.send'];
        this.startSessionFollow(sessionId);
        await this.rpc('session/prompt', {
          request: {
            requestId: makeUuid(),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: text.trim() || '请查看当前会话上下文。' }],
          },
        });
        return { accepted: true, runId: makeUuid() } as RequestResults[M];
      }
      case 'sessions.steer': {
        const { sessionId, text } = params as RequestParams['sessions.steer'];
        this.startSessionFollow(sessionId);
        await this.rpc('session/prompt', {
          request: {
            requestId: makeUuid(),
            sessionId,
            mode: 'steer',
            content: [{ type: 'text', text: text.trim() }],
          },
        });
        return { accepted: true } as RequestResults[M];
      }
      case 'sessions.stop': {
        const { sessionId } = params as RequestParams['sessions.stop'];
        await this.rpc('session/cancel', { request: { sessionId } });
        return { accepted: true } as RequestResults[M];
      }
      case 'sessions.rename': {
        const { sessionId, title } = params as RequestParams['sessions.rename'];
        await this.rpc('session/rename', { request: { sessionId, title: title.trim() } });
        const session = await this.fetchSessionDetail(sessionId);
        return { session } as RequestResults[M];
      }
      case 'sessions.delete': {
        const { sessionId } = params as RequestParams['sessions.delete'];
        await this.rpc('session/delete', { request: { sessionId } });
        return { ok: true } as RequestResults[M];
      }
      case 'models.list': {
        type Catalog = {
          default?: { provider?: string; model?: string; reasoningEffort?: string };
          groups?: Array<{
            id?: string;
            name?: string;
            models?: Array<{
              id?: string;
              name?: string;
              description?: string;
              reasoning?: {
                efforts?: Array<{ id?: string; name?: string; description?: string }>;
                defaultEffort?: string;
              };
            }>;
          }>;
        };
        const catalog = await this.rpc<Catalog>('session/modelCatalog', {});
        const models: ModelOption[] = [];
        for (const group of catalog.groups ?? []) {
          for (const item of group.models ?? []) {
            const efforts = (item.reasoning?.efforts ?? [])
              .map((e) => ({
                id: String(e.id ?? ''),
                name: String(e.name ?? e.id ?? ''),
                ...(typeof e.description === 'string' ? { description: e.description } : {}),
              }))
              .filter((e) => e.id.length > 0);
            models.push({
              provider: String(group.id ?? ''),
              providerName: String(group.name ?? group.id ?? ''),
              id: String(item.id ?? ''),
              name: String(item.name ?? item.id ?? ''),
              ...(typeof item.description === 'string' ? { description: item.description } : {}),
              efforts,
              defaultEffort: resolveLowEffort(efforts, item.reasoning?.defaultEffort),
            });
          }
        }
        const first = models[0];
        return {
          models,
          default: first
            ? {
                provider: first.provider,
                model: first.id,
                ...(first.defaultEffort ? { reasoningEffort: first.defaultEffort } : {}),
              }
            : undefined,
        } as RequestResults[M];
      }
      case 'sessions.setModel': {
        const { sessionId, provider, model, reasoningEffort } =
          params as RequestParams['sessions.setModel'];
        await this.rpc('session/selectModel', {
          request: { sessionId, provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
        });
        const session = await this.fetchSessionDetail(sessionId);
        return { session } as RequestResults[M];
      }
      case 'permissions.list': {
        const catalog = await this.rpc<{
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
        return { options, default: catalog.defaultPreset } as RequestResults[M];
      }
      case 'sessions.setPermission': {
        const { sessionId, preset } = params as RequestParams['sessions.setPermission'];
        await this.rpc('commands/execute', {
          agentId: sessionId,
          line: `/permission ${preset}`,
          submittedAttachments: [],
        });
        const session = await this.fetchSessionDetail(sessionId);
        return { session } as RequestResults[M];
      }
      case 'sessions.setPlanMode': {
        const { sessionId, active, prompt } = params as RequestParams['sessions.setPlanMode'];
        const cleanPrompt = prompt?.trim() ?? '';
        const res = await this.rpc<Record<string, unknown> | boolean | undefined>('commands/execute', {
          agentId: sessionId,
          line: active ? (cleanPrompt ? `/plan ${cleanPrompt}` : '/plan') : '/plan off',
          submittedAttachments: [],
        });
        if (res === undefined || (typeof res === 'object' && res !== null && res.ok === false)) {
          throw Object.assign(new Error('当前直连宿主不支持原生计划模式'), {
            code: 'unsupported' satisfies ProtocolError['code'],
          });
        }
        const session = await this.fetchSessionDetail(sessionId);
        return {
          session: { ...session, planMode: { active, native: true } },
          native: true,
        } as RequestResults[M];
      }
      case 'sessions.search': {
        const { query, limit } = params as RequestParams['sessions.search'];
        const q = query.trim();
        if (!q) return { results: [] } as unknown as RequestResults[M];
        const max = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50);
        const { items } = await this.rpc<{ items?: DshSessionRow[] }>('session/list', { _request: {} }).catch(
          () => ({ items: [] as DshSessionRow[] }),
        );
        const byId = new Map((items ?? []).map((item) => [item.sessionId, item]));
        const searchRes = await this.rpc<{
          items?: Array<{ sessionId?: string; snippet?: string }>;
        }>('session/search', { request: { query: q } }).catch(() => null);
        if (searchRes?.items) {
          const results = searchRes.items
            .map((hit) => {
              const sid = String(hit.sessionId ?? '');
              if (!sid) return null;
              const row = byId.get(sid);
              const title = row?.projections?.values?.title?.trim() || '新会话';
              const snippet = String(hit.snippet ?? '').trim() || title;
              return {
                sessionId: sid,
                title,
                snippet,
                updatedAt: row?.updatedAt ?? Date.now(),
                matches: 1,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
            .slice(0, max);
          return { results } as unknown as RequestResults[M];
        }
        const qLower = q.toLowerCase();
        const fallback = (items ?? [])
          .map((item) => {
            const title = item.projections?.values?.title?.trim() || '新会话';
            const cwd = item.projections?.values?.workingDirectory ?? item.cwd ?? '';
            const hay = `${title}\n${cwd}`.toLowerCase();
            if (!hay.includes(qLower)) return null;
            return {
              sessionId: item.sessionId,
              title,
              snippet: title,
              updatedAt: item.updatedAt ?? Date.now(),
              matches: 1,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, max);
        return { results: fallback } as unknown as RequestResults[M];
      }
      case 'workspaces.list': {
        if (this.workspacesCache.length === 0) {
          const init = await this.rpc<{ workspace?: { workspaceId?: string; title?: string; path?: string } }>(
            'workspace/initializeDefault',
            {},
          ).catch(() => undefined);
          if (init?.workspace?.workspaceId) {
            this.workspacesCache = [
              {
                id: init.workspace.workspaceId,
                name: init.workspace.title || init.workspace.path || '默认工作区',
                root: init.workspace.path || '',
                presetIds: [],
              },
            ];
          }
        }
        return { workspaces: this.workspacesCache } as RequestResults[M];
      }
      case 'workspaces.create': {
        const { path } = params as RequestParams['workspaces.create'];
        const res = await this.rpc<{ workspace?: { workspaceId?: string; title?: string; path?: string } }>(
          'workspace/create',
          { request: { path: path.trim() } },
        );
        const view = res?.workspace;
        if (!view?.workspaceId) {
          throw new Error('电脑端宿主未返回工作区信息');
        }
        const workspace: Workspace = {
          id: view.workspaceId,
          name: view.title || view.path || path.trim(),
          root: view.path || path.trim(),
          presetIds: [],
        };
        this.workspacesCache = [...this.workspacesCache.filter((w) => w.id !== workspace.id), workspace];
        return { workspace } as RequestResults[M];
      }
      case 'workspaces.rename': {
        const { workspaceId, title } = params as RequestParams['workspaces.rename'];
        const cleanTitle = title.trim();
        const res = await this.rpc<{ workspace?: { workspaceId?: string; title?: string; path?: string } }>(
          'workspace/rename',
          { request: { workspaceId, title: cleanTitle } },
        );
        const view = res?.workspace;
        const prev = this.workspacesCache.find((w) => w.id === workspaceId);
        const workspace: Workspace = {
          id: view?.workspaceId || workspaceId,
          name: view?.title || cleanTitle,
          root: view?.path || prev?.root || '',
          presetIds: prev?.presetIds ?? [],
        };
        this.workspacesCache = this.workspacesCache.map((w) => (w.id === workspaceId ? workspace : w));
        return { workspace } as RequestResults[M];
      }
      case 'workspaces.delete': {
        const { workspaceId } = params as RequestParams['workspaces.delete'];
        await this.rpc('workspace/delete', { request: { workspaceId } });
        this.workspacesCache = this.workspacesCache.filter((w) => w.id !== workspaceId);
        return { deleted: true } as RequestResults[M];
      }
      case 'workspaces.reorder': {
        const { workspaceId, beforeWorkspaceId } = params as RequestParams['workspaces.reorder'];
        const res = await this.rpc<{ workspaceIds?: string[] }>('workspace/insertBefore', {
          request: { workspaceId, ...(beforeWorkspaceId ? { beforeWorkspaceId } : {}) },
        });
        const workspaceIds = Array.isArray(res?.workspaceIds) ? res.workspaceIds : [];
        if (workspaceIds.length > 0) {
          const rank = new Map(workspaceIds.map((id, idx) => [id, idx]));
          this.workspacesCache = [...this.workspacesCache].sort(
            (a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999),
          );
        }
        return { workspaceIds } as RequestResults[M];
      }
      case 'approvals.list':
        return { approvals: [] } as unknown as RequestResults[M];
      case 'approvals.resolve': {
        const { approvalId, decision } = params as RequestParams['approvals.resolve'];
        await this.rpc('$events/result', {
          ...(this.eventClientId ? { clientId: this.eventClientId } : {}),
          eventId: approvalId,
          outcome: { kind: 'result', value: decision === 'approve' ? 'allowed-once' : 'rejected' },
        });
        return { ok: true } as unknown as RequestResults[M];
      }
      case 'questions.answer': {
        const { sessionId, callId, answers } = params as RequestParams['questions.answer'];
        let sentViaEvent = false;
        if (this.eventClientId) {
          sentViaEvent = await this.rpc('$events/result', {
            clientId: this.eventClientId,
            eventId: callId,
            outcome: { kind: 'result', value: { answers } },
          })
            .then(() => true)
            .catch(() => false);
        }
        if (!sentViaEvent) {
          const accepted = await this.rpc<boolean>('userQuestions/answer', {
            agentId: sessionId,
            callId,
            answer: { answers },
          });
          if (accepted !== true) {
            throw Object.assign(new Error('提问等待窗口已关闭或已失效'), {
              code: 'not_found' satisfies ProtocolError['code'],
            });
          }
        }
        return { accepted: true } as unknown as RequestResults[M];
      }
      case 'account.state': {
        const account = await this.rpc<AccountState>('account/getState', {}).catch(
          () => ({ status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } } satisfies AccountState),
        );
        return { account } as RequestResults[M];
      }
      case 'events.since':
        return { events: [], latestSeq: this.seq, truncated: false } as unknown as RequestResults[M];
      default:
        throw Object.assign(new Error(`直连模式暂不支持 ${method}`), {
          code: 'unsupported' satisfies ProtocolError['code'],
        });
    }
  }

  on<K extends EventName>(event: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const wrapped = listener as unknown as (data: unknown, ev: EngineEvent) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  onAny(listener: (event: EngineEvent) => void): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  onStateChange(listener: (s: ConnectionState, detail?: string) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.activeFollow = null;
    try {
      this.muxWs?.close();
    } catch {
      /* ignore */
    }
    this.muxWs = null;
    this.setState('closed');
  }

  /* --------------------------------- 内部 --------------------------------- */

  private async authenticate(): Promise<void> {
    const res = await this.fetchFn(`${this.baseUrl}/?token=${encodeURIComponent(this.token)}`, {
      method: 'GET',
      redirect: 'manual',
    });
    const headerCookie = res.headers.get?.('set-cookie');
    if (headerCookie) {
      this.cookie = headerCookie
        .split(/,(?=\s*[^;]+=)/)
        .map((part) => part.split(';')[0]?.trim() ?? '')
        .filter(Boolean)
        .join('; ');
    }
    await this.rpc('session/list', { _request: {} });
  }

  private async rpc<T = unknown>(method: string, args: unknown = {}): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.cookie) headers.cookie = this.cookie;
    const res = await this.fetchFn(`${this.baseUrl}/api/${method}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'client-request',
        rpcId: makeUuid(),
        method,
        payload: { args },
      }),
    });
    if (!res.ok) throw new Error(`直连 ${method} 失败（HTTP ${res.status}）`);
    const body = (await res.json()) as {
      result: { ok: true; value: T } | { ok: false; error?: { message?: string } };
    };
    if (!body.result?.ok) {
      throw new Error(body.result?.error?.message || `直连 ${method} 调用被拒绝`);
    }
    return body.result.value;
  }

  private toSummary(item: DshSessionRow): SessionSummary {
    const v = item.projections?.values;
    const ms = v?.modelSelection;
    const picked = ms?.next ?? ms?.lastUsed ?? undefined;
    const metrics = metricsFromDshProjections(v);
    return {
      id: item.sessionId,
      title: v?.title?.trim() || '新会话',
      presetId: v?.agentPreset || 'standard',
      workspaceId: this.workspaceBySession.get(item.sessionId) || v?.workingDirectory || 'default',
      hostId: this._caps?.host.id ?? `dsh-direct:${this.baseUrl}`,
      status: item.running ? 'running' : 'idle',
      updatedAt: item.updatedAt ?? Date.now(),
      unread: 0,
      preview: '',
      ...(metrics ? { metrics } : {}),
      ...(v?.permissions?.currentValue ? { permission: v.permissions.currentValue } : {}),
      ...(picked?.provider && picked?.model
        ? {
            model: {
              provider: picked.provider,
              model: picked.model,
              ...(picked.reasoningEffort ? { reasoningEffort: picked.reasoningEffort } : {}),
            },
          }
        : {}),
    };
  }

  private openMux(): Promise<void> {
    return new Promise((resolve) => {
      const wsUrl = this.baseUrl.replace(/^http/i, 'ws') + '/api/remote.mux';
      const Ctor = this.wsCtor ?? (WebSocket as unknown as DirectDshOptions['webSocketImpl']);
      if (!Ctor) {
        resolve();
        return;
      }
      const ws = this.cookie
        ? new Ctor(wsUrl, undefined, { headers: { cookie: this.cookie } })
        : new Ctor(wsUrl);
      this.muxWs = ws;
      const wsFollowId = makeUuid();
      const eventsId = makeUuid();
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'open', streamId: wsFollowId, endpoint: 'workspace/follow', payload: { args: {} } }));
        ws.send(JSON.stringify({ type: 'open', streamId: eventsId, endpoint: '$events', payload: { args: {} } }));
        if (this.activeFollow) {
          ws.send(
            JSON.stringify({
              type: 'open',
              streamId: this.activeFollow.streamId,
              endpoint: 'session/follow',
              payload: {
                args: {
                  request: {
                    address: { kind: 'session', sessionId: this.activeFollow.sessionId },
                    assistantStream: true,
                    maxMessages: 200,
                  },
                },
              },
            }),
          );
        }
        done();
      };

      ws.onmessage = (ev) => {
        try {
          const frame = JSON.parse(String(ev.data)) as {
            streamId?: string;
            value?: Record<string, unknown>;
          };
          if (!frame.streamId || !frame.value) return;
          if (frame.streamId === wsFollowId) {
            this.handleWorkspaceFollow(frame.value);
            return;
          }
          if (this.activeFollow && frame.streamId === this.activeFollow.streamId) {
            this.handleSessionFollowValue(this.activeFollow.sessionId, frame.value);
            return;
          }
          if (frame.streamId === eventsId) {
            this.handleMuxEvent(frame.value);
          }
        } catch {
          /* ignore */
        }
      };

      ws.onerror = () => done();
      ws.onclose = () => {
        if (!this.closed && this.state === 'connected') {
          this.setState('reconnecting');
        }
        done();
      };
    });
  }

  private handleWorkspaceFollow(val: Record<string, unknown>): void {
    const items = (val.value as { items?: Array<{ workspaceId?: string; title?: string; path?: string; sessionIds?: string[] }> })?.items;
    if (!Array.isArray(items)) return;
    this.workspacesCache = items
      .filter((w) => typeof w.workspaceId === 'string')
      .map((w) => ({
        id: String(w.workspaceId),
        name: w.title || w.path || String(w.workspaceId),
        root: w.path || '',
        presetIds: [],
      }));
    for (const w of items) {
      if (!w.workspaceId || !Array.isArray(w.sessionIds)) continue;
      for (const sid of w.sessionIds) this.workspaceBySession.set(sid, w.workspaceId);
    }
  }

  private startSessionFollow(sessionId: string): void {
    if (this.activeFollow?.sessionId === sessionId) return;
    const streamId = makeUuid();
    this.activeFollow = { sessionId, streamId };
    if (this.muxWs && this.muxWs.readyState === 1) {
      this.muxWs.send(
        JSON.stringify({
          type: 'open',
          streamId,
          endpoint: 'session/follow',
          payload: {
            args: {
              request: {
                address: { kind: 'session', sessionId },
                assistantStream: true,
                maxMessages: 200,
              },
            },
          },
        }),
      );
    }
  }

  private fetchSessionDetail(sessionId: string): Promise<SessionDetail> {
    return new Promise((resolve, reject) => {
      const wsUrl = this.baseUrl.replace(/^http/i, 'ws') + '/api/remote.mux';
      const Ctor = this.wsCtor ?? (WebSocket as unknown as DirectDshOptions['webSocketImpl']);
      if (!Ctor) {
        reject(new Error('当前环境缺少 WebSocket 支持'));
        return;
      }
      const ws = this.cookie
        ? new Ctor(wsUrl, undefined, { headers: { cookie: this.cookie } })
        : new Ctor(wsUrl);
      const streamId = makeUuid();
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('拉取会话详情超时'));
      }, 12_000);

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'open',
            streamId,
            endpoint: 'session/follow',
            payload: {
              args: {
                request: {
                  address: { kind: 'session', sessionId },
                  assistantStream: true,
                  maxMessages: 200,
                },
              },
            },
          }),
        );
      };
      ws.onmessage = (ev) => {
        try {
          const frame = JSON.parse(String(ev.data)) as {
            streamId?: string;
            value?: {
              header?: { agentPreset?: string };
              records?: RealRecord[];
              projections?: { values?: { title?: string | null } };
            };
          };
          if (frame.streamId !== streamId || !frame.value?.header) return;
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { ws.close(); } catch { /* ignore */ }
          const records = frame.value.records ?? [];
          const proj = projectRecords(records, { finalizeUnfinished: true });
          const title = frame.value.projections?.values?.title?.trim() || '新会话';
          resolve({
            id: sessionId,
            title,
            presetId: frame.value.header.agentPreset || 'standard',
            workspaceId: this.workspaceBySession.get(sessionId) || 'default',
            hostId: this._caps?.host.id ?? `dsh-direct:${this.baseUrl}`,
            status: 'idle',
            updatedAt: Date.now(),
            unread: 0,
            preview: '',
            turns: proj.turns,
            contract: { tools: [], net: 'allow' },
          });
        } catch {
          /* ignore */
        }
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('直连会话读取失败'));
      };
    });
  }

  private handleSessionFollowValue(sessionId: string, value: Record<string, unknown>): void {
    const rev = typeof value.seq === 'number' ? value.seq : undefined;
    const kind = typeof value.type === 'string' ? value.type : '';
    const data = (value.data ?? {}) as Record<string, unknown>;
    if (kind === 'assistant/message') {
      if (rev !== undefined && (this.lastAssistantSeq.get(sessionId) ?? -1) >= rev) return;
      if (rev !== undefined) this.lastAssistantSeq.set(sessionId, rev);
      const content = readContent(data.content);
      const info = assistantMessageInfo(undefined, data);
      const text = contentText(content);
      if (info && text) {
        const turnId = `t-${info.turn}`;
        this.emit('block.delta', {
          sessionId,
          runId: turnId,
          turnId,
          blockId: `${turnId}:text`,
          op: 'replace',
          text,
        });
      }
    } else if (kind === 'tool/call') {
      const callId = typeof data.callId === 'string' ? data.callId : '';
      const name = typeof data.name === 'string' ? data.name : '';
      if (callId && name) {
        let command: string | undefined;
        try {
          const parsed =
            typeof data.arguments === 'string'
              ? (JSON.parse(data.arguments) as Record<string, unknown>)
              : data.arguments && typeof data.arguments === 'object'
                ? (data.arguments as Record<string, unknown>)
                : null;
          if (parsed) {
            for (const key of ['command', 'cmd', 'script', 'CommandLine', 'path', 'file_path']) {
              if (typeof parsed[key] === 'string' && parsed[key].trim()) {
                command = parsed[key].trim();
                break;
              }
            }
          }
        } catch {
          /* ignore malformed args */
        }
        if (this.toolCallsById.size > 200) {
          const oldest = this.toolCallsById.keys().next().value;
          if (oldest) this.toolCallsById.delete(oldest);
        }
        this.toolCallsById.set(callId, { name, ...(command ? { command } : {}) });
      }
    } else if (kind === 'turn/completed') {
      const turnNum = typeof data.turn === 'number' ? data.turn : 0;
      const runId = `t-${turnNum}`;
      this.emit('run.finished', {
        sessionId,
        runId,
        reason: 'done',
      });
    }
  }

  private handleMuxEvent(frame: Record<string, unknown>): void {
    if (frame.type === 'ready' && typeof frame.clientId === 'string') {
      this.eventClientId = frame.clientId;
      return;
    }
    if (frame.type === 'emit' && frame.event === 'plan/mode') {
      const args = (frame.args ?? frame.payload ?? {}) as Record<string, unknown>;
      const sid = String(frame.agentId ?? args.agentId ?? args.sessionId ?? '');
      if (sid) {
        this.emit('session.planMode', {
          sessionId: sid,
          active: args.active === true || args.enabled === true || args.inPlanMode === true,
          ...(typeof args.pending === 'boolean' ? { pending: args.pending } : {}),
          native: true,
        });
      }
      return;
    }
    if (frame.type === 'waterfall' && typeof frame.eventId === 'string') {
      const event = String(frame.event ?? '');
      const request = (frame.request ?? {}) as Record<string, unknown>;
      if (event === 'user-questions/request') {
        const list = Array.isArray(request.questions) ? (request.questions as Array<Record<string, unknown>>) : [];
        const q = list[0] ?? {};
        const options = Array.isArray(q.options)
          ? (q.options as Array<Record<string, unknown>>)
              .map((o) => ({
                label: String(o.label ?? ''),
                ...(typeof o.description === 'string' ? { description: o.description } : {}),
              }))
              .filter((o) => o.label.length > 0)
          : [];
        const waitCallId = String(
          (request.wait as Record<string, unknown> | undefined)?.callId ?? request.callId ?? '',
        );
        const approval: Approval = {
          id: frame.eventId,
          ...(waitCallId ? { callId: waitCallId } : {}),
          sessionId: String(frame.agentId ?? ''),
          runId: String(frame.eventId),
          createdAt: Date.now(),
          kind: 'question',
          title: typeof q.header === 'string' && q.header ? q.header : '需要你选一下',
          summary: String(q.question ?? ''),
          risk: 'low',
          actions: [],
          options,
          multiSelect: q.multiSelect === true,
          questionId: String(q.id ?? ''),
          ...(q.intent && typeof q.intent === 'object'
            ? {
                intent: {
                  kind: String((q.intent as Record<string, unknown>).kind ?? ''),
                  approve: String((q.intent as Record<string, unknown>).approve ?? ''),
                  ...(waitCallId ? { callId: waitCallId } : {}),
                },
              }
            : {}),
          ...(typeof q.detail === 'string' ? { detail: q.detail } : {}),
        };
        this.emit('approval.requested', { approval });
        return;
      }
      if (event === 'approval/request') {
        const toolCallId = typeof request.callId === 'string' ? request.callId : '';
        const cachedTool = toolCallId ? this.toolCallsById.get(toolCallId) : undefined;
        const toolName = String(request.toolName ?? cachedTool?.name ?? 'tool');
        const rawReason = typeof request.reason === 'string' ? request.reason : '';
        const display = (request.displayReason ?? {}) as Record<string, unknown>;
        const summary =
          (typeof display.zh === 'string' && display.zh) ||
          (typeof display.en === 'string' && display.en) ||
          rawReason ||
          '这个操作需要你确认';
        const approval: Approval = {
          id: frame.eventId,
          ...(toolCallId ? { callId: toolCallId } : {}),
          sessionId: String(frame.agentId ?? ''),
          runId: String(frame.eventId),
          createdAt: Date.now(),
          kind: 'approval',
          title: '要执行：' + toolName,
          command: cachedTool?.command || rawReason || undefined,
          risk: 'medium',
          summary,
          actions: ['approve', 'reject'],
        };
        this.emit('approval.requested', { approval });
        return;
      }
      const approval: Approval = {
        id: frame.eventId,
        sessionId: String(frame.agentId ?? ''),
        runId: String(frame.eventId),
        createdAt: Date.now(),
        kind: 'approval',
        title: String(frame.event ?? '等待确认'),
        risk: 'medium',
        summary: '请在电脑端或此处确认放行',
        actions: ['approve', 'reject'],
      };
      this.emit('approval.requested', { approval });
    }
  }

  private setState(next: ConnectionState, detail?: string): void {
    this.state = next;
    for (const fn of this.stateListeners) fn(next, detail);
  }

  private emit<K extends EventName>(event: K, data: EventPayloads[K]): void {
    this.seq += 1;
    const envelope: EngineEvent<K> = {
      type: 'event',
      v: PROTOCOL_VERSION,
      event,
      seq: this.seq,
      data,
    };
    for (const fn of this.listeners.get(event) ?? []) {
      fn(data, envelope);
    }
    for (const fn of this.anyListeners) {
      fn(envelope as EngineEvent);
    }
  }
}
