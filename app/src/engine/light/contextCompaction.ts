/**
 * 会话长记忆与自动上下文压缩 + 个人长期记忆（MEMORY.md）读写与自动提炼核心（纯 TS，Node / Daemon / RN 通用）。
 *
 * 两阶段单会话上下文管理：
 *  1. Tool Result Pruner：保留最近 4 个用户轮次的完整工具输出，将更早的大体积工具返回（> 1500 字）
 *     精简为「头尾关键内容 + 原长度占位」，先腾出 60-80% 上下文而不丢失任何对话正文；
 *  2. Rolling LLM Compaction：当裁剪工具结果后仍超预算（默认 260,000 字符），保留最近 6 个完整用户轮次，
 *     调用当前模型把更早历史增量合并进结构化摘要（保留目标、结论、偏好、关键文件路径与待办），
 *     离线或模型报错时自动降级为确定性结构化摘要，永不硬丢早期上下文。
 *
 * 跨会话个人长期记忆（/workspace/MEMORY.md）：
 *  - 直接注入 System Prompt，彻底解决长会话截断后个人记忆中途丢失的问题；
 *  - 提供 save_memory 工具（模型可随时主动落盘）+ 会话后轻量异步提炼器（每 3 轮或命中显式记忆线索自动整理）。
 */
import type { SandboxFs } from '../fs/sandbox';
import {
  buildMemoryInjectionBlock,
  createMemoryEntry,
  MEMORY_WORKSPACE_REL_PATH,
  parseMemoryMarkdown,
  serializeMemoryMarkdown,
  upsertMemoryEntries,
  type MemoryCategory,
  type MemoryEntry,
  type MemoryState,
} from '../../lib/memoryCore';
import { formatUserTurnPreview } from '../../lib/attachments/userBubbleAttachments';
import type { Turn } from '../../protocol';
import type { ChatMessage, LightModelConfig, StoredSession } from './types';

export const ADAPTIVE_HISTORY_BUDGET_CHARS = 360_000;
export const AUTO_COMPACT_TRIGGER_CHARS = 260_000;
export const PRUNE_TOOL_KEEP_USER_TURNS = 4;
export const PRUNE_TOOL_MIN_CHARS = 1_500;
export const COMPACT_KEEP_USER_TURNS = 6;
export const MAX_AUTO_MEMORY_ENTRIES = 60;
/** 每个会话有新增已完成对话轮次即触发后台轻量评估（配合去重水位与严格 JSON Prompt 过滤闲聊） */
export const AUTO_MEMORY_INTERVAL_USER_TURNS = 1;
/** 关闭自动从会话收集记忆时在工作区写入的轻量标记文件（与 App 设置双向同步） */
export const MEMORY_AUTO_COLLECT_DISABLED_PATH = '/.dsh-memory-auto-off';

function stripReasoningEffort(model: LightModelConfig): LightModelConfig {
  const { reasoningEffort: _omitted, ...rest } = model;
  return rest;
}

export async function isAutoMemoryCollectEnabled(workspace: SandboxFs): Promise<boolean> {
  try {
    return !(await workspace.exists(MEMORY_AUTO_COLLECT_DISABLED_PATH));
  } catch {
    return true;
  }
}

const MEMORY_CUE_RE =
  /(记住|以后都|别忘了|不要忘|长期记住|我习惯|我喜欢|我偏好|我是做|我负责|我在做|我的职业|我的名字|叫我|输出风格|回复风格|以后回答)/u;

export type SummaryLlmFn = (
  config: LightModelConfig,
  messages: ChatMessage[],
  signal?: AbortSignal,
) => Promise<string>;

export function estimateHistoryChars(history: readonly ChatMessage[]): number {
  let total = 0;
  for (const msg of history) {
    total += (msg.content ?? '').length;
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      total += JSON.stringify(msg.tool_calls).length;
    }
  }
  return total;
}

/**
 * 阶段一：裁剪距离当前超过 keepRecentUserTurns 轮的历史冗长 tool 输出。
 * 绝不修改原始 StoredSession.turns，只返回发给模型的紧凑视图。
 */
export function pruneStaleToolResults(
  history: readonly ChatMessage[],
  options: { keepRecentUserTurns?: number; minCharsToPrune?: number } = {},
): ChatMessage[] {
  const keepTurns = options.keepRecentUserTurns ?? PRUNE_TOOL_KEEP_USER_TURNS;
  const minChars = options.minCharsToPrune ?? PRUNE_TOOL_MIN_CHARS;

  const userIndices: number[] = [];
  for (let i = 0; i < history.length; i += 1) {
    if (history[i]?.role === 'user') userIndices.push(i);
  }
  if (userIndices.length <= keepTurns) {
    return history.slice();
  }
  const protectedFrom = userIndices[userIndices.length - keepTurns]!;

  let changed = false;
  const out = history.map((msg, idx) => {
    if (idx >= protectedFrom || msg.role !== 'tool') return msg;
    const raw = msg.content ?? '';
    if (raw.length <= minChars) return msg;
    changed = true;
    const head = raw.slice(0, 420).trimEnd();
    const tail = raw.slice(-240).trimStart();
    const toolLabel = msg.name ? `工具 ${msg.name}` : '历史工具';
    const compact = `${head}\n\n…[${toolLabel}早期输出已自动精简，省略约 ${raw.length - 660} 字符；如需原文可重新读取]…\n\n${tail}`;
    return { ...msg, content: compact };
  });
  return changed ? out : history.slice();
}

/** 找到保留最近 keepUserTurns 个完整用户轮次的切分索引（保证切在 user 消息边界） */
export function findCompactionSplitIndex(
  history: readonly ChatMessage[],
  keepUserTurns = COMPACT_KEEP_USER_TURNS,
): number {
  const userIndices: number[] = [];
  for (let i = 0; i < history.length; i += 1) {
    if (history[i]?.role === 'user') userIndices.push(i);
  }
  if (userIndices.length <= keepUserTurns) return 0;
  return userIndices[userIndices.length - keepUserTurns]!;
}

/** 确定性降级摘要（离线/无模型/调用失败时兜底，不丢失用户指令与关键结论） */
export function buildFallbackCompactionSummary(older: readonly ChatMessage[]): string {
  const lines: string[] = [];
  for (const msg of older) {
    const raw = (msg.content ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    if (msg.role === 'system') {
      lines.push(`[已有摘要] ${raw.slice(0, 1200)}`);
    } else if (msg.role === 'user') {
      lines.push(`用户: ${raw.slice(0, 360)}`);
    } else if (msg.role === 'assistant') {
      lines.push(`助手: ${raw.slice(0, 360)}`);
    } else if (msg.role === 'tool') {
      lines.push(`工具(${msg.name ?? 'tool'}): ${raw.slice(0, 140)}`);
    }
  }
  return lines.join('\n').slice(-4800);
}

/**
 * 阶段二：把较早对话压成结构化滚动摘要，保留最近 N 个完整用户轮次。
 * 优先调用当前模型做语义提炼（合并既有摘要），失败则无损降级到结构化截断摘要。
 */
export async function compactHistoryWithSummary(
  history: readonly ChatMessage[],
  options: {
    keepUserTurns?: number;
    model?: LightModelConfig;
    summarize?: SummaryLlmFn;
    signal?: AbortSignal;
  } = {},
): Promise<{ history: ChatMessage[]; compacted: boolean; removed: number; summary: string }> {
  const keepTurns = options.keepUserTurns ?? COMPACT_KEEP_USER_TURNS;
  const splitIdx = findCompactionSplitIndex(history, keepTurns);
  if (splitIdx <= 0) {
    return { history: history.slice(), compacted: false, removed: 0, summary: '' };
  }

  const older = history.slice(0, splitIdx);
  const recent = history.slice(splitIdx);
  const prunedOlder = pruneStaleToolResults(older, { keepRecentUserTurns: 0, minCharsToPrune: 800 });

  let summaryText = '';
  if (options.summarize && options.model && (options.model.apiKey?.trim() || options.model.authToken?.trim())) {
    const transcript = prunedOlder
      .map((m) => {
        const body = (m.content ?? '').trim();
        if (!body) return '';
        const role =
          m.role === 'system'
            ? '【此前摘要】'
            : m.role === 'user'
              ? '【用户】'
              : m.role === 'assistant'
                ? '【助手】'
                : `【工具:${m.name ?? 'tool'}】`;
        return `${role}\n${body.slice(0, 1600)}`;
      })
      .filter(Boolean)
      .join('\n\n')
      .slice(-28_000);

    if (transcript) {
      try {
        const llmSummary = await options.summarize(
          stripReasoningEffort(options.model),
          [
            {
              role: 'system',
              content: [
                '你是对话上下文压缩助手。请把下面的历史对话（包含已有摘要）提炼为一份紧凑、高保真的中文结构化摘要，供后续对话继续衔接。',
                '必须保留：',
                '1. 核心目标与当前进展；',
                '2. 用户给出的关键约束、偏好、数字、人名/项目名与已确认结论；',
                '3. 已创建/修改的关键文件路径（如 /workspace/...）与核心产出；',
                '4. 尚未完成的待办或开放问题。',
                '要求：控制在 1200 字以内，只输出摘要正文，不要寒暄。',
              ].join('\n'),
            },
            { role: 'user', content: transcript },
          ],
          options.signal,
        );
        summaryText = llmSummary.trim().slice(0, 3_600);
      } catch {
        // 模型总结失败时无缝降级
      }
    }
  }

  if (!summaryText) {
    summaryText = buildFallbackCompactionSummary(prunedOlder);
  }

  const compactedHistory: ChatMessage[] = [
    {
      role: 'system',
      content: [
        '【较早对话摘要】',
        '以下是本会话较早轮次的滚动摘要，请结合这些上下文继续回答，并以最近消息和用户新指令为准：',
        summaryText || '（较早内容为空）',
      ].join('\n'),
    },
    ...recent,
  ];

  return {
    history: compactedHistory,
    compacted: true,
    removed: older.length,
    summary: summaryText,
  };
}

/* --------------------- 工作区 MEMORY.md 读写与自动提炼 --------------------- */

const MEMORY_VFS_PATH = `/${MEMORY_WORKSPACE_REL_PATH}`;

export async function readWorkspaceMemoryState(workspace: SandboxFs): Promise<MemoryState> {
  try {
    if (!(await workspace.exists(MEMORY_VFS_PATH))) {
      return { enabled: true, entries: [] };
    }
    const raw = await workspace.readFile(MEMORY_VFS_PATH);
    return parseMemoryMarkdown(raw, true);
  } catch {
    return { enabled: true, entries: [] };
  }
}

export async function buildWorkspaceMemorySystemBlock(workspace: SandboxFs): Promise<string> {
  const state = await readWorkspaceMemoryState(workspace);
  return buildMemoryInjectionBlock(state) ?? '';
}

export async function saveWorkspaceMemoryEntry(
  workspace: SandboxFs,
  category: MemoryCategory,
  rawText: string,
): Promise<{ saved: boolean; duplicate: boolean; entry?: MemoryEntry; total: number }> {
  const entry = createMemoryEntry(category, rawText);
  if (!entry) return { saved: false, duplicate: false, total: 0 };

  const current = await readWorkspaceMemoryState(workspace);
  const duplicate = current.entries.some(
    (item) => item.text.trim().toLowerCase() === entry.text.trim().toLowerCase(),
  );
  if (duplicate) {
    return { saved: false, duplicate: true, entry, total: current.entries.length };
  }

  const merged = upsertMemoryEntries(current.entries, [{ category: entry.category, text: entry.text }]);
  const nextEntries = merged.slice(0, MAX_AUTO_MEMORY_ENTRIES);
  const markdown = serializeMemoryMarkdown(nextEntries);
  await workspace.writeFile(MEMORY_VFS_PATH, markdown);
  return { saved: true, duplicate: false, entry, total: nextEntries.length };
}

/** 判断本次完成回合后是否应触发轻量后台记忆提炼 */
export function shouldTriggerAutoMemoryDistill(session: StoredSession): boolean {
  const userTurns = session.turns.filter((t) => t.role === 'user');
  const count = userTurns.length;
  if (count === 0) return false;
  const lastDistilled = session.lastMemoryDistillUserCount ?? 0;
  if (count <= lastDistilled) return false;

  const latestUser = userTurns[userTurns.length - 1];
  const latestText = latestUser
    ? latestUser.blocks
        .map((b) => (b.kind === 'text' ? b.text : ''))
        .join(' ')
        .trim()
    : '';
  if (MEMORY_CUE_RE.test(latestText)) return true;
  return count - lastDistilled >= AUTO_MEMORY_INTERVAL_USER_TURNS;
}

const VALID_CATEGORIES = new Set<MemoryCategory>(['preference', 'project', 'style', 'fact']);

export function parseAutoMemoryJson(raw: string): Array<{ category: MemoryCategory; text: string }> {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
      memories?: Array<{ category?: unknown; text?: unknown }>;
    };
    if (!Array.isArray(parsed.memories)) return [];
    const out: Array<{ category: MemoryCategory; text: string }> = [];
    for (const item of parsed.memories) {
      if (!item || typeof item.text !== 'string') continue;
      const text = item.text.replace(/\s+/g, ' ').trim();
      if (text.length < 4 || text.length > 200) continue;
      const cat =
        typeof item.category === 'string' && VALID_CATEGORIES.has(item.category as MemoryCategory)
          ? (item.category as MemoryCategory)
          : 'fact';
      out.push({ category: cat, text });
      if (out.length >= 2) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 从会话可见轮次构建供长期记忆提炼器使用的消息对（供守护进程与客户端共用）。
 */
export function buildDistillMemoryMessages(
  turns: readonly Turn[],
  existingEntries: readonly MemoryEntry[],
): ChatMessage[] | null {
  const existingLines = existingEntries
    .slice(0, 30)
    .map((e) => `- [${e.category}] ${e.text}`)
    .join('\n');

  // 取最近最多 8 条可见对话（4 轮用户 + 助手），剥离工具大块与原始 [附件] 路径元数据
  const recentTurns = turns.slice(-8);
  const excerpt = recentTurns
    .map((t) => {
      const rawTxt = t.blocks
        .filter((b) => b.kind === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      if (!rawTxt) return '';
      const txt = t.role === 'user' ? formatUserTurnPreview(rawTxt, 600) : rawTxt.slice(0, 600);
      if (!txt) return '';
      return `${t.role === 'user' ? '用户' : '助手'}：${txt}`;
    })
    .filter(Boolean)
    .join('\n\n');
  if (!excerpt) return null;

  return [
    {
      role: 'system',
      content: [
        '你是个人长期记忆提炼器。请从下面这段近期对话中，判断是否包含值得跨会话长期记住的用户信息。',
        '只提取稳定且未来多次对话都会有用的信息，分为 4 类：',
        '- preference（个人偏好与习惯）',
        '- project（正在长期推进的项目、技术栈或工作背景）',
        '- style（回复语气、排版或输出格式要求）',
        '- fact（用户的稳定个人事实，如身份/称呼/设备/环境/关注领域）',
        '严禁提取：纯一次性闲聊、时效性新闻、已经在「现有记忆」中重复的内容、或猜测编造的内容。',
        '如没有值得新增的长期记忆，必须返回 {"memories":[]}。',
        '最多输出 2 条，严格只输出 JSON：{"memories":[{"category":"preference|project|style|fact","text":"简洁一句中文"}]}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `【现有记忆】\n${existingLines || '（暂无）'}\n\n【近期对话】\n${excerpt}`,
    },
  ];
}

/**
 * 使用指定模型从一组对话轮次提炼长期记忆候选项（客户端与守护进程均可直接调用）。
 */
export async function distillTurnsWithLlm(options: {
  turns: readonly Turn[];
  existingEntries: readonly MemoryEntry[];
  model: LightModelConfig;
  summarize: SummaryLlmFn;
  signal?: AbortSignal;
}): Promise<Array<{ category: MemoryCategory; text: string }>> {
  const { turns, existingEntries, model, summarize, signal } = options;
  if (!model.apiKey?.trim() && !model.authToken?.trim()) return [];
  const messages = buildDistillMemoryMessages(turns, existingEntries);
  if (!messages) return [];

  const raw = await summarize(stripReasoningEffort(model), messages, signal);
  return parseAutoMemoryJson(raw);
}

/**
 * 会话后轻量后台长期记忆提炼：
 * 只抽取稳定、可跨会话复用的个人偏好/项目背景/输出口径/个人事实，不存一次性临时细节。
 */
export async function distillSessionMemoriesToWorkspace(options: {
  session: StoredSession;
  workspace: SandboxFs;
  model: LightModelConfig;
  summarize: SummaryLlmFn;
  signal?: AbortSignal;
}): Promise<number> {
  const { session, workspace, model, summarize, signal } = options;
  const existingState = await readWorkspaceMemoryState(workspace);
  const candidates = await distillTurnsWithLlm({
    turns: session.turns,
    existingEntries: existingState.entries,
    model,
    summarize,
    signal,
  });
  let added = 0;
  for (const item of candidates) {
    const res = await saveWorkspaceMemoryEntry(workspace, item.category, item.text);
    if (res.saved) added += 1;
  }
  return added;
}
