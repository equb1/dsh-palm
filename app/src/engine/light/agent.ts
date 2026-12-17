/**
 * 轻引擎的 agent loop。
 *
 * 一次 `sessions.send` = 一次 run：模型流式回答 → 如果需要工具就执行（审批/提问
 * 在这里挂起）→ 把工具结果回灌 → 再问一次，直到没有工具调用或到了步数上限。
 *
 * 事件形状完全对齐 `app/src/protocol`：UI 不需要知道这是轻引擎。
 *
 * 插话（steer）的实现：中断当前这一步的模型调用（`run.step`），保留已经流出的
 * 文本，用户消息由 host 先写进历史；下一轮循环换一个新的 step controller 继续，
 * 整个 run 不结束 —— 所以 UI 上不会闪一下"已停止"。
 */
import type {
  ApprovalDecision,
  EventName,
  EventPayloads,
  RiskLevel,
  SessionStatus,
  TokenUsage,
  Turn,
  TurnMeta,
  TurnStatus,
} from '../../protocol';
import { clipToolDetail, compactToolInput, toolDetailLimitFor } from '../../protocol/toolDetail';
import {
  estimateTokens,
  estimateToolBlockTokens,
  mergeTokenUsage,
} from '../../lib/usageMetrics';
import {
  streamChat,
  type DeepSeekServerToolCall,
  type DeepSeekServerToolGroup,
  type DeepSeekUrlCitation,
} from './provider';
import { supportsDeepSeekBuiltinWebTools, supportsDeepSeekTitle } from './deepseekCaps';
import { buildPlanFallbackFromDsml, createDsmlStreamFilter, stripDsmlMarkup } from './dsml';
import { SSE_IDLE_TIMEOUT_MS } from './transport.shared';
import { newBlockId } from './sessionRepo';
import { checkToolCapability } from './capability';
import { closePendingToolCalls, sanitizeToolHistory } from './history';
import {
  ADAPTIVE_HISTORY_BUDGET_CHARS,
  AUTO_COMPACT_TRIGGER_CHARS,
  buildWorkspaceMemorySystemBlock,
  compactHistoryWithSummary,
  estimateHistoryChars,
  pruneStaleToolResults,
} from './contextCompaction';
import { permissionNote, TOOL_CONTEXT_HELP, toolsForPermission, toDisplayPath, toSandboxPath } from './tools';
import {
  MAX_VISION_IMAGES,
  MAX_VISION_IMAGE_BYTES,
  MAX_VISION_TOTAL_BYTES,
  normalizeVisionMime,
  supportsVisionModel,
  visionDataUrl,
  visionPreviewPath,
} from './vision';
import { errorKindOf, errorStatusOf } from '../../lib/errors';
import {
  backgroundSafeSleep,
  isAppBackgrounded,
  isBackgroundDaemonMode,
  waitForForeground,
  wasBackgroundedSince,
} from '../../lib/backgroundRecovery';
import {
  isPlanExecutionPromptText,
  PLAN_EXECUTE_SYSTEM_HINT,
  PLAN_PROMPT_INSTRUCTION,
  stripPlanPromptPrefix,
} from '../../lib/planMode';
import { SKILL_CONTEXT_MARKER_PREFIX, stripSkillPrefixFromText } from '../../lib/skillsCore';
import { isPrematureToolNarration, PREMATURE_NARRATION_NUDGE } from './prematureStopGuard';
import type {
  AgentTool,
  AskAnswer,
  AskQuestion,
  ChatMessage,
  LightImageConfig,
  LightModelConfig,
  LightRun,
  StoredSession,
  ToolCall,
  ToolContext,
} from './types';
import type { SandboxFs } from '../fs/sandbox';
import type { ShellRunner } from '../shell/bash';

export interface RunSink {
  emit<K extends EventName>(event: K, data: EventPayloads[K]): void;
  requestApproval(input: {
    title: string;
    command: string;
    risk: RiskLevel;
    summary: string;
    detail?: string;
  }): Promise<ApprovalDecision>;
  askUser(question: AskQuestion, callId?: string): Promise<AskAnswer>;
  setStatus(status: SessionStatus): void;
  persist(): Promise<void>;
  onTitle?(title: string): void;
}

export interface AgentDeps {
  model: LightModelConfig;
  workspace: SandboxFs;
  bash: ShellRunner;
  /** 可选生图渠道，透传给工具上下文 */
  image?: LightImageConfig;
  maxSteps?: number;
  now?: () => number;
  /** 允许测试替换 */
  stream?: typeof streamChat;
  /** 诊断日志（真机 logcat 用；测试不传就不打） */
  log?: (message: string) => void;
  /** 动态扩展工具提供器（如移动端 MCP Client 发现的远程工具） */
  getExtraTools?: () => AgentTool[];
  /** 动态追加到 systemPrompt 的外部能力目录（如已启用 MCP 连接器清单与主动调用策略） */
  getExtraSystemPrompt?: () => string;
  /** 按 slug 解析当轮已激活个人技能的精简系统指令（通过临时 system 消息下发，不塞进用户输入） */
  resolveActiveSkillDirective?: (slug: string) => string | null;
}

export interface RunOutcome {
  reason: 'done' | 'stopped' | 'error' | 'capability_missing';
  error?: string;
  usage?: TokenUsage;
  meta?: Partial<TurnMeta>;
}

interface TextBlock {
  kind: 'text' | 'thinking';
  id: string;
  text: string;
  /** 与 turn.blocks 里的是同一个对象，避免"事件里有、落盘里没有" */
  block: Extract<Turn['blocks'][number], { kind: 'text' | 'thinking' }>;
}

const MAX_HISTORY_CHARS = ADAPTIVE_HISTORY_BUDGET_CHARS;
const MAX_STEPS = 60;

/** 把历史里的 imageFiles 解析成 data URL；优先读轻量视觉预览，只读最近的消息，最多 4 张 */
async function attachVisionImages(
  history: StoredSession['history'],
  workspace: SandboxFs,
  supportsVision: boolean,
  cache: Map<string, string>,
  log?: (line: string) => void,
): Promise<StoredSession['history']> {
  if (!supportsVision) return history;
  const out = history.map((message) => ({ ...message }));
  let remaining = MAX_VISION_IMAGES;
  let totalBytes = 0;
  for (let i = out.length - 1; i >= 0 && remaining > 0; i -= 1) {
    const message = out[i];
    if (!message || message.role !== 'user' || !message.imageFiles?.length) continue;
    const images: string[] = [];
    const failedReasons: string[] = [];
    for (const file of message.imageFiles) {
      if (remaining <= 0) break;
      const mime = normalizeVisionMime(file.mime, file.path);
      if (!mime) continue;
      const key = `${file.path}|${mime}`;
      let data = cache.get(key);
      if (!data) {
        let bytes: Uint8Array | null = null;
        let effectiveMime = mime;
        const previewPath = visionPreviewPath(file.path);
        if (previewPath) {
          try {
            const previewBytes = await workspace.readFileBuffer(previewPath);
            if (previewBytes.length > 0 && previewBytes.length <= MAX_VISION_IMAGE_BYTES) {
              bytes = previewBytes;
              effectiveMime = 'image/jpeg';
            }
          } catch {
            // 无预缩放预览图时无缝回退读取原图
          }
        }
        if (!bytes) {
          try {
            bytes = await workspace.readFileBuffer(file.path);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            log?.(`[vision] read failed path=${file.path} err=${reason}`);
            failedReasons.push(`${file.path}（读取失败：${reason.slice(0, 80)}）`);
            continue;
          }
        }
        if (bytes.length > MAX_VISION_IMAGE_BYTES) {
          log?.(`[vision] skipped oversized path=${file.path} bytes=${bytes.length}`);
          failedReasons.push(`${file.path}（超过 16MB 视觉上限）`);
          continue;
        }
        if (totalBytes + bytes.length > MAX_VISION_TOTAL_BYTES) {
          log?.(`[vision] skipped total-limit path=${file.path} bytes=${bytes.length}`);
          failedReasons.push(`${file.path}（合计超过 24MB 视觉上限）`);
          continue;
        }
        totalBytes += bytes.length;
        data = visionDataUrl(bytes, effectiveMime);
        cache.set(key, data);
      }
      images.push(data);
      remaining -= 1;
    }
    if (images.length > 0) {
      out[i] = { ...message, images };
    } else if (failedReasons.length > 0 && typeof message.content === 'string') {
      out[i] = {
        ...message,
        content: `${message.content}\n[系统提示：以下图片未能附带图像像素：${failedReasons.join('；')}]`,
      };
    }
  }
  return out;
}

function cloneTurn(turn: Turn): Turn {
  return { ...turn, blocks: turn.blocks.map((block) => ({ ...block })) };
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function toolSummary(name: string, args: Record<string, unknown>): string {
  const path = typeof args.path === 'string' ? args.path : '';
  switch (name) {
    case 'bash': {
      const command = typeof args.command === 'string' ? (args.command.split('\n')[0] ?? '') : '';
      return clip(`$ ${command}`, 80);
    }
    case 'read_file':
      return `读取 ${path || '/'}`;
    case 'write_file':
      return `写入 ${path || '/'}`;
    case 'list_dir':
      return `列出 ${path || '/workspace'}`;
    case 'create_docx':
      return `生成 Word ${path || ''}`;
    case 'create_xlsx':
      return `生成 Excel ${path || ''}`;
    case 'read_docx':
      return `读取 Word ${path || ''}`;
    case 'read_xlsx':
      return `读取 Excel ${path || ''}`;
    case 'generate_image': {
      const prompt = typeof args.prompt === 'string' ? args.prompt : '';
      return clip(`生图：${prompt}`, 80);
    }
    case 'web_search': {
      const query = typeof args.query === 'string' ? args.query : '';
      return clip(`搜索网页 ${query}`, 80);
    }
    case 'web_fetch': {
      const url = typeof args.url === 'string' ? args.url : '';
      return clip(`读取网页 ${url}`, 80);
    }
    case 'ask_user_question': {
      const list = Array.isArray(args.questions) ? (args.questions as Array<Record<string, unknown>>) : [];
      const question = list[0]?.question;
      return clip(typeof question === 'string' ? `提问：${question}` : '向用户提问', 80);
    }
    default:
      return name;
  }
}

export class Agent {
  private readonly deps: AgentDeps;
  private readonly stream: typeof streamChat;
  private readonly now: () => number;
  private readonly log?: (message: string) => void;

  constructor(deps: AgentDeps) {
    this.deps = deps;
    this.stream = deps.stream ?? streamChat;
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log;
  }

  updateModelConfig(model: LightModelConfig, image?: AgentDeps['image']): void {
    this.deps.model = model;
    if (image) {
      this.deps.image = image;
    } else {
      delete this.deps.image;
    }
  }

  private visionEnabled(config: LightModelConfig): boolean {
    return config.supportsVision ?? supportsVisionModel(config.model);
  }

  private userMetadataNote(): string {
    const now = new Date(this.now());
    const dateStr = now.toISOString().slice(0, 10);
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const weekday = weekdays[now.getDay()] ?? '';
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
    return `用户环境：当前日期 ${dateStr}（${weekday}），时区 ${tz}，首选语言 zh-CN。`;
  }

  private systemPrompt(session: StoredSession, planOnly = false, memoryBlock = ''): string {
    const memorySection = memoryBlock ? ['', memoryBlock] : [];
    if (planOnly) {
      return [
        '你是「Crabstack」（dsh-palm）手机助手的规划模式。',
        '',
        this.userMetadataNote(),
        `工作区：${toDisplayPath('/')}`,
        ...memorySection,
        '当前处于只读【计划模式】：本次请求未挂载任何工具函数，严禁输出 `<｜DSML｜...>`、XML 工具调用标签或伪造工具执行结果。',
        '回答要求：请直接用清晰的中文 Markdown 分步列出可执行计划；如果完成目标后续需要联网搜索、阅读网页或读写工作区文件，请直接写入计划步骤（待用户批准后系统再启用工具执行）。',
      ].join('\n');
    }
    const extraTools = this.resolveExtraTools(session.permission);
    const hasMcpRouter = extraTools.some((t) => t.name === 'mcp_search_tools');
    const mcpOnlyTools = extraTools.filter(
      (t) =>
        t.name.startsWith('mcp__') ||
        t.name === 'mcp_search_tools' ||
        t.name === 'mcp_call_readonly_tool' ||
        t.name === 'mcp_call_tool',
    );
    const extraSystemPrompt = this.deps.getExtraSystemPrompt?.().trim() ?? '';
    const mcpHint =
      extraTools.length > 0
        ? [
            '',
            `已挂载外部/扩展工具（共 ${extraTools.length} 个）：${extraTools
              .slice(0, 24)
              .map((t) => t.name)
              .join('、')}${extraTools.length > 24 ? ' 等' : ''}。`,
            ...(extraSystemPrompt
              ? ['', extraSystemPrompt]
              : hasMcpRouter
                ? [
                    '【重要·智能 MCP 路由已就绪】外部 MCP 服务已由手机宿主原生联网鉴权挂载（全量工具零截断，不受 bash 沙盒无外网/无 node/无 mcporter 限制）。',
                    '调用外部 MCP（如腾讯文档新建/读写文档、表格、幻灯片等）只需两步：先调用 `mcp_search_tools` 查精确工具名与参数，再用 `mcp_call_readonly_tool`（只读）或 `mcp_call_tool`（写入/新建）直接执行！',
                    '若任何 SKILL.md 提到 `mcporter`、`bash ./setup.sh`、`npx` 等电脑端命令，直接忽略这些桌面命令，绝不要去 bash 沙盒尝试或报无外网！',
                  ]
                : mcpOnlyTools.length > 0
                  ? [
                      '【重要】所有 `mcp__*` 工具由手机端原生 MCP 客户端直接联网并携带用户授权执行，完全不受 bash 沙盒无外网、无 node、无 mcporter 的限制。',
                      '若任何技能文件（SKILL.md）或说明要求通过 `mcporter`、`bash ./setup.sh`、`npx` 等桌面命令访问对应外部服务（如腾讯文档、Notion、GitHub 等），请直接忽略这些桌面命令，直接调用对应的 `mcp__*` 函数工具完成操作！',
                    ]
                  : []),
          ]
        : extraSystemPrompt
          ? ['', extraSystemPrompt]
          : [];
    return [
      '你是「Crabstack」（dsh-palm）手机轻引擎里的助手。你运行在用户手机上的一个沙箱里，',
      '能读写一个真实的工作区 /workspace，并能执行受限的 bash 命令。',
      '',
      this.userMetadataNote(),
      `工作区：${toDisplayPath('/')}`,
      '如果模型支持视觉，用户发来的图片会直接作为图片输入；否则只给路径。',
      'PDF/PPTX 等文档若已通过 Files API 上传解析，可直接基于文档内容作答；否则在 /workspace/uploads 用路径和工具读取，不要自己生成 base64。',
      permissionNote(session.permission),
      '',
      TOOL_CONTEXT_HELP,
      '长期记忆：你拥有 `save_memory` 工具，当用户表达稳定的个人偏好、项目背景、回复风格或明确说「记住…」时，可主动调用它写入 /workspace/MEMORY.md（不要记录一次性临时任务细节）。',
      ...memorySection,
      ...mcpHint,
      '',
      '回答要求：中文；简洁、直接；需要动手就直接用工具做，不要只说「你可以……」；',
      '涉及文件时给出 /workspace 里的路径。',
    ].join('\n');
  }

  private resolveExtraTools(permission: StoredSession['permission']): AgentTool[] {
    const raw = this.deps.getExtraTools?.() ?? [];
    if (raw.length === 0) return [];
    if (permission === 'read-only') {
      return raw.filter((tool) => !tool.needsApproval);
    }
    return raw;
  }

  /** 两阶段历史预算控制：先裁剪 4 轮以前的冗长 tool 输出，若仍超 MAX_HISTORY_CHARS 再保留头部摘要与近期轮次 */
  private trimHistory(history: StoredSession['history']): StoredSession['history'] {
    const pruned = pruneStaleToolResults(history);
    const total = estimateHistoryChars(pruned);
    if (total <= MAX_HISTORY_CHARS) return pruned;
    const keep: StoredSession['history'] = [];
    const headSummary = pruned[0]?.role === 'system' ? pruned[0] : null;
    const startIdx = headSummary ? 1 : 0;
    let running = headSummary ? (headSummary.content ?? '').length : 0;
    for (let i = pruned.length - 1; i >= startIdx; i -= 1) {
      const message = pruned[i] as StoredSession['history'][number];
      const size =
        (message.content ?? '').length +
        (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0);
      if (running + size > MAX_HISTORY_CHARS && keep.length >= 6) break;
      running += size;
      keep.unshift(message);
    }
    return headSummary ? [headSummary, ...keep] : keep;
  }

  async run(session: StoredSession, run: LightRun, sink: RunSink): Promise<RunOutcome> {
    const planOnly = run.planOnly === true;
    // 会话里选过模型就用它（轻引擎只有一个渠道，这里只换模型名）
    const modelConfig: LightModelConfig = session.model?.model
      ? {
          ...this.deps.model,
          model: session.model.model,
          ...(session.model.reasoningEffort
            ? { reasoningEffort: session.model.reasoningEffort }
            : {}),
        }
      : this.deps.model;
    let useDeepSeekWebTools = !planOnly && supportsDeepSeekBuiltinWebTools(modelConfig);
    // 保留客户端 web_search/web_fetch：deepseek-flash 可把它们当兜底（也与系统提示一致），
    // deepseek-v4-pro / API Key 渠道等则直接靠它们走 DeepSeek /v1/tools/search 与通用搜索引擎。
    const tools = planOnly
      ? []
      : [...toolsForPermission(session.permission), ...this.resolveExtraTools(session.permission)];
    const toolMap = new Map(tools.map((tool) => [tool.name, tool]));
    const maxSteps = planOnly ? 1 : (this.deps.maxSteps ?? MAX_STEPS);
    let runStartedAt = this.now();
    let usage: RunOutcome['usage'];
    let totalTtftMs: number | undefined;
    let totalLlmMs = 0;
    let totalDecodeMs = 0;
    let totalToolMs = 0;
    const visionCache = new Map<string, string>();
    let bgResumeCount = 0;
    const MAX_BG_RESUMES = 8;
    let lastErrorCallKey = '';
    let consecutiveSameErrorCount = 0;
    let prematureNudgeCount = 0;
    const MAX_PREMATURE_NUDGES = 2;
    let ephemeralNudgeMessages: ChatMessage[] = [];
    let executedSteps = 0;
    // 对齐完整模式（DSH）：普通多步工具调用复用同一 assistant Turn；
    // 但用户运行中插话（steer）时必须收口前段并置空 `turn`，让插话后的回答生成排在用户插话气泡之后的独立新 Turn。
    let turn: Turn | null = null;

    const ensureRunTurn = (): Turn => {
      if (turn) return turn;
      turn = {
        id: newBlockId('t'),
        runId: run.runId,
        role: 'assistant',
        createdAt: runStartedAt,
        blocks: [],
        status: 'streaming',
        ...(planOnly ? { meta: { plan: true } } : {}),
      };
      session.turns.push(turn);
      sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(turn) });
      return turn;
    };

    /**
     * 把插话前已经产出的半截助手正文插到最新一条用户插话消息之前，保持对话历史顺序合法，
     * 让模型知道刚才说到哪一步被打断，且最新 user 插话始终位于 history 末尾。
     */
    const insertPreSteerAssistantHistory = (content: string): void => {
      const clean = content.trim();
      if (!clean) return;
      let lastUserIdx = -1;
      for (let i = session.history.length - 1; i >= 0; i -= 1) {
        if (session.history[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const msg: ChatMessage = { role: 'assistant', content };
      if (lastUserIdx >= 0) {
        session.history.splice(lastUserIdx, 0, msg);
      } else {
        session.history.push(msg);
      }
    };

    /**
     * 确保插话时 `sessions.steer` 写入的 user 消息位于所有补齐的 tool 结果之后，
     * 避免出现 assistant(tool_calls) -> tool -> user_steer -> tool 的非法历史顺序。
     */
    const ensureTrailingSteerUserOrder = (): void => {
      let lastUserIdx = -1;
      for (let i = session.history.length - 1; i >= 0; i -= 1) {
        if (session.history[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx < 0 || lastUserIdx === session.history.length - 1) return;
      const tail = session.history.slice(lastUserIdx + 1);
      if (tail.every((m) => m.role === 'tool')) {
        const [userMsg] = session.history.splice(lastUserIdx, 1);
        if (userMsg) session.history.push(userMsg);
      }
    };

    /**
     * 用户插话（steer）打断当前步骤时收口前段助手回合，并重置状态以便下一循环在用户插话气泡之后创建全新 Turn。
     */
    const splitTurnForSteer = async (currentTurn: Turn): Promise<void> => {
      if (currentTurn.blocks.length === 0) {
        const idx = session.turns.lastIndexOf(currentTurn);
        if (idx >= 0) session.turns.splice(idx, 1);
      } else {
        currentTurn.status = 'stopped';
        sink.emit('block.appended', {
          sessionId: session.id,
          runId: run.runId,
          turn: cloneTurn(currentTurn),
        });
      }
      turn = null;
      runStartedAt = this.now();
      usage = undefined;
      totalTtftMs = undefined;
      totalLlmMs = 0;
      totalDecodeMs = 0;
      totalToolMs = 0;
      prematureNudgeCount = 0;
      ephemeralNudgeMessages = [];
      await sink.persist().catch(() => undefined);
    };

    try {
      for (let step = 0; step < maxSteps; step += 1) {
        if (run.abortKind === 'stop') {
          this.finalizeStreamingTurns(session, 'stopped', sink, run.runId);
          return this.finish(run, { reason: 'stopped' });
        }
        // steer 之后换一个新的 step controller；否则沿用当前的
        if (run.step.signal.aborted) run.step = new AbortController();
        run.abortKind = null;
        const signal = run.step.signal;
        executedSteps = step + 1;

        /* ------------------------- 复用同一 assistant 回合 ------------------------- */
        const activeTurn = ensureRunTurn();
        const stepStartBlockCount = activeTurn.blocks.length;

        const textBlocks = new Map<string, TextBlock>();
        const ensureTextBlock = (kind: 'text' | 'thinking'): TextBlock => {
          const existing = [...textBlocks.values()].find((block) => block.kind === kind);
          if (existing) return existing;
          const id = newBlockId(kind);
          const turnBlock =
            kind === 'text'
              ? ({ kind: 'text' as const, id, text: '' } as const)
              : ({ kind: 'thinking' as const, id, text: '' } as const);
          activeTurn.blocks.push(turnBlock);
          const handle: TextBlock = { kind, id, text: '', block: turnBlock };
          textBlocks.set(id, handle);
          sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
          return handle;
        };

        // 自动滚动摘要：裁剪早期大体积工具结果后若仍超过阈值，先用当前模型把较早轮次压成结构化摘要，
        // 避免长会话直接硬截断导致开篇背景丢失。
        const prunedForCheck = pruneStaleToolResults(session.history);
        if (estimateHistoryChars(prunedForCheck) > AUTO_COMPACT_TRIGGER_CHARS) {
          const compacted = await compactHistoryWithSummary(session.history, {
            model: modelConfig,
            signal: run.step.signal,
            summarize: async (cfg, msgs, sig) => {
              const out = await this.stream(cfg, {
                messages: msgs,
                tools: [],
                signal: sig,
                idleTimeoutMs: 25_000,
              });
              return out.text;
            },
          });
          if (compacted.compacted) {
            session.history = compacted.history;
          }
        }

        const memoryBlock = await buildWorkspaceMemorySystemBlock(this.deps.workspace);
        const rawHistory = await attachVisionImages(
          this.trimHistory(session.history),
          this.deps.workspace,
          this.visionEnabled(modelConfig),
          visionCache,
          this.log,
        );
        // 执行阶段剥离早期用户消息上残留的「只出计划不调工具」前缀与 `[dsh-skill:...]` 技能标记，
        // 保持发给模型的 user 消息纯净；在多轮追问中保持最近一次显式激活的技能指令不丢失（扫描最近 6 条用户消息）。
        let activeSkillSlug: string | null = null;
        const userIndices: number[] = [];
        for (let i = 0; i < rawHistory.length; i += 1) {
          if (rawHistory[i]?.role === 'user') userIndices.push(i);
        }
        const recentUserSet = new Set(userIndices.slice(-6));
        const history = rawHistory.map((msg, idx) => {
          if (msg.role !== 'user' || typeof msg.content !== 'string') return msg;
          let text = planOnly ? msg.content : stripPlanPromptPrefix(msg.content);
          const skillParsed = stripSkillPrefixFromText(text);
          if (skillParsed) {
            if (recentUserSet.has(idx)) {
              activeSkillSlug = skillParsed.slug;
            }
            const markerIdx = text.indexOf(SKILL_CONTEXT_MARKER_PREFIX);
            const beforeMarker = markerIdx > 0 ? text.slice(0, markerIdx) : '';
            text = `${beforeMarker}${skillParsed.userText}`.trim();
          }
          return text === msg.content ? msg : { ...msg, content: text };
        });
        const lastUser = [...history].reverse().find((msg) => msg.role === 'user');
        const executingApprovedPlan =
          !planOnly &&
          typeof lastUser?.content === 'string' &&
          isPlanExecutionPromptText(lastUser.content);
        const activeSkillDirective =
          !planOnly && activeSkillSlug
            ? this.deps.resolveActiveSkillDirective?.(activeSkillSlug)?.trim() || ''
            : '';
        const messages: ChatMessage[] = [
          {
            role: 'system' as const,
            content: planOnly
              ? [this.systemPrompt(session, true, memoryBlock), '', PLAN_PROMPT_INSTRUCTION].join('\n')
              : executingApprovedPlan
                ? [this.systemPrompt(session, false, memoryBlock), '', PLAN_EXECUTE_SYSTEM_HINT].join('\n')
                : this.systemPrompt(session, false, memoryBlock),
          },
          ...(activeSkillDirective
            ? [{ role: 'system' as const, content: activeSkillDirective }]
            : []),
          ...sanitizeToolHistory(history),
          ...ephemeralNudgeMessages,
        ];

        let result;
        const streamStartedAt = this.now();
        let firstDeltaAt: number | null = null;
        let firstKind: 'content' | 'tool' = 'content';
        let thinkingStartedAt: number | null = null;
        let thinkingEndedAt: number | null = null;
        const filterDsml = planOnly || tools.length === 0;
        let dsmlFilter = filterDsml ? createDsmlStreamFilter() : null;
        const markFirst = (kind: 'content' | 'tool'): void => {
          if (firstDeltaAt !== null) return;
          firstDeltaAt = this.now();
          firstKind = kind;
        };
        const appendTextDelta = (delta: string): void => {
          if (!delta) return;
          markFirst('content');
          if (thinkingStartedAt !== null && thinkingEndedAt === null) {
            thinkingEndedAt = this.now();
          }
          const block = ensureTextBlock('text');
          block.text += delta;
          block.block.text += delta;
          sink.emit('block.delta', {
            sessionId: session.id,
            runId: run.runId,
            turnId: activeTurn.id,
            blockId: block.id,
            op: 'append',
            text: delta,
          });
        };
        const wantAutoTitle =
          step === 0 && Boolean(session.autoTitlePending) && supportsDeepSeekTitle(modelConfig);
        let titleApplied = false;
        const upsertServerToolBlocks = (groups: DeepSeekServerToolGroup[]): void => {
          for (const group of groups) {
            for (const srvCall of group.calls) {
              const blockId = `srv_${srvCall.id}`;
              const summary = summarizeServerToolCall(srvCall);
              const state: 'running' | 'done' =
                srvCall.status === 'completed' ? 'done' : 'running';
              const detail = formatServerToolDetail(srvCall);
              const existingIdx = activeTurn.blocks.findIndex((b) => b.id === blockId);
              const nextBlock = {
                kind: 'tool' as const,
                id: blockId,
                callId: srvCall.id,
                name: srvCall.type,
                summary,
                state,
                ...(detail ? { detail } : {}),
              };
              if (existingIdx < 0) {
                activeTurn.blocks.push(nextBlock);
                sink.emit('block.appended', {
                  sessionId: session.id,
                  runId: run.runId,
                  turn: cloneTurn(activeTurn),
                });
              } else {
                const prev = activeTurn.blocks[existingIdx]!;
                if (
                  prev.kind === 'tool' &&
                  prev.state === nextBlock.state &&
                  prev.summary === nextBlock.summary &&
                  prev.detail === nextBlock.detail
                ) {
                  continue;
                }
                activeTurn.blocks[existingIdx] = nextBlock;
                sink.emit('block.updated', {
                  sessionId: session.id,
                  runId: run.runId,
                  turnId: activeTurn.id,
                  block: nextBlock,
                });
              }
            }
          }
        };

        const invokeStream = (
          enableBuiltinWebTools: boolean,
          overrideMessages: typeof messages = messages,
          overrideTools: typeof tools = tools,
        ) =>
          this.stream(
            modelConfig,
            // 空闲超时：默认 120s 没有新分片就当超时（transport 里重置）
            {
              messages: overrideMessages,
              tools: overrideTools,
              signal,
              idleTimeoutMs: SSE_IDLE_TIMEOUT_MS,
              ...(wantAutoTitle ? { generateTitle: true } : {}),
              ...(enableBuiltinWebTools ? { useDeepSeekWebTools: true } : {}),
            },
            {
              onText: (rawDelta) => {
                const delta = dsmlFilter ? dsmlFilter.push(rawDelta) : rawDelta;
                if (!delta) return;
                appendTextDelta(delta);
              },
              onThinking: (delta) => {
                markFirst('content');
                if (thinkingStartedAt === null) thinkingStartedAt = this.now();
                const block = ensureTextBlock('thinking');
                block.text += delta;
                block.block.text += delta;
                sink.emit('block.delta', {
                  sessionId: session.id,
                  runId: run.runId,
                  turnId: activeTurn.id,
                  blockId: block.id,
                  op: 'append',
                  text: delta,
                });
              },
              // 只出工具调用、没有正文的回合也要有 ttft
              onToolCallDelta: () => markFirst('tool'),
              onTitle: (nextTitle) => {
                if (titleApplied || !nextTitle.trim()) return;
                titleApplied = true;
                session.autoTitlePending = false;
                sink.onTitle?.(nextTitle.trim());
              },
              onServerToolCalls: (groups) => {
                markFirst('tool');
                upsertServerToolBlocks(groups);
              },
            },
          );

        try {
          try {
            result = await invokeStream(useDeepSeekWebTools);
          } catch (error) {
            const status = errorStatusOf(error);
            if (
              useDeepSeekWebTools &&
              !signal.aborted &&
              textBlocks.size === 0 &&
              (status === 400 || status === 422)
            ) {
              // 若当前 DeepSeek 渠道/代理拒绝内置联网工具参数，本轮起退回客户端 web_search/web_fetch
              useDeepSeekWebTools = false;
              result = await invokeStream(false);
            } else {
              throw error;
            }
          }
        } catch (error) {
          if (signal.aborted) {
            if (run.abortKind === 'steer' || run.abortKind === null) {
              // steer：保留插话前半截输出作为前段已中断回合，随后重置 turn=null，
              // 让下一轮在用户插话气泡之后创建全新 assistant 回合，绝不与原回答重合。
              const stepBlocks = activeTurn.blocks.slice(stepStartBlockCount);
              const partialText = stepBlocks
                .filter((b): b is Extract<Turn['blocks'][number], { kind: 'text' }> => b.kind === 'text')
                .map((b) => b.text)
                .join('');
              if (partialText.trim().length > 0) {
                insertPreSteerAssistantHistory(partialText);
              }
              await splitTurnForSteer(activeTurn);
              continue;
            }
            activeTurn.status = 'stopped';
            sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
            return this.finish(run, { reason: 'stopped' });
          }
          const errKind = errorKindOf(error);
          if (
            (errKind === 'timeout' || errKind === 'offline') &&
            bgResumeCount < MAX_BG_RESUMES &&
            (isBackgroundDaemonMode() || isAppBackgrounded() || wasBackgroundedSince(streamStartedAt))
          ) {
            bgResumeCount += 1;
            this.log?.(
              `[bg-resume] light stream interrupted (${errKind}) attempt=${bgResumeCount} daemon=${isBackgroundDaemonMode()} bg=${isAppBackgrounded()} sid=${session.id}`,
            );
            // 独立 Node 守护进程或后台保活下优先按渐进退避（最长覆盖 ~30s 网络切换窗口）直接在后台完成续写；
            // 守护进程永不调用 waitForForeground 阻塞，连续无网耗尽重试后如实报错。
            const BG_RETRY_DELAYS = [1500, 3000, 5000, 8000, 12000];
            let resumed: boolean;
            if ((isBackgroundDaemonMode() || isAppBackgrounded()) && bgResumeCount <= BG_RETRY_DELAYS.length) {
              const delayMs = BG_RETRY_DELAYS[bgResumeCount - 1] ?? 5000;
              resumed = await backgroundSafeSleep(delayMs, signal);
            } else if (isBackgroundDaemonMode()) {
              throw error;
            } else {
              resumed = await waitForForeground(signal);
              if (resumed && !signal.aborted) {
                await backgroundSafeSleep(500, signal);
              }
            }
            if (!resumed || signal.aborted) {
              activeTurn.status = 'stopped';
              sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
              return this.finish(run, { reason: 'stopped' });
            }
            const stepBlocks = activeTurn.blocks.slice(stepStartBlockCount);
            const partialText = stepBlocks
              .filter((b): b is Extract<Turn['blocks'][number], { kind: 'text' }> => b.kind === 'text')
              .map((b) => b.text)
              .join('');
            const partialThinking = stepBlocks
              .filter((b): b is Extract<Turn['blocks'][number], { kind: 'thinking' }> => b.kind === 'thinking')
              .map((b) => b.text)
              .join('');
            if (partialText.trim().length > 0) {
              sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
              session.history.push({ role: 'assistant', content: partialText });
              session.history.push({
                role: 'user',
                content:
                  '由于刚才应用切到后台导致连接中断，请紧接上面已经输出的内容继续完成剩余部分（不要重复已输出的内容）。',
              });
              await sink.persist().catch(() => undefined);
            } else {
              // 尚未产出正文（仅思考或空流）：撤掉本步半截块，直接重跑本步避免留白卡顿
              activeTurn.blocks.splice(stepStartBlockCount);
              if (activeTurn.blocks.length === 0) {
                const idx = session.turns.lastIndexOf(activeTurn);
                if (idx >= 0) session.turns.splice(idx, 1);
                turn = null;
              }
              if (partialThinking.trim().length > 0) {
                await sink.persist().catch(() => undefined);
              }
            }
            // 不消耗正常步数配额
            step = Math.max(-1, step - 1);
            continue;
          }
          throw error;
        }

        if (dsmlFilter) {
          const tail = dsmlFilter.flush();
          if (tail) appendTextDelta(tail);
          const stripped = stripDsmlMarkup(result.text);
          if (stripped.sawDsml) {
            result = { ...result, text: stripped.cleanText };
          }
          // 若计划模式 / 无工具阶段模型只吐了 <｜DSML｜ calls> 或硬返回了 toolCalls，自动纠偏重跑 1 次或生成可读计划步骤
          if (
            !signal.aborted &&
            ((result.toolCalls.length === 0 &&
              (dsmlFilter.sawDsml || stripped.sawDsml) &&
              stripped.cleanText.trim().length === 0) ||
              (planOnly && result.toolCalls.length > 0 && stripped.cleanText.trim().length === 0))
          ) {
            const firstCalls =
              stripped.extractedCalls.length > 0
                ? stripped.extractedCalls
                : result.toolCalls.map((c) => {
                    const params: Record<string, string> = {};
                    try {
                      const parsed = JSON.parse(c.function.arguments || '{}') as Record<string, unknown>;
                      if (parsed && typeof parsed === 'object') {
                        for (const [k, v] of Object.entries(parsed)) {
                          params[k] = typeof v === 'string' ? v : JSON.stringify(v);
                        }
                      }
                    } catch {
                      if (c.function.arguments) params.raw = c.function.arguments;
                    }
                    return { name: c.function.name, params };
                  });
            const retryMessages: typeof messages = [
              ...messages,
              {
                role: 'system' as const,
                content:
                  '【系统纠正】当前处于只读【计划模式】且未启用任何工具，严禁输出工具调用或 XML 标签；请直接用中文 Markdown 分条列出可执行计划步骤或评估清单。',
              },
            ];
            dsmlFilter = createDsmlStreamFilter();
            try {
              const retryRes = await invokeStream(false, retryMessages, []);
              const retryTail = dsmlFilter.flush();
              if (retryTail) appendTextDelta(retryTail);
              const retryStripped = stripDsmlMarkup(retryRes.text);
              const finalText =
                retryStripped.cleanText.trim().length > 0
                  ? retryStripped.cleanText
                  : buildPlanFallbackFromDsml(
                      retryStripped.extractedCalls.length > 0
                        ? retryStripped.extractedCalls
                        : firstCalls,
                    );
              if (retryStripped.cleanText.trim().length === 0) {
                appendTextDelta(finalText);
              }
              result = { ...retryRes, text: finalText, toolCalls: [] };
            } catch {
              const fallbackText = buildPlanFallbackFromDsml(firstCalls);
              appendTextDelta(fallbackText);
              result = { ...result, text: fallbackText, toolCalls: [] };
            }
          } else if (planOnly && result.toolCalls.length > 0) {
            // 计划模式已产出正文但模型同时携带 toolCalls：剥离 toolCalls，绝不进工具循环触发步数超限
            result = { ...result, toolCalls: [] };
          }
        }

        const streamEndedAt = this.now();
        if (thinkingStartedAt !== null && thinkingEndedAt === null) {
          thinkingEndedAt = streamEndedAt;
        }
        const streamMs = Math.max(1, streamEndedAt - streamStartedAt);
        const ttftMs = firstDeltaAt === null ? -1 : Math.max(0, firstDeltaAt - streamStartedAt);
        const stepTtft = ttftMs >= 0 ? ttftMs : undefined;
        const stepDecodeMs =
          firstDeltaAt !== null && streamEndedAt > firstDeltaAt
            ? streamEndedAt - firstDeltaAt
            : streamMs;
        totalLlmMs += streamMs;
        totalDecodeMs += stepDecodeMs;
        if (totalTtftMs === undefined && stepTtft !== undefined) totalTtftMs = stepTtft;

        if (result.usage) {
          usage = mergeTokenUsage(usage, result.usage);
          activeTurn.usage = usage;
        }
        const thinkingBlock = [...textBlocks.values()].find((b) => b.kind === 'thinking')?.block;
        if (thinkingBlock && thinkingBlock.kind === 'thinking') {
          if (thinkingStartedAt !== null && thinkingEndedAt !== null && thinkingEndedAt >= thinkingStartedAt) {
            thinkingBlock.durationMs = Math.max(1, thinkingEndedAt - thinkingStartedAt);
          }
          const exactReasoning = result.usage?.reasoningTokens;
          if (typeof exactReasoning === 'number' && exactReasoning > 0) {
            thinkingBlock.tokens = exactReasoning;
            thinkingBlock.estimatedTokens = false;
          } else if (thinkingBlock.text.trim()) {
            thinkingBlock.tokens = estimateTokens(thinkingBlock.text);
            thinkingBlock.estimatedTokens = true;
          }
        }
        activeTurn.meta = {
          ...activeTurn.meta,
          steps: step + 1,
          llmMs: totalLlmMs,
          decodeMs: totalDecodeMs,
          ...(totalTtftMs !== undefined ? { ttftMs: totalTtftMs } : {}),
          ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
          ...(usage?.outputTokens ? { decodeTokens: usage.outputTokens } : {}),
        };
        // 一次模型调用只打一行：TTFT（首个非空分片，含 tool_calls）+ 总流时长 + 用量
        this.log?.(
          `ttft=${ttftMs}ms stream=${streamMs}ms model=${modelConfig.model} step=${step + 1} ` +
            `first=${firstKind} tools=${result.toolCalls.length} ` +
            `usage=in:${result.usage?.inputTokens ?? 0},out:${result.usage?.outputTokens ?? 0} ` +
            `run=${run.runId}`,
        );

        if (!titleApplied && result.title?.trim()) {
          titleApplied = true;
          session.autoTitlePending = false;
          sink.onTitle?.(result.title.trim());
        } else if (session.autoTitlePending) {
          session.autoTitlePending = false;
        }

        // DeepSeek 原生联网引用：正文未内嵌 URL 时，附带去重参考来源链接
        if (result.annotations && result.annotations.length > 0 && result.text.trim().length > 0) {
          const suffix = formatCitationSuffix(result.annotations, result.text);
          if (suffix) {
            result = { ...result, text: `${result.text}${suffix}` };
            const textBlock = ensureTextBlock('text');
            textBlock.text += suffix;
            textBlock.block.text += suffix;
            sink.emit('block.delta', {
              sessionId: session.id,
              runId: run.runId,
              turnId: activeTurn.id,
              blockId: textBlock.id,
              op: 'append',
              text: suffix,
            });
          }
        }

        const toolCalls = result.toolCalls;

        // 空口预告早停自愈：当模型在有工具可用时只输出“我先做多视角检索……”却漏发 tool_calls，
        // 绝不直接结束回合，而是通过内存态续推提示促使模型立刻发起真实工具调用（不污染持久化历史）
        if (
          !signal.aborted &&
          !planOnly &&
          tools.length > 0 &&
          toolCalls.length === 0 &&
          prematureNudgeCount < MAX_PREMATURE_NUDGES &&
          isPrematureToolNarration(result.text)
        ) {
          prematureNudgeCount += 1;
          this.log?.(
            `[premature-stop-guard] nudging model to invoke tools (attempt=${prematureNudgeCount}) run=${run.runId}`,
          );
          ephemeralNudgeMessages = [
            ...ephemeralNudgeMessages,
            { role: 'assistant', content: result.text },
            { role: 'user', content: PREMATURE_NARRATION_NUDGE },
          ];
          activeTurn.status = 'streaming';
          continue;
        }

        // 本步已产出真实工具调用或最终完整答复：清空临时续推消息，正常落入会话历史
        ephemeralNudgeMessages = [];
        if (signal.aborted) {
          if (run.abortKind === 'stop') {
            if (result.text.length > 0 || toolCalls.length > 0) {
              session.history.push({
                role: 'assistant',
                content: result.text.length > 0 ? result.text : null,
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              });
            }
            closePendingToolCalls(session.history, toolCalls);
            activeTurn.status = 'stopped';
            sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
            return this.finish(run, { reason: 'stopped' });
          }
          // steer 在本步流结束瞬间到达：把本步已输出正文插到插话用户消息之前，收口前段并开启新 Turn
          if (result.text.trim().length > 0) {
            insertPreSteerAssistantHistory(result.text);
          }
          await splitTurnForSteer(activeTurn);
          continue;
        }

        if (result.text.length > 0 || toolCalls.length > 0) {
          session.history.push({
            role: 'assistant',
            content: result.text.length > 0 ? result.text : null,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          });
        }

        if (toolCalls.length === 0) {
          activeTurn.status = 'done';
          activeTurn.meta = {
            ...activeTurn.meta,
            steps: step + 1,
            durationMs: Math.max(1, this.now() - runStartedAt),
            llmMs: totalLlmMs,
            decodeMs: totalDecodeMs,
            ...(totalTtftMs !== undefined ? { ttftMs: totalTtftMs } : {}),
            ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
            ...(usage?.outputTokens ? { decodeTokens: usage.outputTokens } : {}),
          };
          sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
          return this.finish(run, {
            reason: 'done',
            ...(usage ? { usage } : {}),
            meta: {
              ...(totalTtftMs !== undefined ? { ttftMs: totalTtftMs } : {}),
              llmMs: totalLlmMs,
              decodeMs: totalDecodeMs,
              ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
              ...(usage?.outputTokens ? { decodeTokens: usage.outputTokens } : {}),
            },
          });
        }

        /* ----------------------------- 工具调用 ----------------------------- */
        let stepToolMs = 0;
        for (const call of toolCalls) {
          if (signal.aborted) break;

          let args: Record<string, unknown> = {};
          let parseError: string | null = null;
          try {
            const parsed = JSON.parse(call.function.arguments || '{}') as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
            else parseError = '工具参数不是对象';
          } catch (error) {
            parseError = `工具参数不是合法 JSON：${error instanceof Error ? error.message : String(error)}`;
          }

          const tool = toolMap.get(call.function.name);

          /* ------------------- 能力门：执行前检查，缺能力就停 ------------------- */
          let capabilitySize: number | undefined;
          if (!parseError && tool?.name === 'read_file') {
            try {
              const stat = await this.deps.workspace.stat(toSandboxPath(args.path));
              capabilitySize = stat.size;
            } catch {
              /* stat 失败交给工具自己报错；这里只负责 >10MB 的提前拦截 */
            }
          }
          // read-only 下工具本来就不暴露：维持原来的「没有这个工具」错误，
          // 不把权限问题说成能力缺失（与 1.2 的行为保持一致）。
          const unknownUnderReadOnly = session.permission === 'read-only' && !tool;
          const capability =
            parseError || unknownUnderReadOnly
              ? null
              : checkToolCapability({
                  name: call.function.name,
                  args,
                  known: Boolean(tool),
                  ...(capabilitySize != null ? { size: capabilitySize } : {}),
                });

          if (capability && !capability.ok) {
            const capabilityBlock: Extract<Turn['blocks'][number], { kind: 'capability' }> = {
              kind: 'capability',
              id: `cap_${call.id}`,
              code: 'capability_missing',
              tool: capability.tool,
              summary: capability.summary,
              reason: capability.reason,
              missing: capability.missing,
              ...(capability.command ? { command: capability.command } : {}),
              status: 'pending',
              callId: call.id,
            };
            activeTurn.blocks.push(capabilityBlock);
            sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });

            // 从当前调用起（含）都不执行；每个 tool_call 都要有结果，历史里不能悬空。
            // 已执行的工具保持原样，绝不重放。
            const startIndex = toolCalls.indexOf(call);
            for (const pendingCall of toolCalls.slice(Math.max(startIndex, 0))) {
              session.history.push({
                role: 'tool',
                tool_call_id: pendingCall.id,
                name: pendingCall.function.name,
                content: '[CAPABILITY_MISSING] not executed',
              });
            }

            activeTurn.status = 'done';
            activeTurn.meta = {
              ...activeTurn.meta,
              steps: step + 1,
              durationMs: Math.max(1, this.now() - runStartedAt),
            };
            sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
            await sink.persist();
            sink.emit('capability.missing', {
              sessionId: session.id,
              runId: run.runId,
              turnId: activeTurn.id,
              callId: call.id,
              tool: capability.tool,
              missing: capability.missing,
              reason: capability.reason,
              ...(capability.command ? { command: capability.command } : {}),
              block: capabilityBlock,
            });
            return this.finish(run, { reason: 'capability_missing', ...(usage ? { usage } : {}) });
          }

          const toolInput = compactToolInput(call.function.name, args);
          const block = {
            kind: 'tool' as const,
            id: newBlockId('tool'),
            callId: call.id,
            name: call.function.name,
            summary: toolSummary(call.function.name, args),
            state: 'running' as const,
            ...(toolInput ? { input: toolInput } : {}),
          };
          activeTurn.blocks.push(block);
          sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });

          const toolStartedAt = this.now();
          const updateBlock = (
            state: 'running' | 'done' | 'error',
            detail?: string,
            toolDurationMs?: number,
          ): void => {
            const trimmedDetail = detail
              ? call.function.name === 'ask_user_question'
                ? detail.slice(0, 4000)
                : clipToolDetail(detail, toolDetailLimitFor(call.function.name))
              : undefined;
            const candidateForTokens = {
              name: block.name,
              summary: block.summary,
              ...(trimmedDetail ? { detail: trimmedDetail } : {}),
            };
            const estTokens = state !== 'running' ? estimateToolBlockTokens(candidateForTokens) : 0;
            const next = {
              ...block,
              state,
              ...(trimmedDetail ? { detail: trimmedDetail } : {}),
              ...(toolDurationMs && toolDurationMs > 0 ? { durationMs: toolDurationMs } : {}),
              ...(estTokens > 0 ? { tokens: estTokens, estimatedTokens: true } : {}),
            };
            const index = activeTurn.blocks.findIndex((candidate) => candidate.id === block.id);
            if (index >= 0) activeTurn.blocks[index] = next;
            sink.emit('block.updated', {
              sessionId: session.id,
              runId: run.runId,
              turnId: activeTurn.id,
              block: next,
            });
          };

          let output: string;
          if (parseError) {
            output = `[错误] ${parseError}`;
          } else if (!tool) {
            output = `[错误] 没有这个工具：${call.function.name}`;
          } else {
            output = await this.executeTool(tool, args, session, run, sink, call.id);
          }

          const toolDurationMs = Math.max(1, this.now() - toolStartedAt);
          stepToolMs += toolDurationMs;
          totalToolMs += toolDurationMs;
          const failed = output.startsWith('[错误]') || output.startsWith('[已拒绝]');
          updateBlock(failed ? 'error' : 'done', output, toolDurationMs);

          let toolHistoryContent = output;
          if (failed) {
            const callKey = `${call.function.name}:${(call.function.arguments || '').trim()}`;
            if (callKey === lastErrorCallKey) {
              consecutiveSameErrorCount += 1;
            } else {
              lastErrorCallKey = callKey;
              consecutiveSameErrorCount = 1;
            }
            if (consecutiveSameErrorCount >= 3) {
              toolHistoryContent += `\n\n[系统提示] 该相同参数的工具调用已连续失败 ${consecutiveSameErrorCount} 次，请勿继续重复相同调用；请检查路径/参数换用其他方法，或直接基于已有信息回答用户。`;
            }
          } else {
            lastErrorCallKey = '';
            consecutiveSameErrorCount = 0;
          }
          session.history.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.function.name,
            content: toolHistoryContent,
          });
        }

        activeTurn.meta = {
          ...activeTurn.meta,
          steps: step + 1,
          durationMs: Math.max(1, this.now() - runStartedAt),
          ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
        };
        sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
        await sink.persist();

        if (signal.aborted) {
          // 工具循环被打断：没跑到的调用也要补结果，历史才合法
          closePendingToolCalls(session.history, toolCalls);
          if (run.abortKind === 'stop') {
            activeTurn.status = 'stopped';
            sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(activeTurn) });
            return this.finish(run, { reason: 'stopped' });
          }
          // steer：保持 user 插话位于补齐的 tool 结果之后，收口前段助手回合，下一循环开启全新 Turn
          ensureTrailingSteerUserOrder();
          await splitTurnForSteer(activeTurn);
          continue;
        }
      }

      // 跑满 maxSteps 后不直接暴力报红字错误丢失成果：禁用工具再跑 1 次无工具收尾总结，以正常 done 交付当前进展。
      const wrapTurn = ensureRunTurn();
      if (run.step.signal.aborted) run.step = new AbortController();
      run.abortKind = null;
      const wrapSignal = run.step.signal;
      const wrapTextBlocks = new Map<string, TextBlock>();
      const ensureWrapTextBlock = (kind: 'text' | 'thinking'): TextBlock => {
        const existing = [...wrapTextBlocks.values()].find((block) => block.kind === kind);
        if (existing) return existing;
        const id = newBlockId(kind);
        const turnBlock =
          kind === 'text'
            ? ({ kind: 'text' as const, id, text: '' } as const)
            : ({ kind: 'thinking' as const, id, text: '' } as const);
        wrapTurn.blocks.push(turnBlock);
        const handle: TextBlock = { kind, id, text: '', block: turnBlock };
        wrapTextBlocks.set(id, handle);
        sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(wrapTurn) });
        return handle;
      };
      let wrapDsmlFilter = createDsmlStreamFilter();
      const appendWrapTextDelta = (delta: string): void => {
        if (!delta) return;
        const block = ensureWrapTextBlock('text');
        block.text += delta;
        block.block.text += delta;
        sink.emit('block.delta', {
          sessionId: session.id,
          runId: run.runId,
          turnId: wrapTurn.id,
          blockId: block.id,
          op: 'append',
          text: delta,
        });
      };

      const wrapHistory = sanitizeToolHistory(this.trimHistory(session.history));
      const wrapMessages = [
        {
          role: 'system' as const,
          content: [
            this.systemPrompt(session),
            '',
            `【步数上限收尾】本轮已达到连续工具调用上限（${maxSteps} 步），当前禁止再调用任何工具。请立刻根据前文已完成的工作与获取的信息，用清晰中文向用户总结：1) 已完成的内容与核心发现 2) 尚未完成的部分 3) 提示用户回复「继续」即可接着执行剩余步骤。`,
          ].join('\n'),
        },
        ...wrapHistory,
      ];
      const wrapStartAt = this.now();
      const wrapRes = await this.stream(
        modelConfig,
        {
          messages: wrapMessages,
          tools: [],
          signal: wrapSignal,
          idleTimeoutMs: SSE_IDLE_TIMEOUT_MS,
        },
        {
          onText: (rawDelta) => {
            const delta = wrapDsmlFilter.push(rawDelta);
            if (delta) appendWrapTextDelta(delta);
          },
          onThinking: (delta) => {
            const block = ensureWrapTextBlock('thinking');
            block.text += delta;
            block.block.text += delta;
            sink.emit('block.delta', {
              sessionId: session.id,
              runId: run.runId,
              turnId: wrapTurn.id,
              blockId: block.id,
              op: 'append',
              text: delta,
            });
          },
        },
      );
      const wrapTail = wrapDsmlFilter.flush();
      if (wrapTail) appendWrapTextDelta(wrapTail);
      const wrapClean = stripDsmlMarkup(wrapRes.text).cleanText.trim();
      const finalSummaryText =
        wrapClean.length > 0
          ? wrapClean
          : `本轮已完成 ${executedSteps} 步工具操作并保存当前进度；如需要继续处理剩余步骤，请回复「继续」。`;
      if (wrapClean.length === 0) {
        appendWrapTextDelta(finalSummaryText);
      }
      if (wrapRes.usage) {
        usage = mergeTokenUsage(usage, wrapRes.usage);
        wrapTurn.usage = usage;
      }
      const wrapElapsed = Math.max(1, this.now() - wrapStartAt);
      totalLlmMs += wrapElapsed;
      session.history.push({ role: 'assistant', content: finalSummaryText });
      wrapTurn.status = 'done';
      wrapTurn.meta = {
        ...wrapTurn.meta,
        steps: executedSteps + 1,
        durationMs: Math.max(1, this.now() - runStartedAt),
        llmMs: totalLlmMs,
        decodeMs: totalDecodeMs,
        ...(totalTtftMs !== undefined ? { ttftMs: totalTtftMs } : {}),
        ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
        ...(usage?.outputTokens ? { decodeTokens: usage.outputTokens } : {}),
      };
      sink.emit('block.appended', { sessionId: session.id, runId: run.runId, turn: cloneTurn(wrapTurn) });
      await sink.persist();
      return this.finish(run, {
        reason: 'done',
        ...(usage ? { usage } : {}),
        meta: {
          ...(totalTtftMs !== undefined ? { ttftMs: totalTtftMs } : {}),
          llmMs: totalLlmMs,
          decodeMs: totalDecodeMs,
          ...(totalToolMs > 0 ? { toolMs: totalToolMs } : {}),
          ...(usage?.outputTokens ? { decodeTokens: usage.outputTokens } : {}),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isAbort = run.step.signal.aborted;
      this.finalizeStreamingTurns(session, isAbort ? 'stopped' : 'error', sink, run.runId);
      if (isAbort) return this.finish(run, { reason: 'stopped' });
      this.logError(run, error);
      return this.finish(run, { reason: 'error', error: message });
    }
  }

  private finalizeStreamingTurns(
    session: StoredSession,
    reason: 'stopped' | 'error' | 'done',
    sink?: RunSink,
    runId?: string,
  ): void {
    const status: TurnStatus = reason === 'done' ? 'done' : reason === 'stopped' ? 'stopped' : 'error';
    let changed = false;
    for (const turn of session.turns) {
      if (turn.status === 'streaming') {
        turn.status = status;
        changed = true;
        sink?.emit('block.appended', {
          sessionId: session.id,
          runId: runId ?? turn.runId ?? 'run',
          turn: cloneTurn(turn),
        });
      }
    }
    if (changed) {
      sink?.persist().catch(() => {});
    }
  }

  /** 失败只打一行，带上分类/状态码，真机上能直接 grep */
  private logError(run: LightRun, error: unknown): void {
    if (!this.log) return;
    const kind = errorKindOf(error) ?? 'server';
    const status = errorStatusOf(error) ?? 0;
    const message = (error instanceof Error ? error.message : String(error))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    this.log(`error kind=${kind} status=${status} run=${run.runId} message=${message}`);
  }

  private async executeTool(
    tool: AgentTool,
    args: Record<string, unknown>,
    session: StoredSession,
    run: LightRun,
    sink: RunSink,
    callId?: string,
  ): Promise<string> {
    const requiresApproval =
      session.permission === 'workspace-write' &&
      (typeof tool.shouldRequireApproval === 'function'
        ? tool.shouldRequireApproval(args)
        : Boolean(tool.needsApproval));
    if (requiresApproval) {
      const descriptor = tool.describeApproval?.(args) ?? {
        title: `执行 ${tool.name}`,
        command: tool.name,
        risk: 'medium' as const,
        summary: '',
      };
      const decision = await sink.requestApproval(descriptor);
      if (decision !== 'approve') {
        return '[已拒绝] 用户拒绝了这次操作，不要重试同一个操作。';
      }
    }
    if (run.step.signal.aborted) return '[错误] 已取消';

    const ctx: ToolContext = {
      fs: this.deps.workspace,
      bash: this.deps.bash,
      permission: session.permission,
      model: session.model?.model
        ? { ...this.deps.model, model: session.model.model }
        : this.deps.model,
      signal: run.step.signal,
      ...(this.deps.image ? { image: this.deps.image } : {}),
      requestApproval: async (input) => {
        const decision = await sink.requestApproval(input);
        return decision === 'approve' ? 'approve' : 'reject';
      },
      askUser: (question) => sink.askUser(question, callId),
    };

    try {
      return await tool.execute(args, ctx);
    } catch (error) {
      return `[错误] ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private finish(run: LightRun, outcome: RunOutcome): RunOutcome {
    run.finished = true;
    this.log?.(`run ${run.runId} ${outcome.reason}${outcome.error ? `: ${outcome.error}` : ''}`);
    return outcome;
  }
}

/** 供 host 构造 user 回合时复用 */
export function userTurnFromText(text: string, now: () => number = () => Date.now()): Turn {
  return {
    id: newBlockId('u'),
    role: 'user',
    createdAt: now(),
    status: 'done',
    blocks: [{ kind: 'text', id: newBlockId('txt'), text }],
  };
}

function summarizeServerToolCall(call: DeepSeekServerToolCall): string {
  if (call.action?.type === 'open_page' && call.action.url) {
    return clip(`阅读网页 ${call.action.url}`, 80);
  }
  if (call.action?.queries && call.action.queries.length > 0) {
    return clip(`联网搜索 ${call.action.queries.join(' · ')}`, 80);
  }
  if (call.page?.title || call.page?.url) {
    return clip(`阅读网页 ${call.page.title || call.page.url}`, 80);
  }
  if (call.type === 'deepseek_read_url') return '阅读网页链接';
  return 'DeepSeek 联网搜索';
}

function formatServerToolDetail(call: DeepSeekServerToolCall): string | undefined {
  const lines: string[] = [];
  if (call.action?.queries && call.action.queries.length > 0) {
    lines.push(`搜索词：${call.action.queries.join(' · ')}`);
    lines.push('');
  }
  if (call.page?.url) {
    const label = (call.page.title || call.page.url).replace(/[\[\]]/g, '').trim();
    lines.push(`[${label}](${call.page.url})`);
    lines.push(call.page.url);
  }
  if (call.sources && call.sources.length > 0) {
    call.sources.forEach((s, idx) => {
      if (!s.url) return;
      const label = (s.title || s.site_name || s.url).replace(/[\[\]]/g, '').trim();
      lines.push(`${idx + 1}. [${label}](${s.url})`);
      if (s.snippet?.trim()) {
        lines.push(`   ${s.snippet.trim()}`);
      }
    });
  }
  return lines.length > 0 ? lines.join('\n').trimEnd() : undefined;
}

function formatCitationSuffix(citations: DeepSeekUrlCitation[], body: string): string {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const item of citations) {
    const url = item.url.trim();
    if (!url || seen.has(url) || body.includes(url)) continue;
    seen.add(url);
    const label = (item.title || url).replace(/[\[\]]/g, '').trim();
    links.push(`${links.length + 1}. [${label}](${url})`);
    if (links.length >= 8) break;
  }
  if (links.length === 0) return '';
  return `\n\n---\n**参考来源**\n${links.join('\n')}`;
}
