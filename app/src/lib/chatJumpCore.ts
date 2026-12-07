/**
 * 长会话检索快跳、引用追问与抽屉文件筛选纯逻辑核心（零 RN 依赖，Node 可测）。
 */
import type { SessionDetail, Turn } from '../protocol';
import { collectGeneratedFiles } from './generatedFiles';
import { stripMemoryPrefixFromText } from './memoryCore';
import { stripSkillPrefixFromText } from './skillsCore';

export interface SessionOutlineItem {
  turnIndex: number;
  turnId: string;
  role: 'user' | 'assistant';
  title: string;
  fullText: string;
  hasFiles: boolean;
  fileCount: number;
}

const FILE_EXT_HINT_RE = /\.(?:md|docx|xlsx|xls|pptx|pdf|csv|tsv|html|htm|py|ts|tsx|js|json|png|jpg|jpeg|webp|zip)\b/i;

function extractTurnPlainText(turn: Turn): string {
  const parts: string[] = [];
  for (const block of turn.blocks) {
    if (block.kind === 'text' && block.text) {
      parts.push(block.text);
    } else if (block.kind === 'tool' && block.summary) {
      parts.push(block.summary);
    }
  }
  const joined = parts.join('\n').trim();
  if (turn.role === 'user') {
    const noMem = stripMemoryPrefixFromText(joined);
    const skill = stripSkillPrefixFromText(noMem);
    return skill ? skill.displayText : noMem;
  }
  return joined;
}

export function buildSessionOutline(turns: Turn[]): SessionOutlineItem[] {
  const out: SessionOutlineItem[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!turn || (turn.role !== 'user' && turn.role !== 'assistant')) continue;
    const fullText = extractTurnPlainText(turn);
    if (!fullText) continue;
    const files = turn.role === 'assistant' ? collectGeneratedFiles([turn]) : [];
    const hasFileHint = files.length > 0 || (turn.role === 'assistant' && FILE_EXT_HINT_RE.test(fullText));
    const oneLine = fullText.replace(/\s+/g, ' ').trim();
    out.push({
      turnIndex: i,
      turnId: turn.id,
      role: turn.role,
      title: oneLine.slice(0, 88),
      fullText,
      hasFiles: hasFileHint,
      fileCount: files.length > 0 ? files.length : hasFileHint ? 1 : 0,
    });
  }
  return out;
}

export function searchSessionOutline(
  items: SessionOutlineItem[],
  query: string,
  filter: 'all' | 'user' | 'files' = 'all',
): SessionOutlineItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === 'user' && item.role !== 'user') return false;
    if (filter === 'files' && !item.hasFiles) return false;
    if (!q) return true;
    return item.fullText.toLowerCase().includes(q) || item.title.toLowerCase().includes(q);
  });
}

/** 构造「引用此条追问」的发送正文，自动规整空白与截断超长引文 */
export function buildQuotedExcerptPreview(rawText: string, maxChars = 160): string {
  const clean = String(rawText ?? '')
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars).trimEnd()}…`;
}

export function formatQuotedFollowUp(quotedExcerpt: string, userQuestion: string): string {
  const quote = buildQuotedExcerptPreview(quotedExcerpt, 220);
  const question = userQuestion.trim();
  if (!quote) return question;
  if (!question) return `请进一步展开说明：\n> ${quote}`;
  return `> 引用上文：${quote}\n\n${question}`;
}

/** 轻量判断会话是否包含生成文件（优先使用已缓存会话详情，兜底检查预览文本扩展名） */
export function sessionLikelyHasFiles(
  summary: { title?: string; preview?: string },
  cachedDetail?: SessionDetail | null,
): boolean {
  if (cachedDetail && Array.isArray(cachedDetail.turns) && cachedDetail.turns.length > 0) {
    if (collectGeneratedFiles(cachedDetail.turns).length > 0) return true;
  }
  const text = `${summary.title ?? ''} ${summary.preview ?? ''}`;
  return FILE_EXT_HINT_RE.test(text);
}
