/**
 * 真 dsh 的事件流 → 我们的 Turn/Block 投影。
 *
 * 依据：docs/10-dsh-api.md 第五节（从会话日志读出来的真实形状）。
 * 真引擎没有"消息列表"，只有事件；这里把事件折成界面能渲染的回合。
 */
import type { Approval, Block, TokenUsage, Turn } from '../protocol';
import { parseQuestionAnswer, withApprovalResolution } from '../protocol/qa';
import { clipToolDetail, compactToolInput, toolDetailLimitFor } from '../protocol/toolDetail';
import { canonicalRunId, canonicalTurnId } from '../protocol/turns';
import {
  estimateTokens,
  estimateToolBlockTokens,
  mergeTokenUsage,
  normalizeDshTokenUsage,
} from './usageMetrics';

export interface RealEventData {
  turn?: number;
  step?: number;
  data?: unknown;
  [k: string]: unknown;
}

export interface RealEvent {
  type?: string;
  seq?: number;
  time?: number;
  data?: Record<string, unknown>;
}

export interface RealRecord {
  type?: string;
  event?: RealEvent;
}

interface ContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  toolName?: string;
  toolCallId?: string;
  callId?: string;
  arguments?: unknown;
  input?: unknown;
  args?: unknown;
  function?: { name?: string; arguments?: unknown };
  attachment?: { name?: string };
  [k: string]: unknown;
}

/** 一条 assistant message.content 里能投影出来的块（含源数组下标） */
export interface ContentEntry {
  /** 在源 content 数组里的下标；assistant-stream 的 chunk.index 用的是同一套编号 */
  index: number;
  kind: 'text' | 'thinking' | 'tool';
  text?: string;
  name?: string;
  callId?: string;
  summary?: string;
  input?: Record<string, unknown>;
}

type TextLikeBlock = Extract<Block, { kind: 'text' | 'thinking' }>;
type TextContentEntry = Omit<ContentEntry, 'kind'> & { kind: 'text' | 'thinking' };

/* ------------------------------------------------------------------ */

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/** 从工具参数里挑一个能当"一行摘要"的值 */
function summarizeArgs(raw: unknown): string {
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return summarizeArgs(parsed);
    } catch {
      return clip(raw, 60);
    }
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    for (const key of ['command', 'cmd', 'path', 'file_path', 'filePath', 'query', 'url', 'text', 'prompt']) {
      const v = o[key];
      if (typeof v === 'string' && v.trim()) return clip(v, 60);
    }
    const first = Object.values(o).find((v) => typeof v === 'string' && v.trim());
    if (typeof first === 'string') return clip(first, 60);
  }
  return '';
}

const TOOL_CALL_TYPES = new Set([
  'tool-call',
  'tool_call',
  'toolCall',
  'tool-use',
  'tool_use',
  'function-call',
  'function_call',
]);

function toolCallOfBlock(block: ContentBlock): { callId: string; name: string; args: unknown } | null {
  const type = str(block.type);
  if (!TOOL_CALL_TYPES.has(type)) return null;
  const fn = (block.function ?? {}) as { name?: unknown; arguments?: unknown };
  return {
    callId: str(block.toolCallId) || str(block.callId) || str(block.id),
    name: str(block.name) || str(block.toolName) || str(fn.name) || 'tool',
    args: block.arguments ?? block.input ?? block.args ?? fn.arguments,
  };
}

/**
 * 把 message.content 统一成可投影的块。
 *
 * 非流式的 assistant/message 和流式 block-start/chunk 共用这套下标：
 * 流式时 content index 就是 chunk.index，可据此用最终文本覆盖流式拼出来的文本，
 * 不会再多出一份。tool-call 块也在这里识别，后续按 callId 去重。
 */
export function readContent(content: unknown): ContentEntry[] {
  if (typeof content === 'string') {
    return content ? [{ index: 0, kind: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];

  const out: ContentEntry[] = [];
  content.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const block = raw as ContentBlock;
    const type = str(block.type);
    if (type === 'text') {
      const text = str(block.text);
      if (text) out.push({ index, kind: 'text', text });
      return;
    }
    if (type === 'reasoning' || type === 'thinking') {
      const text = str(block.text) || str(block.thinking);
      if (text) out.push({ index, kind: 'thinking', text });
      return;
    }
    if (type === 'image') {
      const label = block.attachment?.name ? `[图片: ${block.attachment.name}]` : '[图片]';
      out.push({ index, kind: 'text', text: label });
      return;
    }
    if (type === 'file') {
      const label = block.attachment?.name ? `[附件: ${block.attachment.name}]` : '[附件]';
      out.push({ index, kind: 'text', text: label });
      return;
    }
    const tool = toolCallOfBlock(block);
    if (tool) {
      const input = compactToolInput(tool.name, tool.args);
      out.push({
        index,
        kind: 'tool',
        name: tool.name,
        callId: tool.callId,
        summary: summarizeArgs(tool.args),
        ...(input ? { input } : {}),
      });
    }
  });
  return out;
}

/** 工具结果 content 可能是字符串、文本块数组或单个对象 */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((raw) => {
        if (typeof raw === 'string') return raw;
        if (!raw || typeof raw !== 'object') return '';
        const block = raw as Record<string, unknown>;
        return str(block.text) || str(block.content);
      })
      .filter((line) => line.length > 0)
      .join('\n');
  }
  if (content && typeof content === 'object') {
    const block = content as Record<string, unknown>;
    return str(block.text) || str(block.content);
  }
  return '';
}

/** 真引擎的 usage 是每个 assistant 步骤一份；也兼容 OpenAI 风格字段名 */
export function usageFrom(value: unknown): TokenUsage | undefined {
  return normalizeDshTokenUsage(value);
}

/** 一个回合里多个 assistant 步骤的 usage 累加，避免只用最后一步 */
export function addUsage(turn: Turn, usage: TokenUsage | undefined): void {
  const merged = mergeTokenUsage(turn.usage, usage);
  if (merged) turn.usage = merged;
}

export interface AssistantMessageInfo {
  turn: number;
  step: number;
  message: Record<string, unknown>;
  runId?: string;
  usage?: Turn['usage'];
  /** 用于快照/实时流去重：优先 message id，其次事件 seq，最后内容指纹 */
  key: string;
}

/** 非流式 assistant/message 的统一读法（兼容 message 直接铺在 data 上的旧形状） */
export function assistantMessageInfo(
  ev: RealEvent | undefined,
  data: Record<string, unknown>,
): AssistantMessageInfo | null {
  const raw = data.message;
  const message =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : data;
  if (!Object.prototype.hasOwnProperty.call(message, 'content') && message.role !== 'assistant') {
    return null;
  }
  const turn = typeof data.turn === 'number' ? data.turn : -1;
  const step = typeof data.step === 'number' ? data.step : -1;
  const id = str(message.id);
  const seq = typeof ev?.seq === 'number' ? ev.seq : undefined;
  const key = id
    ? `msg:${turn}:${step}:${id}`
    : seq !== undefined
      ? `seq:${seq}`
      : `raw:${turn}:${step}:${typeof ev?.time === 'number' ? ev.time : ''}:${JSON.stringify(
          message.content ?? '',
        )}`;
  return {
    turn,
    step,
    message,
    runId: canonicalRunId(turn >= 0 ? turn : undefined),
    usage: usageFrom(data.usage) ?? usageFrom(message.usage),
    key,
  };
}

export interface MergeAssistantContentOptions {
  /** 新文本/思考块 id（按源 content 下标生成） */
  textBlockId: (index: number) => string;
  toolBlockId?: (index: number, callId: string) => string;
  /** 实时流式块：content index 与流式 chunk index 相同，最终文本直接覆盖 */
  streamBlockIds?: ReadonlyMap<number, string>;
  /** 重连后映射丢失时的兜底；只应在当前步骤的块里查找 */
  findTextBlock?: (
    entry: TextContentEntry,
    index: number,
  ) => TextLikeBlock | undefined;
  markDone?: boolean;
}

export interface MergeAssistantContentResult {
  appended: Block[];
  updated: Block[];
}

/**
 * 把一条 assistant message 合并进已有回合。
 *
 * - 文本/思考：同一下标的流式块用最终文本覆盖；没有就补一块。
 * - 工具调用：按 callId 去重，tool/call 事件先到也不会多一张卡片。
 * - 空 content：不产生块，也不覆盖已有流式块。
 */
export function mergeAssistantContent(
  turn: Turn,
  content: unknown,
  options: MergeAssistantContentOptions,
): MergeAssistantContentResult {
  const appended: Block[] = [];
  const updated: Block[] = [];

  for (const entry of readContent(content)) {
    if (entry.kind === 'tool') {
      const callId = entry.callId ?? '';
      const existing = callId
        ? turn.blocks.find(
            (b): b is Extract<Block, { kind: 'tool' }> =>
              b.kind === 'tool' && b.callId === callId,
          )
        : undefined;
      if (existing) {
        let changed = false;
        if ((!existing.name || existing.name === 'tool') && entry.name && entry.name !== existing.name) {
          existing.name = entry.name;
          changed = true;
        }
        if (!existing.summary && entry.summary) {
          existing.summary = entry.summary;
          changed = true;
        }
        if (!existing.input && entry.input) {
          existing.input = entry.input;
          changed = true;
        }
        if (changed) updated.push(existing);
        continue;
      }
      const block: Extract<Block, { kind: 'tool' }> = {
        kind: 'tool',
        id:
          options.toolBlockId?.(entry.index, callId) ??
          options.textBlockId(entry.index),
        ...(callId ? { callId } : {}),
        name: entry.name ?? 'tool',
        summary: entry.summary ?? '',
        state: 'running',
        ...(entry.input ? { input: entry.input } : {}),
      };
      turn.blocks.push(block);
      appended.push(block);
      continue;
    }

    const textEntry = entry as TextContentEntry;
    let existing = options.findTextBlock?.(textEntry, entry.index);
    if (!existing) {
      const streamId = options.streamBlockIds?.get(entry.index);
      if (streamId) {
        existing = turn.blocks.find(
          (b): b is TextLikeBlock =>
            (b.kind === 'text' || b.kind === 'thinking') && b.id === streamId,
        );
      }
    }
    if (existing) {
      let changed = false;
      if (entry.text && existing.text !== entry.text) {
        existing.text = entry.text;
        changed = true;
      }
      if (existing.kind === 'thinking' && existing.text && !existing.tokens) {
        existing.tokens = estimateTokens(existing.text);
        existing.estimatedTokens = true;
        changed = true;
      }
      if (options.markDone && !existing.done) {
        existing.done = true;
        changed = true;
      }
      if (changed) updated.push(existing);
      continue;
    }

    const tokens = entry.kind === 'thinking' && entry.text ? estimateTokens(entry.text) : undefined;
    const block = {
      kind: entry.kind,
      id: options.textBlockId(entry.index),
      text: entry.text ?? '',
      ...(options.markDone ? { done: true } : {}),
      ...(tokens ? { tokens, estimatedTokens: true } : {}),
    } as Block;
    turn.blocks.push(block);
    appended.push(block);
  }

  return { appended, updated };
}

function blockFromEntry(entry: ContentEntry, id: string): Block {
  if (entry.kind === 'tool') {
    return {
      kind: 'tool',
      id,
      ...(entry.callId ? { callId: entry.callId } : {}),
      name: entry.name ?? 'tool',
      summary: entry.summary ?? '',
      state: 'running',
      ...(entry.input ? { input: entry.input } : {}),
    };
  }
  return { kind: entry.kind, id, text: entry.text ?? '' } as Block;
}

function contentToBlocks(content: unknown, idPrefix: string, offset = 0): Block[] {
  return readContent(content).map((entry) =>
    blockFromEntry(entry, `${idPrefix}:b${offset + entry.index}`),
  );
}

/* ------------------------------------------------------------------ */

export interface Projection {
  turns: Turn[];
  title: string | null;
  model: string | null;
}

/**
 * 把记录折成回合。
 *
 * 规则：
 *  - user/message       → 新开一个用户回合
 *  - assistant/message  → 追加到当前 assistant 回合（同 turn 号就合并）
 *  - tool/call          → 追加一个 running 的工具块
 *  - tool/result        → 按 callId 回填工具块状态与详情
 *  - turn/end           → 收尾
 */
export interface ProjectOptions {
  /**
   * 没有 turn/end 的 assistant 回合是否按完成处理。
   * sessions.get 对仍在运行的会话要传 false，否则当前 live 回合会被错误标成 done。
   */
  finalizeUnfinished?: boolean;
}

/** ask_user_question 的工具参数 → 可持久化的提问快照 */
function questionSnapshot(
  callId: string,
  argsRaw: unknown,
  runId: string | undefined,
  createdAt: number,
): Approval | null {
  let args: Record<string, unknown> = {};
  if (typeof argsRaw === 'string') {
    try {
      const parsed = JSON.parse(argsRaw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (argsRaw && typeof argsRaw === 'object') {
    args = argsRaw as Record<string, unknown>;
  }
  const list = Array.isArray(args.questions) ? (args.questions as Array<Record<string, unknown>>) : [];
  const q = list[0];
  if (!q) return null;
  const question = str(q.question);
  if (!question) return null;
  const options = Array.isArray(q.options)
    ? (q.options as Array<Record<string, unknown>>)
        .map((option) => ({
          label: str(option.label),
          ...(typeof option.description === 'string' ? { description: option.description } : {}),
        }))
        .filter((option) => option.label.length > 0)
    : [];
  return {
    id: callId,
    callId,
    sessionId: '',
    runId: runId ?? '',
    createdAt,
    kind: 'question',
    title: str(q.header) || '需要你选一下',
    summary: question,
    risk: 'low',
    actions: [],
    ...(options.length > 0 ? { options } : {}),
    ...(q.multi_select === true ? { multiSelect: true } : {}),
    questionId: str(q.id),
  };
}

/** exit_plan_mode 工具参数 → 带完整 plan Markdown 的 plan-review 审批快照 */
function planReviewSnapshot(
  callId: string,
  argsRaw: unknown,
  runId: string | undefined,
  createdAt: number,
): Approval | null {
  let args: Record<string, unknown> = {};
  if (typeof argsRaw === 'string') {
    try {
      const parsed = JSON.parse(argsRaw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      args = { plan: argsRaw };
    }
  } else if (argsRaw && typeof argsRaw === 'object') {
    args = argsRaw as Record<string, unknown>;
  }
  const detail =
    str(args.plan) ||
    str(args.markdown) ||
    str(args.content) ||
    str(args.text) ||
    str(args.summary);
  if (!detail.trim()) return null;
  return {
    id: callId,
    callId,
    sessionId: '',
    runId: runId ?? '',
    createdAt,
    kind: 'question',
    title: '执行计划确认',
    summary: '请审阅执行计划并确认是否开始执行',
    risk: 'low',
    actions: [],
    options: [
      { label: 'Approve', description: '批准此计划并开始执行' },
      { label: 'Keep planning', description: '提出修改意见，继续调整计划' },
    ],
    questionId: 'plan-review',
    intent: { kind: 'plan-review', approve: 'Approve', callId },
    detail,
  };
}

export function projectRecords(records: RealRecord[], options: ProjectOptions = {}): Projection {
  const turns: Turn[] = [];
  let title: string | null = null;
  let model: string | null = null;
  let blockSeq = 0;

  let current: Turn | null = null;
  let currentTurnNo = -1;
  let lastTurnBoundaryTime: number | null = null;
  let stepStartTime: number | null = null;
  let turnLlmMs = 0;
  let turnToolMs = 0;

  const toolIndex = new Map<string, Extract<Block, { kind: 'tool' }>>();
  const toolStartAt = new Map<string, number>();
  const seenAssistant = new Set<string>();
  /**
   * 一个 DSH turn 可能被 steer 切成多段 assistant/message（工具段 + 文字段），
   * 但 canonicalTurnId 只按 runId 生成，直接复用会让两个 Turn 同 id。
   * 这里按 runId 给每段加 :sN 后缀，保证快照里 turn id 唯一。
   */
  const assistantSegments = new Map<string, number>();

  const newTurn = (role: 'user' | 'assistant', createdAt: number, id?: string, runId?: string): Turn => {
    let turnId = id ?? `${role}-${turns.length + 1}`;
    if (role === 'assistant' && runId) {
      const base = canonicalTurnId(runId);
      const segment = (assistantSegments.get(base) ?? 0) + 1;
      assistantSegments.set(base, segment);
      turnId = segment === 1 ? base : `${base}:s${segment}`;
    }
    const turn: Turn = {
      id: turnId,
      ...(runId ? { runId } : {}),
      role,
      createdAt,
      blocks: [],
      status: role === 'assistant' ? 'streaming' : 'done',
    };
    turns.push(turn);
    return turn;
  };

  for (const rec of records) {
    const ev = rec?.event;
    if (!ev?.type) continue;
    const d = (ev.data ?? {}) as Record<string, any>;
    const time = typeof ev.time === 'number' ? ev.time : Date.now();

    switch (ev.type) {
      case 'user/message': {
        // 真引擎会把「运行上下文 / 技能提醒 / 时间快照」也记成 user/message，
        // 用 source.kind 区分：只有 user（和审批回答）才是人类说的话。
        const src = (d.source ?? {}) as { kind?: string };
        const kind = typeof src.kind === 'string' ? src.kind : 'user';
        if (kind !== 'user' && kind !== 'user-approval') break;

        current = newTurn('user', time, typeof d.id === 'string' ? d.id : undefined);
        currentTurnNo = -1;
        lastTurnBoundaryTime = time;
        stepStartTime = time;
        turnLlmMs = 0;
        turnToolMs = 0;
        const userId = current.id;
        current.blocks = contentToBlocks(d.content, userId);
        current.status = 'done';
        break;
      }

      case 'assistant/message': {
        const info = assistantMessageInfo(ev, d);
        if (!info || seenAssistant.has(info.key)) break;
        seenAssistant.add(info.key);

        const turnNo = info.turn;
        const runId = info.runId;
        const sameTurn =
          current?.role === 'assistant' &&
          ((runId !== undefined && current.runId === runId) ||
            (turnNo >= 0 && currentTurnNo === turnNo) ||
            (currentTurnNo < 0 && (runId === undefined || current.runId === undefined)));

        if (!sameTurn) {
          const entries = readContent(info.message.content);
          if (entries.length === 0 && !info.usage) break;
          current = newTurn(
            'assistant',
            time,
            typeof info.message.id === 'string' ? info.message.id : undefined,
            runId,
          );
          currentTurnNo = turnNo;
        } else if (current) {
          if (runId && !current.runId) current.runId = runId;
          if (currentTurnNo < 0) currentTurnNo = turnNo;
        }
        if (!current) break;

        const stepDurationMs =
          stepStartTime !== null && time > stepStartTime ? time - stepStartTime : undefined;
        if (stepDurationMs) turnLlmMs += stepDurationMs;
        stepStartTime = time;

        const blockPrefix = current.runId ?? current.id;
        const offset = current.blocks.length;
        const merged = mergeAssistantContent(current, info.message.content, {
          textBlockId: (index) => `${blockPrefix}:b${offset + index}`,
          toolBlockId: (index, callId) =>
            `${blockPrefix}:tool-${callId || offset + index}`,
        });
        for (const block of merged.appended) {
          if (block.kind === 'tool' && block.callId) toolIndex.set(block.callId, block);
          if (block.kind === 'thinking' && stepDurationMs && !block.durationMs) {
            block.durationMs = stepDurationMs;
          }
        }
        addUsage(current, info.usage);
        const src = (info.message.source ?? {}) as Record<string, unknown>;
        if (typeof src.model === 'string') model = src.model;
        break;
      }

      case 'tool/call': {
        const turnNo = typeof d.turn === 'number' ? d.turn : -1;
        const runId = canonicalRunId(turnNo >= 0 ? turnNo : undefined);
        if (current?.role !== 'assistant') {
          current = newTurn('assistant', time, undefined, runId);
          currentTurnNo = turnNo;
        } else if (runId) {
          if (!current.runId) current.runId = runId;
          if (currentTurnNo < 0) currentTurnNo = turnNo;
        }
        blockSeq += 1;
        const callName = str(d.name) || 'tool';
        const callId = typeof d.callId === 'string' ? d.callId : '';
        if (callId && !toolStartAt.has(callId)) toolStartAt.set(callId, time);

        const existing = callId ? toolIndex.get(callId) : undefined;
        if (existing) {
          if ((!existing.name || existing.name === 'tool') && callName) existing.name = callName;
          if (!existing.summary) existing.summary = summarizeArgs(d.arguments);
          break;
        }

        // ask_user_question / exit_plan_mode 不是普通工具行，要渲染成交互卡（并保留完整计划 Markdown）。
        if ((callName === 'ask_user_question' || callName === 'exit_plan_mode') && callId) {
          const snapshot =
            callName === 'exit_plan_mode'
              ? planReviewSnapshot(callId, d.arguments, current.runId, time)
              : questionSnapshot(callId, d.arguments, current.runId, time);
          const block: Extract<Block, { kind: 'approval' }> = {
            kind: 'approval',
            id: `${current.runId ?? current.id}:${callName === 'exit_plan_mode' ? 'plan' : 'ask'}-${blockSeq}`,
            approvalId: callId,
            ...(snapshot ? { snapshot } : {}),
          };
          current.blocks.push(block);
          break;
        }

        const toolInput = compactToolInput(callName, d.arguments);
        const block: Extract<Block, { kind: 'tool' }> = {
          kind: 'tool',
          id: `${current.runId ?? current.id}:tool-${callId || blockSeq}`,
          ...(callId ? { callId } : {}),
          name: callName,
          summary: summarizeArgs(d.arguments),
          state: 'running',
          ...(toolInput ? { input: toolInput } : {}),
        };
        current.blocks.push(block);
        if (callId) toolIndex.set(callId, block);
        break;
      }

      case 'tool/result': {
        const msg = (d.message ?? {}) as Record<string, any>;
        const callId = str(msg.toolCallId) || str(d.callId);
        const block =
          (callId ? toolIndex.get(callId) : undefined) ??
          (callId && current?.role === 'assistant'
            ? current.blocks.find(
                (b): b is Extract<Block, { kind: 'tool' }> =>
                  b.kind === 'tool' && b.callId === callId,
              )
            : undefined);
        const text = contentText(msg.content);
        const started = callId ? toolStartAt.get(callId) : undefined;
        const toolDurationMs =
          started !== undefined && time > started ? time - started : undefined;
        if (toolDurationMs) turnToolMs += toolDurationMs;
        stepStartTime = time;
        if (block) {
          block.state = msg.isError === true ? 'error' : 'done';
          if (text) block.detail = clipToolDetail(text, toolDetailLimitFor(block.name));
          if (toolDurationMs && !block.durationMs) block.durationMs = toolDurationMs;
          const tok = estimateToolBlockTokens(block);
          if (tok > 0) {
            block.tokens = tok;
            block.estimatedTokens = true;
          }
          if (callId) toolIndex.set(callId, block);
        }
        // 提问工具的结果是 {"answers":[...]}：补进对应 approval 快照，
        // 重开会话时直接按只读问答卡渲染。
        const answer = callId ? parseQuestionAnswer(text) : null;
        if (answer) {
          for (const turn of turns) {
            for (let i = 0; i < turn.blocks.length; i += 1) {
              const candidate = turn.blocks[i]!;
              if (candidate.kind !== 'approval' || candidate.approvalId !== callId) continue;
              if (!candidate.snapshot) continue;
              turn.blocks[i] = {
                ...candidate,
                snapshot: withApprovalResolution(candidate.snapshot, {
                  decision: 'approve',
                  selected: answer.selected,
                  ...(answer.custom ? { custom: answer.custom } : {}),
                  by: 'user',
                  at: time,
                }),
              };
            }
          }
        } else if (callId && text) {
          // exit_plan_mode 的 tool/result 可能是文本或 { approved, decision, feedback }
          let planDecision: 'approve' | 'reject' | null = null;
          let custom: string | undefined;
          let selectedLabel: string | undefined;
          const trimmed = text.trim();
          if (/^Approve\b|Plan approved|plan mode exited|已批准/i.test(trimmed)) {
            planDecision = 'approve';
            selectedLabel = 'Approve';
          } else if (/Keep planning|修改|revise/i.test(trimmed)) {
            planDecision = 'reject';
            selectedLabel = 'Keep planning';
            const fbMatch = /their feedback:\s*([\s\S]+)$/i.exec(trimmed);
            if (fbMatch?.[1]?.trim()) {
              custom = fbMatch[1].trim();
            }
          } else {
            try {
              const parsed = JSON.parse(trimmed) as {
                approved?: boolean;
                decision?: string;
                feedback?: string;
                custom?: string;
              };
              if (typeof parsed.approved === 'boolean') {
                planDecision = parsed.approved ? 'approve' : 'reject';
                selectedLabel = parsed.approved ? 'Approve' : 'Keep planning';
                if (typeof parsed.feedback === 'string' && parsed.feedback.trim()) {
                  custom = parsed.feedback.trim();
                } else if (typeof parsed.custom === 'string' && parsed.custom.trim()) {
                  custom = parsed.custom.trim();
                }
              }
            } catch {
              /* ignore */
            }
          }
          if (planDecision) {
            for (const turn of turns) {
              for (let i = 0; i < turn.blocks.length; i += 1) {
                const candidate = turn.blocks[i]!;
                if (candidate.kind !== 'approval' || candidate.approvalId !== callId) continue;
                if (!candidate.snapshot || candidate.snapshot.intent?.kind !== 'plan-review') continue;
                turn.blocks[i] = {
                  ...candidate,
                  snapshot: withApprovalResolution(candidate.snapshot, {
                    decision: planDecision,
                    ...(selectedLabel ? { selected: [selectedLabel] } : {}),
                    ...(custom ? { custom } : {}),
                    by: 'user',
                    at: time,
                  }),
                };
              }
            }
          }
        }
        break;
      }

      case 'turn/end': {
        const reason = (d.reason ?? {}) as Record<string, unknown>;
        const kind = str(reason.kind);
        // 真引擎的取值：completed | stop | aborted（用户中断）| stopped | error
        const status: Turn['status'] =
          kind === 'completed' || kind === 'stop'
            ? 'done'
            : kind === 'stopped' || kind === 'aborted'
              ? 'stopped'
              : 'error';
        const failure = (reason.failure ?? {}) as Record<string, unknown>;
        const errMsg = str(reason.message) || str(failure.message);

        const runId = canonicalRunId(d.turn, current?.runId);
        // 插话可能把同一个 run 切成多段 assistant；turn/end 要把所有段一起收口，
        // 否则快照里前面的工具段永远是 streaming，界面会一直显示心跳。
        const targets: Turn[] = [];
        if (runId) {
          for (const turn of turns) {
            if (turn.role === 'assistant' && turn.runId === runId) targets.push(turn);
          }
        }
        if (targets.length === 0 && current?.role === 'assistant') targets.push(current);
        const turnStartAt =
          lastTurnBoundaryTime !== null && lastTurnBoundaryTime <= time
            ? lastTurnBoundaryTime
            : targets[0] && targets[0].createdAt > 0 && targets[0].createdAt <= time
              ? targets[0].createdAt
              : time;
        if (targets.length === 0 && status === 'error') {
          const last = turns[turns.length - 1];
          const repeated = last?.role === 'assistant' && last.status === 'error';
          if (!repeated) targets.push(newTurn('assistant', turnStartAt, undefined, runId));
        }
        const turnDurationMs = time > turnStartAt ? time - turnStartAt : 1;
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i]!;
          target.status = status;
          if (status === 'error' && errMsg && target.blocks.length === 0) {
            target.blocks.push({ kind: 'text', id: `err-${turns.length}-${i}`, text: `错误：${errMsg}` });
          }
          target.meta = {
            steps: target.blocks.length,
            ...(i === targets.length - 1 ? { durationMs: turnDurationMs } : {}),
            ...(i === targets.length - 1 && turnLlmMs > 0 ? { llmMs: turnLlmMs, decodeMs: turnLlmMs } : {}),
            ...(i === targets.length - 1 && turnToolMs > 0 ? { toolMs: turnToolMs } : {}),
          };
          addUsage(target, usageFrom(d.usage));
        }
        lastTurnBoundaryTime = time;
        stepStartTime = time;
        turnLlmMs = 0;
        turnToolMs = 0;
        if (current && targets.includes(current)) {
          current = null;
          currentTurnNo = -1;
        }
        break;
      }

      case 'session/title': {
        const t = str(d.title).trim();
        if (t) title = t;
        break;
      }

      case 'model/selection': {
        const m = str(d.model);
        if (m) model = m;
        break;
      }

      default:
        break;
    }
  }

  // 历史记录缺 turn/end 时默认按完成处理；活跃会话必须保留 streaming。
  if (options.finalizeUnfinished !== false) {
    for (const t of turns) {
      if (t.role === 'assistant' && t.status === 'streaming') {
        t.status = 'done';
      }
    }
  }

  return { turns, title, model };
}

/** 从记录里取最新标题（projection 里可能没有） */
export function titleFromRecords(records: RealRecord[]): string | null {
  let title: string | null = null;
  for (const rec of records) {
    if (rec?.event?.type === 'session/title') {
      const t = str((rec.event.data as Record<string, unknown> | undefined)?.title).trim();
      if (t) title = t;
    }
  }
  return title;
}
