/**
 * 个人长期记忆（MEMORY.md）纯逻辑核心（Node 可测，零 RN/Expo 依赖）。
 *
 * 设计原则：
 * 1. 数据透明存储于 `<document>/workspace/MEMORY.md`，天然随 Vault v3 备份与还原；
 * 2. 支持结构化条目（勾选启停、分类管理、增删改）与手写 Markdown 无损兼容；
 * 3. 注入格式带清晰分隔符，气泡展示层自动剥离前置上下文，仅保留用户本轮真实提问，
 *    在所有引擎（轻引擎、本地运行环境、电脑宿主）均 100% T1 热更新生效。
 */
import type { Turn } from '../protocol';

export const MEMORY_WORKSPACE_REL_PATH = 'MEMORY.md';
export const MEMORY_CONTEXT_MARKER = '[dsh-memory-context]';
export const MEMORY_USER_DELIMITER = '\n\n---\n\n以下是用户本轮消息：\n';
export const MAX_MEMORY_PROMPT_CHARS = 3_600;
export const MAX_MEMORY_ENTRY_CHARS = 240;

export type MemoryCategory = 'preference' | 'project' | 'style' | 'fact';

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  preference: '偏好与习惯',
  project: '常用项目与背景',
  style: '写作与输出口径',
  fact: '其他个人事实',
};

const HEADING_TO_CATEGORY: Array<{ match: RegExp; category: MemoryCategory }> = [
  { match: /偏好|习惯|preference/i, category: 'preference' },
  { match: /项目|背景|工作|project/i, category: 'project' },
  { match: /写作|口径|风格|格式|style/i, category: 'style' },
  { match: /事实|其他|备注|fact/i, category: 'fact' },
];

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  text: string;
  enabled: boolean;
  updatedAt: number;
}

export interface MemoryState {
  enabled: boolean;
  /** 是否在每个会话结束后自动整理长期记忆（默认开启） */
  autoCollect?: boolean;
  entries: MemoryEntry[];
}

export interface MemoryCandidate {
  category: MemoryCategory;
  text: string;
}

function stableMemoryId(category: MemoryCategory, text: string): string {
  let hash = 2166136261;
  const src = `${category}:${text.trim().toLowerCase()}`;
  for (let i = 0; i < src.length; i += 1) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `mem_${(hash >>> 0).toString(36)}`;
}

export function createMemoryEntry(
  category: MemoryCategory,
  rawText: string,
  options: { enabled?: boolean; id?: string; updatedAt?: number } = {},
): MemoryEntry | null {
  const text = rawText.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_ENTRY_CHARS);
  if (!text) return null;
  return {
    id: options.id?.trim() || stableMemoryId(category, text),
    category,
    text,
    enabled: options.enabled !== false,
    updatedAt: options.updatedAt ?? Date.now(),
  };
}

/** 将 `workspace/MEMORY.md` 解析为结构化记忆列表（兼容手写 Markdown 列表） */
export function parseMemoryMarkdown(markdown: string, globalEnabled = true): MemoryState {
  const entries: MemoryEntry[] = [];
  const seenIds = new Set<string>();
  let currentCategory: MemoryCategory = 'preference';
  const now = Date.now();

  for (const rawLine of String(markdown ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = /^#{1,3}\s+(.+)$/.exec(line);
    if (headingMatch) {
      const title = headingMatch[1] ?? '';
      const mapped = HEADING_TO_CATEGORY.find((item) => item.match.test(title));
      if (mapped) currentCategory = mapped.category;
      continue;
    }

    const bulletMatch = /^[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (!bulletMatch) continue;
    const checkedToken = bulletMatch[1];
    const enabled = checkedToken === undefined ? true : checkedToken.toLowerCase() === 'x';
    let body = (bulletMatch[2] ?? '').trim();
    let parsedId: string | undefined;
    const idComment = /\s*<!--\s*id:([A-Za-z0-9_-]+)\s*-->$/.exec(body);
    if (idComment) {
      parsedId = idComment[1];
      body = body.slice(0, idComment.index).trim();
    }
    const entry = createMemoryEntry(currentCategory, body, {
      enabled,
      ...(parsedId ? { id: parsedId } : {}),
      updatedAt: now,
    });
    if (!entry) continue;
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    entries.push(entry);
  }

  return { enabled: globalEnabled, entries };
}

/** 将结构化记忆序列化为人类可读、可直接手改的 `MEMORY.md` */
export function serializeMemoryMarkdown(entries: MemoryEntry[]): string {
  const lines: string[] = [
    '# 个人长期记忆（Crabstack）',
    '',
    '> 勾选 `[x]` 的条目会在新会话中自动作为背景偏好提供给助手；取消勾选 `[ ]` 即暂停使用。可随时在「设置 → 个人长期记忆」或直接编辑本文件。',
    '',
  ];

  const order: MemoryCategory[] = ['preference', 'project', 'style', 'fact'];
  for (const category of order) {
    const group = entries.filter((item) => item.category === category && item.text.trim().length > 0);
    if (group.length === 0) continue;
    lines.push(`## ${MEMORY_CATEGORY_LABELS[category]}`);
    for (const item of group) {
      const box = item.enabled ? 'x' : ' ';
      const cleanText = item.text.replace(/\s+/g, ' ').trim();
      lines.push(`- [${box}] ${cleanText} <!-- id:${item.id} -->`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/** 生成注入给模型的精简长期记忆块；无启用条目或总开关关闭时返回 null */
export function buildMemoryInjectionBlock(state: MemoryState): string | null {
  if (!state.enabled) return null;
  const active = state.entries.filter((item) => item.enabled && item.text.trim().length > 0);
  if (active.length === 0) return null;

  const lines: string[] = [
    MEMORY_CONTEXT_MARKER,
    '以下是用户保存的个人长期记忆与偏好（请自然遵循，无需刻意复述）：',
  ];
  let chars = lines.join('\n').length;

  const order: MemoryCategory[] = ['preference', 'style', 'project', 'fact'];
  for (const category of order) {
    const group = active.filter((item) => item.category === category);
    if (group.length === 0) continue;
    const header = `【${MEMORY_CATEGORY_LABELS[category]}】`;
    if (chars + header.length + 4 > MAX_MEMORY_PROMPT_CHARS) break;
    lines.push(header);
    chars += header.length + 1;
    for (const item of group) {
      const row = `- ${item.text.trim()}`;
      if (chars + row.length + 2 > MAX_MEMORY_PROMPT_CHARS) break;
      lines.push(row);
      chars += row.length + 1;
    }
  }

  return lines.length > 2 ? lines.join('\n') : null;
}

/** 将长期记忆上下文安全拼装在用户消息之前（不污染展示气泡） */
export function wrapUserTextWithMemory(memoryBlock: string, userText: string): string {
  return `${memoryBlock}${MEMORY_USER_DELIMITER}${userText}`;
}

/** 从带记忆前缀的用户原文中剥离出真实用户消息；不含标记时返回原文 */
export function stripMemoryPrefixFromText(raw: string): string {
  if (!raw.includes(MEMORY_CONTEXT_MARKER)) return raw;
  const idx = raw.indexOf(MEMORY_USER_DELIMITER);
  if (idx < 0) return raw;
  return raw.slice(idx + MEMORY_USER_DELIMITER.length).trim();
}

const MEMORY_EXTRACTION_RULES: Array<{
  pattern: RegExp;
  category: MemoryCategory;
}> = [
  {
    pattern: /(?:记住|请记住|帮我记住|以后(?:都|尽量|统一|默认)?|今后(?:都|尽量)?|每次(?:都)?)[^。！？\n]{4,140}/gu,
    category: 'preference',
  },
  {
    pattern: /(?:我(?:习惯|喜欢|偏好|倾向于|通常用|平时用|一般用|更喜欢|不喜欢|讨厌))[^。！？\n]{4,140}/gu,
    category: 'preference',
  },
  {
    pattern: /(?:输出|回复|回答|文档|周报|文案).{0,6}(?:请|尽量|统一|保持|不要|别用)[^。！？\n]{4,120}/gu,
    category: 'style',
  },
  {
    pattern: /(?:我(?:正在做|负责|在开发|的项目是|所在团队|主要做|目前做))[^。！？\n]{4,140}/gu,
    category: 'project',
  },
];

/**
 * 从会话历史的用户发言中零成本提炼候选长期记忆（展示给用户一键勾选确认，绝不静默乱存）。
 */
export function extractCandidateMemoriesFromTurns(
  turns: Turn[],
  existing: MemoryEntry[] = [],
  limit = 6,
): MemoryCandidate[] {
  const existingNorm = new Set(
    existing.map((item) => item.text.replace(/\s+/g, '').toLowerCase()),
  );
  const seen = new Set<string>();
  const out: MemoryCandidate[] = [];

  for (let i = turns.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const turn = turns[i];
    if (!turn || turn.role !== 'user') continue;
    const rawText = turn.blocks
      .map((b) => (b.kind === 'text' ? b.text : ''))
      .join('\n')
      .trim();
    const text = stripMemoryPrefixFromText(rawText);
    if (!text || text.length < 6) continue;

    for (const rule of MEMORY_EXTRACTION_RULES) {
      rule.pattern.lastIndex = 0;
      for (const match of text.matchAll(rule.pattern)) {
        const candidate = (match[0] ?? '')
          .replace(/^(?:请记住|帮我记住|记住)[，,：:\s]*/u, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_MEMORY_ENTRY_CHARS);
        if (candidate.length < 5) continue;
        const norm = candidate.replace(/\s+/g, '').toLowerCase();
        if (existingNorm.has(norm) || seen.has(norm)) continue;
        seen.add(norm);
        out.push({ category: rule.category, text: candidate });
        if (out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
  }

  return out;
}

/** 合并新记忆条目（按文本去重，保留已有启停状态） */
export function upsertMemoryEntries(
  current: MemoryEntry[],
  additions: Array<{ category: MemoryCategory; text: string; enabled?: boolean }>,
  now = Date.now(),
): MemoryEntry[] {
  const next = current.slice();
  const normSet = new Set(next.map((item) => item.text.replace(/\s+/g, '').toLowerCase()));
  for (const raw of additions) {
    const entry = createMemoryEntry(raw.category, raw.text, {
      enabled: raw.enabled ?? true,
      updatedAt: now,
    });
    if (!entry) continue;
    const norm = entry.text.replace(/\s+/g, '').toLowerCase();
    if (normSet.has(norm)) continue;
    normSet.add(norm);
    next.unshift(entry);
  }
  return next;
}
