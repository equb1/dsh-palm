/**
 * 轻引擎的「宿主」：实现 app 协议里的方法，事件也按协议推。
 *
 * 这一层是 UI 与 agent 之间的缝：UI 只看到 Capabilities / Session / Approval，
 * 所以轻引擎和真引擎可以互换（`LocalEngineClient` 把这里的 onEvent/request
 * 包装成和 `EngineClient` 一样的接口）。
 *
 * 不实现的东西要显式拒绝（带 hint），不要假装成功：
 * 账号登录、插件、回执式附件上传、多工作区 —— 这些是 M2/M3 的事。
 * （1.3 起附件由 App 原生收件落进 /workspace/uploads，只用 files 传路径。）
 */
import { EngineProtocolError } from '../../lib/client';
import { computeSessionMetrics } from '../../lib/usageMetrics';
import { loadAccountToken } from '../../lib/accountToken';
import { AttachmentPathError, promptWithFiles } from '../../lib/attachments/prompt';
import { formatUserTurnPreview } from '../../lib/attachments/userBubbleAttachments';
import { listProviderModels, resolveLightModelReasoning } from './catalog';
import { isDeepSeekEndpoint } from './deepseekCaps';
import {
  PROTOCOL_VERSION,
  eventSessionId,
  type Approval,
  type ApprovalDecision,
  type ApprovalResolution,
  type Capabilities,
  type CapabilityContract,
  type CatalogProvider,
  type EngineEvent,
  type EventName,
  type EventPayloads,
  type FileRef,
  type HandoffBlockedCall,
  type HandoffReplay,
  type Method,
  type ModelChoice,
  type ModelOption,
  type PermissionOption,
  type Preset,
  type RequestParams,
  type RequestResults,
  type SessionDetail,
  type SessionStatus,
  type SessionSummary,
  type Turn,
  type Workspace,
} from '../../protocol';
import { Agent, userTurnFromText, type RunOutcome, type RunSink } from './agent';
import { withApprovalResolution } from '../../protocol/qa';
import { SessionRepo, newRunId, newSessionId } from './sessionRepo';
import {
  appendImportNamespace,
  buildHandoff,
  ensureAppendUserTurn,
  filterAppendHistory,
  filterAppendTurns,
  handoffIdFromSeed,
  parseHandoffReplay,
  prefixAppendTurns,
  replayToHistory,
  replayToTurns,
  turnsToHistoryMessages,
} from '../../lib/handoff';
import { toolsForPermission } from './tools';
import {
  selectVisionFiles,
  supportsVisionModel,
  visionFileRef,
  type VisionFileRef,
} from './vision';
import { supportsDeepSeekFilesApi } from './deepseekCaps';
import { shouldUploadViaDeepSeekFiles, uploadDeepSeekFile } from './files';
import type {
  AskAnswer,
  AskQuestion,
  LightImageConfig,
  LightModelConfig,
  LightPendingApproval,
  LightPendingQuestion,
  LightRun,
  RemoteFileRef,
  StoredSession,
  PermissionPreset,
} from './types';
import { streamChat } from './provider';
import {
  compactHistoryWithSummary,
  distillSessionMemoriesToWorkspace,
  isAutoMemoryCollectEnabled,
  shouldTriggerAutoMemoryDistill,
} from './contextCompaction';
import { WORKSPACE_MOUNT } from '../fs/mount';
import type { SandboxFs } from '../fs/sandbox';
import { createWorkspaceMount } from '../fs/mount';
import type { ShellRunner } from '../shell/bash';
import { ShellRunner as ShellRunnerClass } from '../shell/bash';

export const LIGHT_HOST_ID = 'light-local';
export const LIGHT_WORKSPACE_ID = 'local';

const PRESETS: Preset[] = [
  {
    id: 'light',
    name: '快速模式',
    glyph: '✦',
    tagline: '手机默认：秒开，能读写 /workspace、生成文档',
    version: '0.1.0',
    builtin: true,
    contract: {
      tools: [
        'bash',
        'read_file',
        'write_file',
        'list_dir',
        'create_docx',
        'create_xlsx',
        'read_docx',
        'read_xlsx',
        'generate_image',
        'web_search',
        'web_fetch',
        'ask_user_question',
      ],
      fs: [{ path: WORKSPACE_MOUNT, mode: 'rw' }],
      net: 'allow',
    },
    modelPolicy: { prefer: 'cheap' },
  },
  {
    id: 'reader',
    name: '只读',
    glyph: '◌',
    tagline: '只查资料，不改工作区',
    version: '0.1.0',
    builtin: true,
    contract: {
      tools: ['read_file', 'list_dir', 'read_docx', 'read_xlsx', 'web_search', 'web_fetch', 'ask_user_question'],
      fs: [{ path: WORKSPACE_MOUNT, mode: 'ro' }],
      net: 'allow',
    },
    modelPolicy: { prefer: 'cheap' },
  },
];

const PERMISSIONS: PermissionOption[] = [
  { value: 'read-only', name: '只读', description: '不能执行命令、不能写文件' },
  { value: 'workspace-write', name: '工作区（推荐）', description: '工作区读写与只读命令自动放行，写改命令与外部操作需批准' },
  { value: 'danger-full-access', name: '完整', description: '不再逐次批准；仍只能访问 /workspace' },
];

/**
 * 轻引擎内置的第三方目录（OpenAI 兼容）。
 * 完整引擎从宿主 `llm/listConfigurableProviders` 拿目录；轻引擎没有宿主，
 * 这里给一份常用列表，用户选一个填 Key 就能用。
 */
const PROVIDER_CATALOG: CatalogProvider[] = [
  { id: 'deepseek', displayName: 'DeepSeek', defaultBaseURL: 'https://api.deepseek.com/v1' },
  { id: 'openai', displayName: 'OpenAI', defaultBaseURL: 'https://api.openai.com/v1' },
  { id: 'openrouter', displayName: 'OpenRouter', defaultBaseURL: 'https://openrouter.ai/api/v1' },
  { id: 'siliconflow', displayName: 'SiliconFlow 硅基流动', defaultBaseURL: 'https://api.siliconflow.cn/v1' },
  { id: 'moonshot', displayName: 'Moonshot Kimi', defaultBaseURL: 'https://api.moonshot.cn/v1' },
  { id: 'zhipu', displayName: '智谱 GLM', defaultBaseURL: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'dashscope', displayName: '通义千问 DashScope', defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'groq', displayName: 'Groq', defaultBaseURL: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', displayName: 'Mistral', defaultBaseURL: 'https://api.mistral.ai/v1' },
  { id: 'together', displayName: 'Together AI', defaultBaseURL: 'https://api.together.xyz/v1' },
];

/** 手机端用户经常切后台/锁屏后再回来审批或回答提问，超时统一放宽到 24 小时（会话停止/关闭即清理定时器） */
export const APPROVAL_TIMEOUT = 24 * 60 * 60_000;
export const QUESTION_TIMEOUT = 24 * 60 * 60_000;

export interface LightHostOptions {
  workspace: SandboxFs;
  shell: ShellRunner;
  dataFs: SandboxFs;
  model: LightModelConfig;
  /** 可选生图渠道 */
  image?: LightImageConfig;
  hostName?: string;
  maxSteps?: number;
  approvalTimeoutMs?: number;
  questionTimeoutMs?: number;
  now?: () => number;
  onWarn?: (message: string) => void;
  /** 诊断日志：真机上报 ttft / run 结束，测试不传 */
  onLog?: (message: string) => void;
  /** 测试注入假模型 */
  stream?: typeof streamChat;
  /** 动态外部工具提供器（如移动端 MCP Client 工具） */
  getExtraTools?: () => import('./types').AgentTool[];
  /** 动态系统提示词提供器（如已启用 MCP 连接器能力目录） */
  getExtraSystemPrompt?: () => string;
  /** 当轮激活个人技能的系统指令解析器（精简版，通过 system 角色临时注入） */
  resolveActiveSkillDirective?: (slug: string) => string | null;
}

type Listener = (event: EngineEvent) => void;

export class LightHost {
  private readonly options: LightHostOptions;
  private readonly repo: SessionRepo;
  private readonly agent: Agent;
  private readonly now: () => number;
  private readonly sessions = new Map<string, StoredSession>();
  private readonly runs = new Map<string, LightRun>();
  private readonly statuses = new Map<string, SessionStatus>();
  private readonly approvals = new Map<string, LightPendingApproval>();
  private readonly questions = new Map<string, LightPendingQuestion>();
  private readonly listeners = new Set<Listener>();
  private readonly caps: Capabilities;
  private readonly workspace: Workspace;
  /** U8 只读终端：与会话 bash 分开，/workspace 挂载为只读，写操作被沙箱拒绝 */
  private terminalPromise: Promise<ShellRunner> | null = null;
  private readyPromise: Promise<void> | null = null;
  private catalogCache: { at: number; models: ModelOption[] } | null = null;
  private readonly remoteFileCache = new Map<string, RemoteFileRef>();
  private seq = 0;
  private readonly eventBuffer: EngineEvent[] = [];
  private extraToolsProvider: (() => import('./types').AgentTool[]) | null = null;
  private extraSystemPromptProvider: (() => string) | null = null;
  private activeSkillDirectiveResolver: ((slug: string) => string | null) | null = null;
  private closed = false;

  constructor(options: LightHostOptions) {
    this.options = options;
    this.extraToolsProvider = options.getExtraTools ?? null;
    this.extraSystemPromptProvider = options.getExtraSystemPrompt ?? null;
    this.activeSkillDirectiveResolver = options.resolveActiveSkillDirective ?? null;
    this.now = options.now ?? (() => Date.now());
    this.repo = new SessionRepo(options.dataFs, '/sessions', options.onWarn);
    this.agent = new Agent({
      model: options.model,
      workspace: options.workspace,
      bash: options.shell,
      ...(options.image ? { image: options.image } : {}),
      ...(options.maxSteps ? { maxSteps: options.maxSteps } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.stream ? { stream: options.stream } : {}),
      ...(options.onLog ? { log: options.onLog } : {}),
      getExtraTools: () => this.extraToolsProvider?.() ?? [],
      getExtraSystemPrompt: () => this.extraSystemPromptProvider?.() ?? '',
      resolveActiveSkillDirective: (slug) => this.activeSkillDirectiveResolver?.(slug) ?? null,
    });
    this.workspace = {
      id: LIGHT_WORKSPACE_ID,
      name: '本机工作区',
      root: WORKSPACE_MOUNT,
      presetIds: PRESETS.map((preset) => preset.id),
    };
    this.caps = {
      protocol: PROTOCOL_VERSION,
      host: {
        id: LIGHT_HOST_ID,
        kind: 'phone',
        name: options.hostName ?? 'Crabstack 快速模式',
        platform: 'hermes',
        engineVersion: '0.1.0-light',
      },
      events: [
        'engine.status',
        'session.created',
        'session.updated',
        'run.started',
        'block.appended',
        'block.delta',
        'block.updated',
        'run.finished',
        'approval.requested',
        'approval.resolved',
        'capability.missing',
      ],
      actions: ['approve', 'reject', 'steer', 'stop', 'switch_preset', 'create_session'],
      presets: PRESETS,
      workspaces: [this.workspace],
      limits: { maxAttachmentMB: 0, maxFetchFileMB: 0 },
    };
  }

  /* --------------------------- 生命周期 --------------------------- */

  /** 动态更新外部扩展工具提供器（用于移动端 MCP 工具热插拔） */
  setExtraToolsProvider(provider: (() => import('./types').AgentTool[]) | null): void {
    this.extraToolsProvider = provider;
  }

  /** 动态更新系统提示词扩展提供器（同步已启用 MCP 能力目录） */
  setExtraSystemPromptProvider(provider: (() => string) | null): void {
    this.extraSystemPromptProvider = provider;
  }

  /** 动态更新当轮激活技能的系统指令解析器 */
  setActiveSkillDirectiveResolver(resolver: ((slug: string) => string | null) | null): void {
    this.activeSkillDirectiveResolver = resolver;
  }

  ready(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        const stored = await this.repo.list();
        for (const session of stored) {
          let dirty = false;
          for (const turn of session.turns) {
            if (turn.status !== 'streaming') continue;
            turn.status = 'error';
            dirty = true;
            const hasNotice = turn.blocks.some(
              (b) => b.kind === 'text' && b.text.includes('应用在生成过程中被系统回收'),
            );
            if (!hasNotice) {
              turn.blocks.push({
                kind: 'text',
                id: `${turn.id}-recovered-err`,
                text: '\n\n> [中断] 应用在生成过程中被系统回收，回到前台后将自动或可点击继续对话。',
              });
            }
          }
          if (dirty) {
            await this.repo.save(session).catch(() => undefined);
          }
          this.sessions.set(session.id, session);
        }
      })();
    }
    return this.readyPromise;
  }

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.closed = true;
    for (const run of this.runs.values()) {
      run.abortKind = 'stop';
      run.step.abort();
    }
    this.runs.clear();
    for (const pending of this.approvals.values()) pending.resolve('reject');
    this.approvals.clear();
    for (const pending of this.questions.values()) {
      pending.resolve({ id: pending.approval.questionId ?? '', selected: [], custom: '引擎已关闭' });
    }
    this.questions.clear();
    this.listeners.clear();
  }

  get capabilities(): Capabilities {
    return this.caps;
  }

  hasActiveRuns(): boolean {
    return this.runs.size > 0;
  }

  /** 热更新模型与生图配置（独立守护进程热切换渠道/Token 时不中断在途回合） */
  updateModelConfig(model: LightModelConfig, image?: LightImageConfig): void {
    this.options.model = model;
    if (image) {
      this.options.image = image;
    } else {
      delete this.options.image;
    }
    this.catalogCache = null;
    this.agent.updateModelConfig(model, image);
  }

  /** 增量合并磁盘上新建或更新的会话（不覆盖当前正在活跃运行的内存会话） */
  async syncDiskSessions(): Promise<void> {
    await this.ready();
    const stored = await this.repo.list();
    for (const diskSession of stored) {
      if (this.runs.has(diskSession.id)) continue;
      const existing = this.sessions.get(diskSession.id);
      if (!existing || diskSession.updatedAt > existing.updatedAt) {
        this.sessions.set(diskSession.id, diskSession);
      }
    }
  }

  private emit<K extends EventName>(event: K, data: EventPayloads[K]): void {
    if (this.closed) return;
    this.seq += 1;
    const message = { type: 'event' as const, v: PROTOCOL_VERSION, event, seq: this.seq, data } as EngineEvent<K>;
    this.eventBuffer.push(message as EngineEvent);
    if (this.eventBuffer.length > 500) {
      this.eventBuffer.splice(0, this.eventBuffer.length - 500);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(message as EngineEvent);
      } catch (error) {
        this.options.onWarn?.(`事件监听器报错：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /* --------------------------- 请求 --------------------------- */

  async request<M extends Method>(method: M, params: RequestParams[M]): Promise<RequestResults[M]> {
    await this.ready();
    const handler = (this.handlers as Record<string, (input: unknown) => Promise<unknown>>)[method];
    if (!handler) {
      throw new EngineProtocolError({
        code: 'unsupported',
        message: `快速模式还没有实现 ${method}`,
        hint: '这一步属于完整模式或 M2 之后的能力',
      });
    }
    try {
      return (await handler.call(this, params)) as RequestResults[M];
    } catch (error) {
      if (error instanceof EngineProtocolError) throw error;
      throw new EngineProtocolError({
        code: 'internal',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private get handlers(): Record<string, (params: never) => Promise<unknown>> {
    return {
      'capabilities.get': async () => this.caps,
      'events.since': async ({ sinceSeq, sessionId }: { sinceSeq: number; sessionId?: string }) => {
        const targetSeq = Number.isFinite(sinceSeq) ? Math.max(0, Math.trunc(sinceSeq)) : 0;
        const oldest = this.eventBuffer[0]?.seq ?? this.seq;
        const truncated = targetSeq > this.seq || (this.eventBuffer.length > 0 && targetSeq < oldest - 1);
        const events = truncated
          ? []
          : this.eventBuffer.filter((ev) => {
              if (ev.seq <= targetSeq) return false;
              if (!sessionId) return true;
              const sid = eventSessionId(ev.data);
              return !sid || sid === sessionId;
            });
        return { events, latestSeq: this.seq, truncated };
      },
      'sessions.list': async () => ({
        sessions: [...this.sessions.values()]
          .filter((session) => !session.archived)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((session) => this.summary(session)),
      }),
      'sessions.get': async ({ sessionId }: { sessionId: string }) => ({
        session: this.detail(this.requireSession(sessionId)),
      }),
      'sessions.create': async ({
        presetId,
        title,
      }: {
        presetId: string;
        workspaceId?: string;
        title?: string;
      }) => {
        const preset = PRESETS.find((candidate) => candidate.id === presetId) ?? PRESETS[0]!;
        const session: StoredSession = {
          id: newSessionId(),
          title: title?.trim() || '新会话',
          presetId: preset.id,
          workspaceId: LIGHT_WORKSPACE_ID,
          createdAt: this.now(),
          updatedAt: this.now(),
          pinned: false,
          archived: false,
          permission: preset.id === 'reader' ? 'read-only' : 'workspace-write',
          model: this.modelChoice(),
          turns: [],
          history: [],
        };
        this.sessions.set(session.id, session);
        await this.repo.save(session);
        this.emit('session.created', { session: this.summary(session) });
        return { session: this.summary(session) };
      },
      'sessions.import': async ({
        presetId,
        title,
        text,
        handoffId,
        seedMarker,
        replay,
      }: {
        presetId?: string;
        title?: string;
        text: string;
        workspaceId?: string;
        handoffId?: string;
        seedMarker?: string;
        replay?: unknown;
      }) => {
        const body = text.trim();
        if (!body) throw new EngineProtocolError({ code: 'bad_request', message: '交接 seed 为空' });
        // M2.2：同一个 handoffId 重复导入必须返回同一个会话（幂等，不产生重复回合）。
        const effectiveHandoffId =
          handoffId?.trim() || handoffIdFromSeed(body) || (seedMarker ? handoffIdFromSeed(seedMarker) : undefined);
        if (effectiveHandoffId) {
          const existing = [...this.sessions.values()].find(
            (candidate) => candidate.handoffId === effectiveHandoffId,
          );
          if (existing) return { session: this.summary(existing) };
        }
        let replayData: HandoffReplay | undefined;
        if (replay !== undefined) {
          replayData = parseHandoffReplay(replay) ?? undefined;
          if (!replayData) {
            throw new EngineProtocolError({
              code: 'bad_request',
              message: '交接回放结构不合法',
              hint: '缺少 schema 或 turns；旧版 v1 交接包不要传 replay',
            });
          }
        }
        const preset = PRESETS.find((candidate) => candidate.id === presetId) ?? PRESETS[0]!;
        const session: StoredSession = {
          id: newSessionId(),
          title: title?.trim() || '继续的会话',
          presetId: preset.id,
          workspaceId: LIGHT_WORKSPACE_ID,
          createdAt: this.now(),
          updatedAt: this.now(),
          pinned: false,
          archived: false,
          permission: preset.id === 'reader' ? 'read-only' : 'workspace-write',
          model: this.modelChoice(),
          turns: replayData ? replayToTurns(replayData) : [],
          history: replayData ? replayToHistory(replayData) : [],
          ...(effectiveHandoffId ? { handoffId: effectiveHandoffId } : {}),
          ...(seedMarker ? { handoffSeedMarker: seedMarker } : {}),
        };
        this.sessions.set(session.id, session);
        // seed 是最后一条 user 消息，App 显示时会按 marker 过滤掉；模型仍能看到它。
        this.appendUserMessage(session, body);
        await this.repo.save(session);
        return { session: this.summary(session) };
      },
      /**
       * 自动回轻：把完整侧新增的回合原地追加回这条轻会话。
       *
       * 不新建会话、不改 model/title/preset/createdAt/pinned/archived/permission，
       * 也不截断已有 turns/history。appendId 幂等 + 导入回合 id 前缀去重，
       * 重试或重叠批次都不会重复追加。
       */
      'sessions.appendImport': async ({
        sessionId,
        turns,
        history,
        appendId,
        runId,
        seedMarker,
        seedTurnId,
        fullSessionId,
        userText,
      }: RequestParams['sessions.appendImport']) => {
        const session = this.requireSession(sessionId);
        const key = appendId?.trim() || runId?.trim() || '';
        if (!key) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: 'appendImport 缺少 appendId/runId，无法保证幂等',
          });
        }
        if (this.runs.has(sessionId)) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: '这个会话正在运行，等这一轮结束再追加',
          });
        }
        const imported = session.importedAppendIds ?? [];
        // 幂等命中不直接短路：重试可能带着"上次之后又跑出来的回合"，
        // 旧回合按 id 去重、新回合照常追加，仍然不会重复。
        const alreadyImported = imported.includes(key);
        const marker = seedMarker?.trim() || session.handoffSeedMarker;
        const sourceTurns = Array.isArray(turns) ? turns : [];
        const filterOptions = {
          ...(marker ? { seedMarker: marker } : {}),
          ...(seedTurnId ? { seedTurnId } : {}),
        };
        const namespace = appendImportNamespace(fullSessionId, key);
        const completed = ensureAppendUserTurn(
          prefixAppendTurns(filterAppendTurns(sourceTurns, filterOptions), namespace),
          { ...(userText ? { userText } : {}), now: this.now(), idPrefix: namespace },
        );
        const existing = new Set(session.turns.map((turn) => turn.id));
        const fresh = completed.filter((turn) => !existing.has(turn.id));
        const hasPayload = sourceTurns.length > 0 || (history?.length ?? 0) > 0;
        // history-only 没有回合 id 可去重：同一 appendId 重试时不再追加第二遍。
        const appendedHistory =
          sourceTurns.length > 0
            ? turnsToHistoryMessages(fresh)
            : alreadyImported
              ? []
              : filterAppendHistory(history, filterOptions);
        if (fresh.length > 0 || appendedHistory.length > 0) {
          if (fresh.length > 0) session.turns = [...session.turns, ...fresh];
          session.history = [...session.history, ...appendedHistory];
          if (!alreadyImported) {
            session.importedAppendIds = [...imported, key].slice(-40);
          }
          await this.save(session);
        } else if (hasPayload && !alreadyImported) {
          // 回合都已在（例如同一批内容换了幂等键）：只记幂等键，不重复写正文。
          session.importedAppendIds = [...imported, key].slice(-40);
          await this.repo.save(session);
        }
        return {
          session: this.detail(session),
          appendId: key,
          appended: fresh.length > 0 || appendedHistory.length > 0,
          appendedTurns: fresh.length,
          alreadyImported,
        };
      },
      'sessions.send': async ({
        sessionId,
        text,
        attachments,
        files,
        planOnly,
      }: {
        sessionId: string;
        text: string;
        attachments?: string[];
        files?: FileRef[];
        planOnly?: boolean;
      }) => {
        const session = this.requireSession(sessionId);
        if (attachments && attachments.length > 0) {
          throw new EngineProtocolError({
            code: 'unsupported',
            message: '快速模式不收回执式附件',
            hint: '附件已由 App 收件到 /workspace/uploads，请用 files 传路径引用',
          });
        }
        const remote = await this.prepareRemoteFiles(files, session);
        const input = this.buildUserInput(text, files, session, remote.parsedPaths);
        if (!input.body) throw new EngineProtocolError({ code: 'bad_request', message: '消息为空' });
        if (this.runs.has(sessionId)) {
          // E2：同一会话同时只跑一个 run，后来的消息排队，当前 run 结束自动开始
          this.appendUserMessage(session, input.body, input.imageFiles, remote.remoteFiles);
          session.queued = [...(session.queued ?? []), input.body];
          await this.save(session);
          return {
            accepted: true as const,
            runId: this.runs.get(sessionId)?.runId ?? '',
            queued: true,
          };
        }
        this.appendUserMessage(session, input.body, input.imageFiles, remote.remoteFiles);
        await this.save(session);
        const runId = this.startRun(session, { planOnly: planOnly === true });
        return { accepted: true as const, runId };
      },
      'sessions.compact': async ({ sessionId }: { sessionId: string }) => {
        const session = this.requireSession(sessionId);
        if (this.runs.has(sessionId)) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: '这个会话正在运行，等这一轮结束再压缩',
          });
        }
        const streamImpl = this.options.stream ?? streamChat;
        const effectiveModel = session.model?.model
          ? { ...this.options.model, model: session.model.model }
          : this.options.model;
        const result = await compactHistoryWithSummary(session.history, {
          model: effectiveModel,
          summarize: async (cfg, msgs, sig) => {
            const out = await streamImpl(cfg, {
              messages: msgs,
              tools: [],
              ...(sig ? { signal: sig } : {}),
              idleTimeoutMs: 25_000,
            });
            return out.text;
          },
        });
        if (!result.compacted) {
          return { session: this.detail(session), compacted: false, removed: 0 };
        }
        session.history = result.history;
        await this.save(session);
        return {
          session: this.detail(session),
          compacted: true,
          removed: result.removed,
        };
      },
      'sessions.steer': async ({
        sessionId,
        text,
        attachments,
        files,
      }: {
        sessionId: string;
        text: string;
        attachments?: string[];
        files?: FileRef[];
      }) => {
        const session = this.requireSession(sessionId);
        if (attachments && attachments.length > 0) {
          throw new EngineProtocolError({
            code: 'unsupported',
            message: '快速模式不收回执式附件',
            hint: '附件已由 App 收件到 /workspace/uploads，请用 files 传路径引用',
          });
        }
        const remote = await this.prepareRemoteFiles(files, session);
        const input = this.buildUserInput(text, files, session, remote.parsedPaths);
        if (!input.body) throw new EngineProtocolError({ code: 'bad_request', message: '消息为空' });
        this.appendUserMessage(session, input.body, input.imageFiles, remote.remoteFiles);
        await this.save(session);
        const run = this.runs.get(sessionId);
        if (run) {
          run.abortKind = 'steer';
          run.step.abort();
        } else {
          this.startRun(session);
        }
        return { accepted: true as const };
      },
      /**
       * 轻引擎专用交接包：只从 StoredSession.history 里抽，
       * 保证工具参数/结果原样带走（不重新跑一遍）。
       */
      'sessions.handoff': async ({
        sessionId,
        reason,
        userText,
        assistantText,
        missing,
        blockedCallIds,
        files,
        recentTurns,
      }: {
        sessionId: string;
        reason?: string;
        userText?: string;
        assistantText?: string;
        missing?: string[];
        blockedCallIds?: string[];
        files?: FileRef[];
        recentTurns?: number;
      }) => {
        const session = this.requireSession(sessionId);
        const wanted = new Set(blockedCallIds ?? []);
        const blocked: HandoffBlockedCall[] = [];
        if (wanted.size > 0) {
          for (const message of session.history) {
            for (const call of message.tool_calls ?? []) {
              if (!wanted.has(call.id)) continue;
              let args: Record<string, unknown> = {};
              try {
                const parsed = JSON.parse(call.function.arguments || '{}') as unknown;
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  args = parsed as Record<string, unknown>;
                }
              } catch {
                /* 参数损坏就带空对象，至少保留调用 id/name */
              }
              blocked.push({ callId: call.id, name: call.function.name, args });
            }
          }
        }
        return buildHandoff({
          conversationId: session.id,
          reason: reason?.trim() || 'capability_missing',
          from: { engine: 'light', sessionId: session.id, hostId: LIGHT_HOST_ID },
          presetId: session.presetId,
          presetForTarget: session.presetId,
          permission: { source: session.permission, target: session.permission, escalated: false },
          model: { source: session.model ?? this.modelChoice(), matched: true },
          channel: {
            baseURL: this.options.model.baseURL,
            model: this.options.model.model,
            apiKeyRef: 'light-engine',
          },
          history: session.history,
          turns: session.turns,
          ...(userText ? { userText } : {}),
          ...(assistantText ? { assistantText } : {}),
          ...(files && files.length > 0 ? { files } : {}),
          ...(blocked.length > 0 ? { blocked } : {}),
          ...(missing && missing.length > 0 ? { missing } : {}),
          ...(recentTurns ? { limit: recentTurns } : {}),
        });
      },
      'sessions.stop': async ({ sessionId }: { sessionId: string }) => {
        const run = this.runs.get(sessionId);
        if (run) {
          run.abortKind = 'stop';
          run.step.abort();
          this.rejectPending(sessionId, 'stop');
        }
        return { accepted: true as const };
      },
      'sessions.setPreset': async ({ sessionId, presetId }: { sessionId: string; presetId: string }) => {
        const session = this.requireSession(sessionId);
        const preset = PRESETS.find((candidate) => candidate.id === presetId);
        if (!preset) throw new EngineProtocolError({ code: 'not_found', message: `没有这个预设：${presetId}` });
        session.presetId = preset.id;
        session.permission = preset.id === 'reader' ? 'read-only' : session.permission === 'read-only' ? 'workspace-write' : session.permission;
        await this.save(session);
        return { session: this.detail(session) };
      },
      'sessions.setPermission': async ({ sessionId, preset }: { sessionId: string; preset: string }) => {
        const session = this.requireSession(sessionId);
        if (!PERMISSIONS.some((option) => option.value === preset)) {
          throw new EngineProtocolError({ code: 'bad_request', message: `未知权限：${preset}` });
        }
        session.permission = preset as PermissionPreset;
        await this.save(session);
        return { session: this.detail(session) };
      },
      'sessions.setModel': async ({
        sessionId,
        provider,
        model,
        reasoningEffort,
      }: {
        sessionId: string;
        provider: string;
        model: string;
        reasoningEffort?: string;
      }) => {
        const session = this.requireSession(sessionId);
        // effort 留在会话里：交接回完整引擎时不会掉档；轻引擎请求也会透传。
        session.model = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
        if (model) this.options.model.model = model;
        if (provider) this.options.model.providerName = provider;
        if (reasoningEffort) this.options.model.reasoningEffort = reasoningEffort;
        else delete this.options.model.reasoningEffort;
        await this.save(session);
        return { session: this.detail(session) };
      },
      'sessions.rename': async ({ sessionId, title }: { sessionId: string; title: string }) => {
        const session = this.requireSession(sessionId);
        const trimmed = title.trim();
        if (!trimmed) throw new EngineProtocolError({ code: 'bad_request', message: '标题为空' });
        session.title = trimmed.slice(0, 60);
        await this.save(session);
        return { session: this.detail(session) };
      },
      'sessions.pin': async ({ sessionId, pinned }: { sessionId: string; pinned: boolean }) => {
        const session = this.requireSession(sessionId);
        session.pinned = pinned;
        await this.save(session);
        return { ok: true as const };
      },
      'sessions.archive': async ({ sessionId, archived }: { sessionId: string; archived: boolean }) => {
        const session = this.requireSession(sessionId);
        session.archived = archived;
        await this.save(session);
        return { ok: true as const };
      },
      'sessions.delete': async ({ sessionId }: { sessionId: string }) => {
        const session = this.requireSession(sessionId);
        if (this.runs.has(session.id)) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: '这个会话正在运行，先停止再删除',
          });
        }
        this.sessions.delete(session.id);
        this.statuses.delete(session.id);
        await this.repo.remove(session.id);
        return { ok: true as const };
      },
      'sessions.rewind': async ({ sessionId, turnId }: { sessionId: string; turnId: string }) => {
        const session = this.requireSession(sessionId);
        const run = this.runs.get(sessionId);
        if (run) {
          run.abortKind = 'stop';
          run.step.abort();
          this.rejectPending(sessionId, 'stop');
        }
        // 定位 turn
        const turnIndex = session.turns.findIndex((t) => t.id === turnId);
        if (turnIndex < 0) {
          throw new EngineProtocolError({ code: 'not_found', message: `未找到指定回合：${turnId}` });
        }
        const targetTurn = session.turns[turnIndex]!;
        let removedText = '';
        for (const block of targetTurn.blocks) {
          if (block.kind === 'text') removedText += block.text;
        }

        // 计算 targetTurn 在所有 user turns 中的序号
        let userTurnCount = 0;
        for (let i = 0; i <= turnIndex; i++) {
          if (session.turns[i]!.role === 'user') userTurnCount++;
        }

        // 截断 turns 到 turnIndex 之前
        session.turns = session.turns.slice(0, turnIndex);

        // 截断 history 中对应的用户消息及其后续
        let userMsgSeen = 0;
        let historyCut = -1;
        for (let i = 0; i < session.history.length; i++) {
          if (session.history[i]!.role === 'user') {
            userMsgSeen++;
            if (userMsgSeen === userTurnCount) {
              historyCut = i;
              break;
            }
          }
        }
        if (historyCut >= 0) {
          session.history = session.history.slice(0, historyCut);
        }

        await this.save(session);
        return { session: this.detail(session), removedText };
      },
      'shell.run': async ({ command }: { command: string }) => {
        if (!command.trim()) {
          throw new EngineProtocolError({ code: 'bad_request', message: '命令不能为空' });
        }
        if (command.length > 2_000) {
          throw new EngineProtocolError({ code: 'bad_request', message: '命令太长（最多 2000 字）' });
        }
        const result = await (await this.terminalRunner()).run(command);
        return {
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          ms: result.ms,
          timedOut: result.timedOut,
          truncated: result.truncated,
        };
      },
      'sessions.search': async ({ query, limit }: { query: string; limit?: number }) => {
        const q = query.trim().toLowerCase();
        if (!q) throw new EngineProtocolError({ code: 'bad_request', message: '搜索词不能为空' });
        if (q.length > 100) throw new EngineProtocolError({ code: 'bad_request', message: '搜索词太长' });
        const max = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 50);
        const results: Array<{
          sessionId: string;
          title: string;
          snippet: string;
          updatedAt: number;
          matches: number;
        }> = [];
        for (const session of this.sessions.values()) {
          const parts: string[] = [session.title];
          for (const message of session.history) {
            if (typeof message.content === 'string' && message.content) parts.push(message.content);
          }
          for (const turn of session.turns) {
            for (const block of turn.blocks) {
              if (block.kind === 'text' || block.kind === 'thinking') parts.push(block.text);
            }
          }
          const text = parts.join('\n');
          const lower = text.toLowerCase();
          const first = lower.indexOf(q);
          if (first < 0) continue;
          let matches = 0;
          let at = first;
          while (at >= 0) {
            matches += 1;
            at = lower.indexOf(q, at + q.length);
          }
          const snippet = text
            .slice(Math.max(0, first - 50), Math.max(0, first - 50) + 140)
            .replace(/\s+/g, ' ')
            .trim();
          results.push({
            sessionId: session.id,
            title: session.title,
            snippet,
            updatedAt: session.updatedAt,
            matches,
          });
        }
        results.sort((a, b) => b.updatedAt - a.updatedAt);
        return { results: results.slice(0, max) };
      },
      'models.list': async () => {
        const catalog = await this.modelCatalog();
        let currentId = this.options.model.model;
        let models: ModelOption[];
        const decorate = (
          id: string,
          name: string,
          description: string,
          providerName?: string,
        ): ModelOption => {
          const reasoning = resolveLightModelReasoning({
            modelId: id,
            baseURL: this.options.model.baseURL,
          });
          return {
            provider: this.providerId(),
            providerName: providerName ?? this.options.model.providerName ?? 'DeepSeek',
            id,
            name,
            description,
            ...(reasoning.efforts ? { efforts: reasoning.efforts } : {}),
            ...(reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
          };
        };
        if (catalog.length > 0) {
          models = catalog.slice();
          // 如果当前是占位符 deepseek-chat 且不在目录里，自动对齐到目录第一项
          if (currentId === 'deepseek-chat' && !models.some((item) => item.id === currentId)) {
            currentId = models[0]!.id;
            this.options.model.model = currentId;
          } else if (!models.some((item) => item.id === currentId)) {
            models.push(decorate(currentId, currentId, '当前自定义模型'));
          }
        } else {
          models = [decorate(currentId, currentId, '当前使用的模型')];
        }
        const activeOption = models.find((item) => item.id === currentId) ?? models[0];
        const activeEfforts = activeOption?.efforts ?? [];
        const currentEffort = this.options.model.reasoningEffort;
        const resolvedEffort =
          currentEffort &&
          (activeEfforts.length === 0 || activeEfforts.some((entry) => entry.id === currentEffort))
            ? currentEffort
            : activeOption?.defaultEffort;
        if (resolvedEffort && !this.options.model.reasoningEffort) {
          this.options.model.reasoningEffort = resolvedEffort;
        }
        return {
          models,
          default: {
            provider: this.providerId(),
            model: currentId,
            ...(resolvedEffort ? { reasoningEffort: resolvedEffort } : {}),
          },
        };
      },
      'permissions.list': async () => ({ options: PERMISSIONS, default: 'workspace-write' }),
      'presets.list': async () => ({ presets: PRESETS }),
      'workspaces.list': async () => ({ workspaces: [this.workspace] }),
      'workspaces.create': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式只有一个固定工作区',
          hint: '工作区目录是 App 私有目录里的 <filesDir>/workspace；切换到完整模式可管理多工作区',
        });
      },
      'workspaces.rename': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式固定工作区不支持重命名',
        });
      },
      'workspaces.delete': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式固定工作区不支持删除',
        });
      },
      'workspaces.reorder': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式只有一个固定工作区',
        });
      },
      'fs.list': async ({ path }: { path?: string }) => {
        const raw = (path ?? '/').trim() || '/';
        const target = raw.startsWith('/')
          ? raw.replace(/\/+$/, '') || '/'
          : `/${raw.replace(/\/+$/, '')}`;
        try {
          const stat = await this.options.workspace.stat(target);
          if (!stat.isDirectory) {
            throw new EngineProtocolError({ code: 'bad_request', message: '这不是目录' });
          }
          const items = await this.options.workspace.readdirWithFileTypes(target);
          const entries: Array<{ name: string; kind: 'file' | 'dir'; size: number; mtime: number }> = [];
          for (const item of items.slice(0, 500)) {
            const child = target === '/' ? `/${item.name}` : `${target}/${item.name}`;
            let size = 0;
            let mtime = 0;
            try {
              const info = await this.options.workspace.stat(child);
              size = info.size;
              mtime = info.mtime.getTime();
            } catch {
              // 单个子项 stat 失败（刚删除/没权限）不该让整页失败
            }
            entries.push({
              name: item.name,
              kind: item.isDirectory ? 'dir' : 'file',
              size,
              mtime,
            });
          }
          entries.sort((a, b) =>
            a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1,
          );
          return { path: target, entries };
        } catch (error) {
          if (error instanceof EngineProtocolError) throw error;
          throw new EngineProtocolError({
            code: 'bad_request',
            message: `读不了这个目录：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      },
      'fs.rename': async ({ path, to }: { path: string; to: string }) => {
        const from = path.trim();
        const dest = to.trim();
        if (!from || !dest || from === '/' || dest === '/') {
          throw new EngineProtocolError({ code: 'bad_request', message: '不能重命名工作区根目录' });
        }
        try {
          await this.options.workspace.mv(from, dest);
          return { ok: true as const };
        } catch (error) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: `重命名失败：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      },
      'fs.delete': async ({ path }: { path: string }) => {
        const target = path.trim();
        if (!target || target === '/') {
          throw new EngineProtocolError({ code: 'bad_request', message: '不能删除工作区根目录' });
        }
        try {
          const stat = await this.options.workspace.stat(target);
          await this.options.workspace.rm(target, { recursive: stat.isDirectory, force: true });
          return { ok: true as const };
        } catch (error) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: `删除失败：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      },
      'vault.manifest': async () => {
        throw new EngineProtocolError({ code: 'unsupported', message: '快速模式不支持远端 Vault 托管' });
      },
      'vault.push': async () => {
        throw new EngineProtocolError({ code: 'unsupported', message: '快速模式不支持远端 Vault 托管' });
      },
      'vault.pull': async () => {
        throw new EngineProtocolError({ code: 'unsupported', message: '快速模式不支持远端 Vault 托管' });
      },
      'approvals.list': async ({ sessionId }: { sessionId?: string }) => ({
        approvals: [...this.approvals.values()]
          .map((pending) => pending.approval)
          .filter((approval) => !sessionId || approval.sessionId === sessionId),
      }),
      'approvals.resolve': async ({ approvalId, decision }: { approvalId: string; decision: ApprovalDecision }) => {
        const pending = this.approvals.get(approvalId);
        if (!pending) {
          throw new EngineProtocolError({ code: 'not_found', message: '这个审批已经处理过了' });
        }
        this.approvals.delete(approvalId);
        if (pending.timer) clearTimeout(pending.timer);
        this.resolveApprovalSnapshot(pending.approval.sessionId, approvalId, {
          decision,
          by: 'user',
          at: this.now(),
        });
        this.emit('approval.resolved', { approvalId, decision, by: 'user', at: this.now() });
        pending.resolve(decision);
        this.resumeStatus(pending.approval.sessionId);
        return { accepted: true as const };
      },
      'questions.answer': async ({
        sessionId,
        callId,
        answers,
      }: {
        sessionId: string;
        callId: string;
        answers: Array<{ id: string; selected: string[]; custom?: string }>;
      }) => {
        const pending = this.questions.get(callId);
        if (!pending) {
          throw new EngineProtocolError({ code: 'not_found', message: '这个问题已经回答或过期了' });
        }
        this.questions.delete(callId);
        if (pending.timer) clearTimeout(pending.timer);
        const answer = answers[0] ?? { id: pending.approval.questionId ?? '', selected: [] };
        const selected = Array.isArray(answer.selected) ? answer.selected : [];
        const resolution = {
          decision: 'approve' as const,
          selected,
          ...(answer.custom ? { custom: answer.custom } : {}),
          by: 'user',
          at: this.now(),
        };
        this.resolveApprovalSnapshot(sessionId, callId, resolution);
        this.emit('approval.resolved', {
          approvalId: callId,
          decision: 'approve',
          by: 'user',
          selected,
          ...(answer.custom ? { custom: answer.custom } : {}),
          at: resolution.at,
        });
        pending.resolve({
          id: answer.id,
          selected,
          ...(answer.custom ? { custom: answer.custom } : {}),
        });
        this.resumeStatus(sessionId);
        return { accepted: true as const };
      },
      'attachments.upload': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '附件已落在 /workspace/uploads，直接给路径',
          hint: '快速模式不再接收 base64 附件；用 sessions.send 的 files 字段传路径引用',
        });
      },
      'credentials.describe': async ({ refs }: { refs: string[] }) => ({
        credentials: Object.fromEntries(
          refs.map((ref) => {
            if (ref === 'DEEPSEEK_API_KEY') {
              const configured =
                isDeepSeekEndpoint(this.options.model.baseURL) &&
                this.options.model.apiKey.trim().length > 0;
              return [ref, { configured, writable: true }];
            }
            return [ref, { configured: false, writable: false }];
          }),
        ),
      }),
      'credentials.set': async ({ ref, value }: { ref: string; value: string }) => {
        if (ref !== 'DEEPSEEK_API_KEY') {
          throw new EngineProtocolError({
            code: 'unsupported',
            message: '快速模式仅支持在这里配置 DeepSeek API Key，其他模型请在「设置 → 模型提供商」添加',
          });
        }
        const trimmed = value.trim();
        if (isDeepSeekEndpoint(this.options.model.baseURL)) {
          this.options.model.apiKey = trimmed;
        }
        return { ok: true as const };
      },
      'credentials.unset': async ({ ref }: { ref: string }) => {
        if (ref === 'DEEPSEEK_API_KEY' && isDeepSeekEndpoint(this.options.model.baseURL)) {
          this.options.model.apiKey = '';
        }
        return { ok: true as const };
      },
      'account.state': async () => {
        // 轻引擎不代表“没登录”：本机 <filesDir>/home/.dsh/.credentials.yaml 里
        // 有 DeepSeek 账号 token（或守护进程已由 App 注入 authToken）时，抽屉/设置页与完整引擎显示一致。
        const token = this.options.model.authToken?.trim() || (await loadAccountToken());
        if (token) {
          return {
            account: {
              status: 'credential-stored' as const,
              attempt: null,
              links: {
                usageUrl: 'https://platform.deepseek.com/usage',
                topUpUrl: 'https://platform.deepseek.com/top_up',
              },
            },
          };
        }
        return {
          account: {
            status: 'signed-out' as const,
            attempt: null,
            links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
          },
        };
      },
      'account.signIn': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式不接账号登录',
          hint: '可在「设置 → API Key」或「设置 → 模型提供商」填写 API Key；账号登录请切完整模式',
        });
      },
      'account.cancelSignIn': async () => ({ account: { status: 'signed-out' as const, attempt: null, links: { usageUrl: '', topUpUrl: '' } } }),
      'account.signOut': async () => ({ account: { status: 'signed-out' as const, attempt: null, links: { usageUrl: '', topUpUrl: '' } } }),
      'providers.list': async () => ({
        providers: [
          {
            id: this.providerId(),
            displayName: this.options.model.providerName ?? '快速模式模型',
            api: 'openai-completions' as const,
            baseURL: this.options.model.baseURL,
            models: [{ id: this.options.model.model, name: this.options.model.model }],
            configured:
              this.options.model.apiKey.length > 0 || Boolean(this.options.model.authToken),
            source: 'custom' as const,
          },
        ],
      }),
      'providers.catalog': async () => ({ providers: PROVIDER_CATALOG }),
      'providers.discover': async ({
        baseURL,
        api,
        apiKey,
      }: {
        baseURL: string;
        api: string;
        apiKey?: string;
      }) => {
        if (api !== 'openai-completions') {
          throw new EngineProtocolError({
            code: 'unsupported',
            message: '快速模式只支持 OpenAI 兼容协议',
            hint: 'Anthropic / OpenAI Responses 渠道请切完整模式配置',
          });
        }
        const base = baseURL.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(base)) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: 'Base URL 要以 http:// 或 https:// 开头',
          });
        }
        const current = this.options.model;
        const sameBase = base === current.baseURL.trim().replace(/\/+$/, '');
        const key = apiKey?.trim();
        const catalog = await listProviderModels({
          baseURL: base,
          ...(key
            ? { apiKey: key }
            : sameBase && current.apiKey
              ? { apiKey: current.apiKey }
              : sameBase && current.authToken
                ? { authToken: current.authToken }
                : {}),
        });
        if (catalog.length === 0) {
          throw new EngineProtocolError({
            code: 'bad_request',
            message: '服务商没有返回模型',
            hint: '检查 Base URL / API Key 是否有效，或换一个 OpenAI 兼容地址',
          });
        }
        return { models: catalog };
      },
      'providers.save': async () => {
        throw new EngineProtocolError({
          code: 'unsupported',
          message: '快速模式的模型渠道在设置页的「模型提供商」卡片里保存',
          hint: '宿主侧的 providers.save 不是快速模式的入口',
        });
      },
      'providers.remove': async () => {
        throw new EngineProtocolError({ code: 'unsupported', message: '快速模式没有可删除的提供商' });
      },
    };
  }

  /* --------------------------- 运行 --------------------------- */

  private startRun(session: StoredSession, options: { planOnly?: boolean } = {}): string {
    const runId = newRunId();
    const run: LightRun = {
      sessionId: session.id,
      runId,
      step: new AbortController(),
      abortKind: null,
      ...(options.planOnly ? { planOnly: true } : {}),
      finished: false,
    };
    this.runs.set(session.id, run);
    this.statuses.set(session.id, 'running');
    // turnId 要等 agent 建完回合才知道；协议里这个字段 UI 不用
    this.emit('run.started', { sessionId: session.id, runId, turnId: '' });
    this.emit('session.updated', { session: this.summary(session) });
    void this.executeRun(session, run);
    return runId;
  }

  private async executeRun(session: StoredSession, run: LightRun): Promise<void> {
    const sink: RunSink = {
      emit: (event, data) => this.emit(event, data),
      requestApproval: (input) => this.requestApproval(session, run, input),
      askUser: (question, callId) => this.askQuestion(session, run, question, callId),
      setStatus: (status) => {
        this.statuses.set(session.id, status);
        this.emit('session.updated', { session: this.summary(session) });
      },
      persist: async () => {
        await this.save(session);
      },
      onTitle: (nextTitle: string) => {
        const clean = nextTitle.trim().slice(0, 60);
        if (!clean) return;
        session.title = clean;
        this.emit('session.updated', { session: this.summary(session) });
      },
    };

    let outcome: RunOutcome;
    try {
      outcome = await this.agent.run(session, run, sink);
    } catch (error) {
      outcome = { reason: 'error', error: error instanceof Error ? error.message : String(error) };
    } finally {
      this.runs.delete(session.id);
      this.statuses.delete(session.id);
    }

    await this.save(session).catch((error: unknown) => {
      this.options.onWarn?.(`保存会话失败：${error instanceof Error ? error.message : String(error)}`);
    });
    this.emit('run.finished', {
      sessionId: session.id,
      runId: run.runId,
      reason: outcome.reason === 'error' ? 'error' : outcome.reason,
      ...(outcome.usage ? { usage: outcome.usage } : {}),
      ...(outcome.meta ? { meta: outcome.meta } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
    });

    // 非阻塞后台长期记忆提炼：每个会话有新增已完成轮次且用户开启「自动收集」时，异步整理稳定个人记忆写入 /workspace/MEMORY.md
    if (outcome.reason === 'done' && !run.planOnly && shouldTriggerAutoMemoryDistill(session)) {
      const userCount = session.turns.filter((t) => t.role === 'user').length;
      const streamImpl = this.options.stream ?? streamChat;
      const distillModel = session.model?.model
        ? { ...this.options.model, model: session.model.model }
        : this.options.model;
      void isAutoMemoryCollectEnabled(this.options.workspace)
        .then(async (autoEnabled) => {
          if (!autoEnabled || !this.sessions.has(session.id)) return;
          session.lastMemoryDistillUserCount = userCount;
          const added = await distillSessionMemoriesToWorkspace({
            session,
            workspace: this.options.workspace,
            model: distillModel,
            summarize: async (cfg, msgs, sig) => {
              const out = await streamImpl(cfg, {
                messages: msgs,
                tools: [],
                ...(sig ? { signal: sig } : {}),
                idleTimeoutMs: 20_000,
              });
              return out.text;
            },
          });
          if (added > 0 && this.sessions.has(session.id)) {
            await this.save(session).catch(() => undefined);
            this.options.onWarn?.(`[memory] 已从会话 ${session.id} 自动收集 ${added} 条长期记忆`);
          }
        })
        .catch((err: unknown) => {
          this.options.onWarn?.(
            `[memory] 自动整理长期记忆失败：${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }

    // E2：上一轮结束后自动开始排队的消息
    if (session.queued && session.queued.length > 0) {
      session.queued.shift();
      if (session.queued.length === 0) delete session.queued;
      this.startRun(session);
    }
  }

  /**
   * 把审批/提问快照落进当前 assistant 回合。
   * 历史回合不依赖 pending approvals，重进会话也能画出只读卡。
   */
  private attachApprovalSnapshot(session: StoredSession, approval: Approval): void {
    for (let i = session.turns.length - 1; i >= 0; i -= 1) {
      const turn = session.turns[i]!;
      if (turn.role !== 'assistant') continue;
      const existing = turn.blocks.find(
        (block): block is Extract<Turn['blocks'][number], { kind: 'approval' }> =>
          block.kind === 'approval' && block.approvalId === approval.id,
      );
      if (existing) {
        existing.snapshot = approval;
        return;
      }
      turn.blocks.push({
        kind: 'approval',
        id: `ap-${approval.id}`,
        approvalId: approval.id,
        snapshot: approval,
      });
      return;
    }
  }

  private resolveApprovalSnapshot(
    sessionId: string,
    approvalId: string,
    resolution: ApprovalResolution,
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    let changed = false;
    for (const turn of session.turns) {
      for (let i = 0; i < turn.blocks.length; i += 1) {
        const block = turn.blocks[i]!;
        if (block.kind !== 'approval' || block.approvalId !== approvalId) continue;
        if (!block.snapshot) continue;
        turn.blocks[i] = {
          ...block,
          snapshot: withApprovalResolution(block.snapshot, resolution),
        };
        changed = true;
      }
    }
    if (changed) {
      void this.save(session).catch((error: unknown) => {
        this.options.onWarn?.(
          `保存审批结果失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  private requestApproval(
    session: StoredSession,
    _run: LightRun,
    input: { title: string; command: string; risk: Approval['risk']; summary: string; detail?: string },
  ): Promise<ApprovalDecision> {
    const id = `ap_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const approval: Approval = {
      id,
      sessionId: session.id,
      runId: _run.runId,
      createdAt: this.now(),
      kind: 'approval',
      title: input.title,
      ...(input.command ? { command: input.command } : {}),
      risk: input.risk,
      summary: input.summary,
      ...(input.detail ? { detail: input.detail } : {}),
      actions: ['approve', 'reject'],
    };
    this.attachApprovalSnapshot(session, approval);
    void this.save(session).catch((error: unknown) => {
      this.options.onWarn?.(
        `保存审批快照失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });

    return new Promise<ApprovalDecision>((resolve) => {
      const timeout = this.options.approvalTimeoutMs ?? APPROVAL_TIMEOUT;
      const timer = setTimeout(() => {
        this.approvals.delete(id);
        this.resolveApprovalSnapshot(session.id, id, {
          decision: 'reject',
          by: 'timeout',
          at: this.now(),
        });
        this.emit('approval.resolved', {
          approvalId: id,
          decision: 'reject',
          by: 'timeout',
          at: this.now(),
        });
        resolve('reject');
      }, timeout);
      this.approvals.set(id, {
        approval,
        timer,
        resolve: (decision) => {
          clearTimeout(timer);
          resolve(decision);
        },
      });
      this.statuses.set(session.id, 'waiting_approval');
      this.emit('approval.requested', { approval });
      this.emit('session.updated', { session: this.summary(session) });
    });
  }

  private askQuestion(
    session: StoredSession,
    run: LightRun,
    question: AskQuestion,
    toolCallId?: string,
  ): Promise<AskAnswer> {
    // 优先用模型的工具调用 id：和 tool block 的 callId 对齐，界面才能去重。
    const callId =
      toolCallId?.trim() ||
      `q_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const questionId = question.id ?? callId;
    const approval: Approval = {
      id: callId,
      sessionId: session.id,
      runId: run.runId,
      createdAt: this.now(),
      kind: 'question',
      title: question.header ?? '需要你选一下',
      ...(question.question ? { command: question.question } : {}),
      risk: 'low',
      summary: question.multiSelect ? '可以多选；也可以直接输入你自己的答案。' : '点一个选项，或直接输入你自己的答案；也可以跳过。',
      actions: ['approve', 'reject'],
      ...(question.options ? { options: question.options } : {}),
      ...(question.multiSelect ? { multiSelect: true } : {}),
      questionId,
    };
    this.attachApprovalSnapshot(session, approval);
    // 先把提问快照落盘：App 被杀后重进会话还能画出卡片并走恢复回答
    void this.save(session).catch((error: unknown) => {
      this.options.onWarn?.(
        `保存提问快照失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });

    return new Promise<AskAnswer>((resolve) => {
      const timeout = this.options.questionTimeoutMs ?? QUESTION_TIMEOUT;
      const timer = setTimeout(() => {
        this.questions.delete(callId);
        this.resolveApprovalSnapshot(session.id, callId, {
          decision: 'reject',
          by: 'timeout',
          at: this.now(),
        });
        this.emit('approval.resolved', {
          approvalId: callId,
          decision: 'reject',
          by: 'timeout',
          at: this.now(),
        });
        resolve({ id: questionId, selected: [], custom: '（用户没有回答，已超时）' });
      }, timeout);
      this.questions.set(callId, {
        approval,
        timer,
        resolve: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      this.statuses.set(session.id, 'waiting_approval');
      this.emit('approval.requested', { approval });
      this.emit('session.updated', { session: this.summary(session) });
    });
  }

  /** stop 时把挂着的审批/提问一起收掉，别让 agent 留在 await 里 */
  private rejectPending(sessionId: string, reason: 'stop'): void {    for (const [id, pending] of [...this.approvals]) {
      if (pending.approval.sessionId !== sessionId) continue;
      this.approvals.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      this.resolveApprovalSnapshot(sessionId, id, {
        decision: 'reject',
        by: reason,
        at: this.now(),
      });
      this.emit('approval.resolved', {
        approvalId: id,
        decision: 'reject',
        by: reason,
        at: this.now(),
      });
      pending.resolve('reject');
    }
    for (const [id, pending] of [...this.questions]) {
      if (pending.approval.sessionId !== sessionId) continue;
      this.questions.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      this.resolveApprovalSnapshot(sessionId, id, {
        decision: 'reject',
        by: reason,
        at: this.now(),
      });
      this.emit('approval.resolved', {
        approvalId: id,
        decision: 'reject',
        by: reason,
        at: this.now(),
      });
      pending.resolve({ id: pending.approval.questionId ?? '', selected: [], custom: '（已停止）' });
    }
  }

  /** 审批/提问结束后回到 running；run 已经结束就清掉状态，别让会话永远显示"运行中" */
  private resumeStatus(sessionId: string): void {
    if (this.runs.has(sessionId)) this.statuses.set(sessionId, 'running');
    else this.statuses.delete(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) this.emit('session.updated', { session: this.summary(session) });
  }

  /* --------------------------- 状态映射 --------------------------- */

  /** U8：只读终端用一个独立挂载，避免绕过会话里 bash 的审批 */
  private terminalRunner(): Promise<ShellRunner> {
    if (!this.terminalPromise) {
      this.terminalPromise = createWorkspaceMount({
        backend: this.options.workspace.backend,
        readOnly: true,
      }).then(
        (mount) =>
          new ShellRunnerClass({
            fs: mount.fs,
            cwd: '/workspace',
            timeoutMs: 15_000,
            maxOutputChars: 20_000,
            beforeRun: () => mount.workspace.refreshIndex(),
          }),
      );
    }
    return this.terminalPromise;
  }

  private requireSession(id: string): StoredSession {
    const session = this.sessions.get(id);
    if (!session) throw new EngineProtocolError({ code: 'not_found', message: `没有这个会话：${id}` });
    return session;
  }

  private providerId(): string {
    return (this.options.model.providerName ?? 'light').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'light';
  }

  /**
   * 账号模式拉一次 `/models` 并缓存 5 分钟；普通 API Key 渠道返回空数组，
   * 调用方回退到当前模型。网络/解析失败也返回空，不阻塞会话。
   */
  private async modelCatalog(): Promise<ModelOption[]> {
    const config = this.options.model;
    const canFetchWithKey = Boolean(config.apiKey && isDeepSeekEndpoint(config.baseURL));
    if (!config.authToken && !canFetchWithKey) return [];
    const now = this.now();
    if (this.catalogCache && now - this.catalogCache.at < 5 * 60_000) return this.catalogCache.models;
    const catalog = await listProviderModels({
      baseURL: config.baseURL,
      ...(config.authToken ? { authToken: config.authToken } : { apiKey: config.apiKey }),
    });
    const models: ModelOption[] = catalog.map((item) => {
      const reasoning = resolveLightModelReasoning({
        modelId: item.id,
        modelName: item.name,
        baseURL: config.baseURL,
        ...(item.efforts ? { serverEfforts: item.efforts } : {}),
        ...(item.defaultEffort ? { serverDefaultEffort: item.defaultEffort } : {}),
      });
      return {
        provider: this.providerId(),
        providerName: config.providerName ?? 'DeepSeek',
        id: item.id,
        name: item.name ?? item.id,
        description: config.authToken ? 'DeepSeek 账号模型目录' : 'DeepSeek 模型目录',
        ...(reasoning.efforts ? { efforts: reasoning.efforts } : {}),
        ...(reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
      };
    });
    this.catalogCache = { at: now, models };
    return models;
  }

  private modelChoice(): ModelChoice {
    return {
      provider: this.providerId(),
      model: this.options.model.model,
      ...(this.options.model.reasoningEffort
        ? { reasoningEffort: this.options.model.reasoningEffort }
        : {}),
    };
  }

  /** 当前会话实际用的模型是否声明视觉；未知模型按不支持处理 */
  private visionEnabledFor(session: StoredSession): boolean {
    const model = session.model?.model ?? this.options.model.model;
    return this.options.model.supportsVision ?? supportsVisionModel(model);
  }

  private modelConfigForSession(session: StoredSession): LightModelConfig {
    return session.model?.model
      ? {
          ...this.options.model,
          model: session.model.model,
          ...(session.model.reasoningEffort ? { reasoningEffort: session.model.reasoningEffort } : {}),
        }
      : this.options.model;
  }

  /** 支持 DeepSeek Files API 时，自动把 PDF/PPTX 等上传换回 file_id 并缓存 */
  private async prepareRemoteFiles(
    files: FileRef[] | undefined,
    session: StoredSession,
  ): Promise<{ remoteFiles: RemoteFileRef[]; parsedPaths: Set<string> }> {
    const remoteFiles: RemoteFileRef[] = [];
    const parsedPaths = new Set<string>();
    if (!files || files.length === 0) return { remoteFiles, parsedPaths };
    const model = this.modelConfigForSession(session);
    if (!supportsDeepSeekFilesApi(model)) return { remoteFiles, parsedPaths };

    for (const file of files) {
      if (!shouldUploadViaDeepSeekFiles(file)) continue;
      const rel = file.relPath.replace(/^\/+/, '');
      const cacheKey = `${file.hash || rel}|${model.baseURL}|${model.authToken ? 'acct' : 'key'}`;
      const cached = this.remoteFileCache.get(cacheKey);
      if (cached) {
        remoteFiles.push(cached);
        parsedPaths.add(file.relPath);
        continue;
      }
      try {
        const uploaded = await uploadDeepSeekFile(model, file, {
          readBytes: () => this.options.workspace.readFileBuffer(`/${rel}`),
        });
        const ref: RemoteFileRef = {
          fileId: uploaded.fileId,
          name: uploaded.filename,
          ...(file.mime ? { mime: file.mime } : {}),
          purpose: uploaded.purpose,
        };
        this.remoteFileCache.set(cacheKey, ref);
        remoteFiles.push(ref);
        parsedPaths.add(file.relPath);
      } catch (error) {
        this.options.onWarn?.(
          `DeepSeek Files API 上传失败（将回退为路径引用）：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { remoteFiles, parsedPaths };
  }

  /**
   * 附件只给路径：`/workspace/<relPath>`；图片按视觉能力附加 data URL 引用。
   * 路径不合法（不在 uploads、带 `..`）统一转成 bad_request，绝不拼进工作区外。
   */
  private buildUserInput(
    text: string,
    files: FileRef[] | undefined,
    session: StoredSession,
    parsedPaths?: ReadonlySet<string>,
  ): { body: string; imageFiles?: VisionFileRef[] } {
    try {
      const selection = selectVisionFiles(files, this.visionEnabledFor(session));
      const visionPaths = new Set(selection.accepted.map((file) => file.relPath));
      const body = promptWithFiles(text, files, WORKSPACE_MOUNT, {
        ...(visionPaths.size > 0 ? { visionPaths } : {}),
        ...(parsedPaths && parsedPaths.size > 0 ? { parsedPaths } : {}),
        ...(selection.note ? { visionNote: selection.note } : {}),
      }).trim();
      const imageFiles = selection.accepted.map(visionFileRef);
      return { body, ...(imageFiles.length > 0 ? { imageFiles } : {}) };
    } catch (error) {
      if (error instanceof AttachmentPathError) {
        throw new EngineProtocolError({
          code: 'bad_request',
          message: error.message,
          hint: '附件应由 App 收件管线放进 /workspace/uploads，不能带 ../ 之类的路径',
        });
      }
      throw error;
    }
  }

  private appendUserMessage(
    session: StoredSession,
    text: string,
    imageFiles?: VisionFileRef[],
    remoteFiles?: RemoteFileRef[],
  ): void {
    session.history.push({
      role: 'user',
      content: text,
      ...(imageFiles && imageFiles.length > 0 ? { imageFiles } : {}),
      ...(remoteFiles && remoteFiles.length > 0 ? { remoteFiles } : {}),
    });
    const turn = userTurnFromText(text, this.now);
    session.turns.push(turn);
    if (session.title === '新会话' || session.title.length === 0) {
      const previewTitle = formatUserTurnPreview(text, 18);
      session.title = previewTitle || '新会话';
      session.autoTitlePending = true;
    }
    session.updatedAt = this.now();
    this.emit('block.appended', { sessionId: session.id, runId: '', turn });
    this.emit('session.updated', { session: this.summary(session) });
  }

  private async save(session: StoredSession): Promise<void> {
    session.updatedAt = this.now();
    await this.repo.save(session);
    this.emit('session.updated', { session: this.summary(session) });
  }

  private statusOf(session: StoredSession): SessionStatus {
    return this.statuses.get(session.id) ?? 'idle';
  }

  private previewOf(session: StoredSession): string {
    for (let i = session.turns.length - 1; i >= 0; i -= 1) {
      const turn = session.turns[i];
      if (!turn) continue;
      for (const block of turn.blocks) {
        if (block.kind === 'text' && block.text.trim()) {
          return turn.role === 'user'
            ? formatUserTurnPreview(block.text, 60)
            : block.text.trim().slice(0, 60);
        }
      }
    }
    return '';
  }

  private summary(session: StoredSession): SessionSummary {
    const status = this.statusOf(session);
    const metrics = computeSessionMetrics({ turns: session.turns });
    const hasMetrics = Boolean(metrics.tokenUsage || metrics.llmMs || metrics.toolMs);
    return {
      id: session.id,
      title: session.title,
      presetId: session.presetId,
      workspaceId: session.workspaceId,
      hostId: LIGHT_HOST_ID,
      status,
      updatedAt: session.updatedAt,
      unread: 0,
      preview: this.previewOf(session),
      pinned: session.pinned,
      ...(status === 'running' ? { runningSince: session.updatedAt } : {}),
      ...(hasMetrics ? { metrics } : {}),
    };
  }

  private contractOf(session: StoredSession): CapabilityContract {
    const preset = PRESETS.find((candidate) => candidate.id === session.presetId) ?? PRESETS[0]!;
    if (session.permission === 'read-only') {
      return {
        tools: toolsForPermission('read-only').map((tool) => tool.name),
        fs: [{ path: WORKSPACE_MOUNT, mode: 'ro' }],
        net: 'allow',
      };
    }
    return preset.contract;
  }

  private detail(session: StoredSession): SessionDetail {
    return {
      ...this.summary(session),
      turns: session.turns.map((turn) => ({ ...turn, blocks: turn.blocks.map((block) => ({ ...block })) })),
      ...(session.model ? { model: session.model } : {}),
      permission: session.permission,
      contract: this.contractOf(session),
    };
  }
}
