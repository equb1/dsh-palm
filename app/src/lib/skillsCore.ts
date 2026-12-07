/**
 * `/skill` 个人技能系统纯逻辑核心（Node 可测，零 RN/Expo 依赖）。
 *
 * 技能存储于 `<document>/workspace/skills/<slug>/SKILL.md`（可选附带 `run.py`）：
 * - 天然随 Vault v3 备份/还原；
 * - 轻引擎可读 `/workspace/skills/<slug>/...`，本地运行环境可直接执行 `/root/work/skills/<slug>/run.py`；
 * - 支持自然语言创建、一键将当前对话沉淀为技能、在 `/` 与首页一键触发。
 */
import type { SessionDetail } from '../protocol';
import { stripMemoryPrefixFromText } from './memoryCore';

export const SKILLS_WORKSPACE_DIR = 'skills';
export const SKILL_CONTEXT_MARKER_PREFIX = '[dsh-skill:';
export const SKILL_USER_DELIMITER = '\n\n---\n\n以下是本次触发技能的用户输入：\n';

export type SkillRuntimeMode = 'auto' | 'local';

export interface PersonalSkill {
  slug: string;
  title: string;
  description: string;
  instructions: string;
  mode: SkillRuntimeMode;
  /** 可选：配套本地 Python 脚本（落盘为 skills/<slug>/run.py） */
  script?: string;
  keywords?: string[];
  pinnedHome?: boolean;
  builtin?: boolean;
  updatedAt: number;
}

/** 预置高质量示例技能（用户可直接使用、修改或创建自己的技能） */
export const BUILTIN_STARTER_SKILLS: readonly PersonalSkill[] = [
  {
    slug: 'meeting-minutes',
    title: '会议纪要与待办',
    description: '把零散记录整理成背景、核心结论、风险与行动项表格',
    mode: 'auto',
    keywords: ['会议', '纪要', '待办', '周报'],
    pinnedHome: true,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请将用户提供的会议记录、语音转写或讨论要点整理为结构化会议纪要：',
      '1. **会议概览**：主题、关键参与方（若有）与核心目标；',
      '2. **核心结论**：用精炼要点列出已达成共识的决策；',
      '3. **行动项清单**：用 Markdown 表格列出「事项 | 负责人 | 截止时间 | 优先级」；',
      '4. **待跟进与风险**：标出尚未拍板的问题。',
      '如用户要求导出文档，请调用 `create_docx` 生成排版清晰的 Word 文件并给出路径。',
    ].join('\n'),
  },
  {
    slug: 'deep-comparison',
    title: '深度调研对比',
    description: '多维度横向对比方案/产品/技术选型，输出结论与取舍矩阵',
    mode: 'auto',
    keywords: ['调研', '对比', '选型', '竞品'],
    pinnedHome: false,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请围绕用户的调研主题执行系统性对比分析：',
      '1. 先明确对比维度（成本、效果、落地难度、风险边界、适用场景）；',
      '2. 必要时使用联网检索核实最新公开信息并标明来源口径；',
      '3. 输出清晰的横向对比表格，避免空泛形容词；',
      '4. 结尾给出明确的「推荐选择 + 适用前提 + 不推荐场景」。',
    ].join('\n'),
  },
  {
    slug: 'python-data-cleaner',
    title: 'Python 表格数据清洗',
    description: '在本地运行环境运行 Python 脚本清洗分析 CSV/Excel 并输出汇总表',
    mode: 'local',
    keywords: ['python', '表格', 'csv', 'excel', '数据', '清洗'],
    pinnedHome: false,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请在本地运行环境中检查工作区或用户附带的 CSV / Excel 数据文件：',
      '1. 先探查列名、缺失值、异常值与重复记录；',
      '2. 结合配套脚本或按需编写 Python 脚本完成清洗、分组汇总与关键指标计算；',
      '3. 将清洗后的结果导出为新的 `.xlsx` 或 `.csv` 到 `/root/work/output/`，并汇报关键统计摘要。',
    ].join('\n'),
    script: [
      '#!/usr/bin/env python3',
      '"""通用 CSV/Excel 快速探查与清洗模板（可按需修改后在 /root/work 运行）。"""',
      'import sys',
      'from pathlib import Path',
      '',
      'def main() -> None:',
      '    if len(sys.argv) < 2:',
      '        print("用法: python3 run.py <数据文件路径>")',
      '        return',
      '    src = Path(sys.argv[1])',
      '    if not src.exists():',
      '        print(f"文件不存在: {src}")',
      '        return',
      '    import pandas as pd',
      '    df = pd.read_excel(src) if src.suffix.lower() in {".xlsx", ".xls"} else pd.read_csv(src)',
      '    print(f"行数: {len(df)}, 列数: {len(df.columns)}")',
      '    print("列名:", list(df.columns))',
      '    print("缺失值统计:")',
      '    print(df.isna().sum())',
      '',
      'if __name__ == "__main__":',
      '    main()',
    ].join('\n'),
  },
];

function fnvHash36(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}

/** 将任意标题规整为安全目录名（仅保留小写字母/数字/连字符；纯中文标题自动附稳定短哈希） */
export function sanitizeSkillSlug(raw: string): string {
  const ascii = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (ascii.length >= 2) return ascii;
  const seed = String(raw ?? '').trim() || 'custom';
  return `skill-${fnvHash36(seed)}`;
}

/** 序列化技能为标准 `SKILL.md`（含 YAML frontmatter） */
export function serializeSkillMarkdown(skill: PersonalSkill): string {
  const esc = (v: string): string => v.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();
  const lines = [
    '---',
    `slug: ${sanitizeSkillSlug(skill.slug || skill.title)}`,
    `title: "${esc(skill.title)}"`,
    `description: "${esc(skill.description)}"`,
    `mode: ${skill.mode === 'local' ? 'local' : 'auto'}`,
    `pinnedHome: ${skill.pinnedHome ? 'true' : 'false'}`,
    `keywords: [${(skill.keywords ?? []).map((k) => `"${esc(k)}"`).join(', ')}]`,
    `updatedAt: ${Number.isFinite(skill.updatedAt) ? skill.updatedAt : Date.now()}`,
    '---',
    '',
    skill.instructions.trim(),
    '',
  ];
  return lines.join('\n');
}

/** 解析 `SKILL.md` 为 `PersonalSkill`；容错手写无 frontmatter 的 Markdown */
export function parseSkillMarkdown(
  fallbackSlug: string,
  markdown: string,
  options: { script?: string; updatedAt?: number; builtin?: boolean } = {},
): PersonalSkill | null {
  const raw = String(markdown ?? '').trim();
  if (!raw) return null;

  let slug = sanitizeSkillSlug(fallbackSlug);
  let title = fallbackSlug;
  let description = '';
  let mode: SkillRuntimeMode = options.script?.trim() ? 'local' : 'auto';
  let pinnedHome = false;
  let keywords: string[] = [];
  let updatedAt = options.updatedAt ?? Date.now();
  let body = raw;

  const fmMatch = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(raw);
  if (fmMatch) {
    const fm = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
    const unquote = (v: string): string =>
      v.trim().replace(/^["']|["']$/g, '').replace(/\\"/g, '"');
    for (const line of fm.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim();
      const val = line.slice(colon + 1).trim();
      if (key === 'slug' && val) slug = sanitizeSkillSlug(unquote(val));
      else if (key === 'title' && val) title = unquote(val);
      else if (key === 'description') description = unquote(val);
      else if (key === 'mode') mode = unquote(val) === 'local' ? 'local' : 'auto';
      else if (key === 'pinnedHome') pinnedHome = unquote(val) === 'true';
      else if (key === 'updatedAt') {
        const n = Number(unquote(val));
        if (Number.isFinite(n) && n > 0) updatedAt = n;
      } else if (key === 'keywords') {
        const inner = val.replace(/^\[|\]$/g, '').trim();
        keywords = inner
          ? inner
              .split(',')
              .map((item) => unquote(item))
              .filter(Boolean)
          : [];
      }
    }
  } else {
    const heading = /^#\s+(.+)$/m.exec(raw);
    if (heading?.[1]) title = heading[1].trim();
  }

  if (!body) return null;
  if (!description) {
    description = body.replace(/\s+/g, ' ').slice(0, 64);
  }
  const script = options.script?.trim() || undefined;
  return {
    slug,
    title: title.trim() || slug,
    description: description.trim(),
    instructions: body,
    mode: script ? 'local' : mode,
    ...(script ? { script } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    pinnedHome,
    ...(options.builtin ? { builtin: true } : {}),
    updatedAt,
  };
}

const PYTHON_INTENT_RE = /(python|脚本|pandas|openpyxl|统计|批量|清洗|自动化处理|ffmpeg)/i;

/**
 * 自然语言一句话创建技能草稿（用户确认或微调后立即落盘为 `skills/<slug>/SKILL.md`）。
 */
export function draftSkillFromNaturalLanguage(
  rawPrompt: string,
  options: { title?: string; includePythonScript?: boolean } = {},
): PersonalSkill {
  const cleaned = rawPrompt.replace(/\s+/g, ' ').trim();
  const wantsPython = options.includePythonScript ?? PYTHON_INTENT_RE.test(cleaned);
  const autoTitle =
    options.title?.trim() ||
    cleaned
      .replace(/^(?:帮我|请帮我|创建一个|做一个|新建一个|写一个|以后每次)/u, '')
      .split(/[，,。！？；\n]/)[0]!
      .trim()
      .slice(0, 18) ||
    '自定义技能';
  const slug = sanitizeSkillSlug(autoTitle);

  const instructions = [
    `目标：${cleaned || autoTitle}`,
    '',
    '执行规范：',
    '1. 严格围绕用户本次提供的输入内容与附件开展处理，不要编造未提供的事实；',
    wantsPython
      ? `2. 如涉及数据处理或批量文件操作，优先使用本地运行环境执行 \`/root/work/skills/${slug}/run.py\` 或按需编写 Python 脚本；`
      : '2. 输出结构清晰、结论先行；如需要生成可分享文件，优先输出到工作区并给出路径；',
    '3. 执行完毕后给出简明结果摘要与关键产物清单。',
  ].join('\n');

  const script = wantsPython
    ? [
        '#!/usr/bin/env python3',
        `"""${autoTitle} 配套脚本（由 Crabstack 技能系统生成，可自由修改）"""`,
        'import sys',
        '',
        'def main() -> None:',
        '    args = sys.argv[1:]',
        '    print("Skill script invoked with args:", args)',
        '',
        'if __name__ == "__main__":',
        '    main()',
      ].join('\n')
    : undefined;

  return {
    slug,
    title: autoTitle,
    description: cleaned.slice(0, 72) || `${autoTitle} 快捷技能`,
    instructions,
    mode: wantsPython ? 'local' : 'auto',
    ...(script ? { script } : {}),
    keywords: [autoTitle],
    pinnedHome: false,
    updatedAt: Date.now(),
  };
}

/**
 * 一键把当前满意的对话沉淀为可复用技能：
 * 自动提取用户的真实目标、模型使用过的工具流程、Python 代码块（如有）与输出结构，
 * 生成可编辑的 `PersonalSkill` 草稿。
 */
export function distillSkillFromSession(session: SessionDetail): PersonalSkill {
  const userPrompts: string[] = [];
  const toolNames: string[] = [];
  let extractedPython: string | undefined;
  let lastAssistantExcerpt = '';

  for (const turn of session.turns) {
    if (turn.role === 'user') {
      const raw = turn.blocks
        .map((b) => (b.kind === 'text' ? b.text : ''))
        .join('\n')
        .trim();
      const unwrapped = stripSkillPrefixFromText(stripMemoryPrefixFromText(raw))?.userText ?? stripMemoryPrefixFromText(raw);
      if (unwrapped && unwrapped.length >= 4) {
        userPrompts.push(unwrapped);
      }
      continue;
    }
    if (turn.role === 'assistant') {
      const texts: string[] = [];
      for (const block of turn.blocks) {
        if (block.kind === 'tool' && block.state === 'done') {
          if (!toolNames.includes(block.name)) toolNames.push(block.name);
        } else if (block.kind === 'text' && block.text) {
          texts.push(block.text);
        }
      }
      const joined = texts.join('\n').trim();
      if (joined) {
        lastAssistantExcerpt = joined;
        const pyMatch = /```(?:python|py)\s*\n([\s\S]{20,4000}?)```/i.exec(joined);
        if (pyMatch?.[1]) extractedPython = pyMatch[1].trim();
      }
    }
  }

  const baseTitle =
    session.title && session.title !== '新会话' && session.title !== '(未命名会话)'
      ? session.title.slice(0, 18)
      : (userPrompts[0]?.slice(0, 16) ?? '沉淀技能');
  const slug = sanitizeSkillSlug(baseTitle);
  const firstAsk = userPrompts[0] ?? session.title ?? '完成与历史会话同类任务';
  const usesLocal = Boolean(extractedPython) || toolNames.some((n) => /python|bash|shell/i.test(n));

  // 从最后一条回复里提取一级/二级 Markdown 标题作为输出结构模板
  const headings = [...lastAssistantExcerpt.matchAll(/^#{1,3}\s+(.+)$/gm)]
    .map((m) => (m[1] ?? '').trim())
    .filter(Boolean)
    .slice(0, 6);

  const lines: string[] = [
    `目标：复用「${baseTitle}」的工作流处理用户的新输入。`,
    '',
    '参考原始任务意图：',
    `> ${firstAsk.replace(/\s+/g, ' ').slice(0, 260)}`,
    '',
    '标准执行步骤：',
  ];
  if (toolNames.length > 0) {
    lines.push(`1. 按需调用关键工具链：${toolNames.slice(0, 8).join(' → ')}；`);
  } else {
    lines.push('1. 先理解用户提供的最新素材或问题要点；');
  }
  if (extractedPython) {
    lines.push(`2. 可在本地运行环境中运行或微调配套脚本 \`/root/work/skills/${slug}/run.py\`；`);
  }
  if (headings.length > 0) {
    lines.push(`3. 输出结构建议沿用以下章节：${headings.join(' / ')}；`);
  } else {
    lines.push('3. 输出清晰结构化结论与可执行下一步建议；');
  }
  lines.push('4. 根据用户本次具体输入灵活调整细节，不要照搬旧对话中的过时数据。');

  return {
    slug,
    title: baseTitle,
    description: firstAsk.replace(/\s+/g, ' ').slice(0, 72),
    instructions: lines.join('\n'),
    mode: usesLocal ? 'local' : 'auto',
    ...(extractedPython ? { script: extractedPython } : {}),
    keywords: [baseTitle],
    pinnedHome: false,
    updatedAt: Date.now(),
  };
}

/** 构造带技能上下文的发送文本（气泡层自动剥离前置指令，仅显示简洁触发内容） */
export function buildSkillPrompt(
  skill: PersonalSkill,
  userInput: string,
): { wireText: string; requiresLocal: boolean; displayText: string } {
  const trimmedInput = userInput.trim();
  const marker = `${SKILL_CONTEXT_MARKER_PREFIX}${skill.slug}:${skill.title}]`;
  const scriptHint = skill.script?.trim()
    ? `\n配套本地脚本路径：/root/work/${SKILLS_WORKSPACE_DIR}/${skill.slug}/run.py（可直接运行或按需修改）。`
    : '';
  const body = [
    marker,
    `请严格启用个人技能「${skill.title}」处理本次请求。`,
    '',
    '## 技能规范',
    skill.instructions.trim(),
    scriptHint,
  ]
    .filter((line) => line !== undefined)
    .join('\n')
    .trim();

  const actualInput = trimmedInput || `请按照「${skill.title}」技能说明，先询问我需要处理的具体材料或直接开始。`;
  return {
    wireText: `${body}${SKILL_USER_DELIMITER}${actualInput}`,
    requiresLocal: skill.mode === 'local' || Boolean(skill.script?.trim()),
    displayText: trimmedInput ? `[技能：${skill.title}] ${trimmedInput}` : `[技能：${skill.title}]`,
  };
}

/** 从带技能前缀的文本中提取简洁展示文本（不暴露冗长 SKILL.md 正文） */
export function stripSkillPrefixFromText(
  raw: string,
): { slug: string; title: string; userText: string; displayText: string } | null {
  const headerMatch = /\[dsh-skill:([a-z0-9_-]+):([^\]]+)\]/i.exec(raw);
  if (!headerMatch) return null;
  const delimIdx = raw.indexOf(SKILL_USER_DELIMITER);
  if (delimIdx < 0) return null;
  const slug = headerMatch[1] ?? '';
  const title = headerMatch[2] ?? slug;
  const userText = raw.slice(delimIdx + SKILL_USER_DELIMITER.length).trim();
  return {
    slug,
    title,
    userText,
    displayText: userText ? `[技能：${title}] ${userText}` : `[技能：${title}]`,
  };
}

/** 合并内置技能与用户自定义技能（同 slug 用户版优先覆盖内置版） */
export function mergeSkillsCatalog(customSkills: PersonalSkill[]): PersonalSkill[] {
  const map = new Map<string, PersonalSkill>();
  for (const item of BUILTIN_STARTER_SKILLS) {
    map.set(item.slug, item);
  }
  for (const item of customSkills) {
    map.set(item.slug, { ...item, builtin: false });
  }
  return [...map.values()].sort((a, b) => {
    if (Boolean(a.pinnedHome) !== Boolean(b.pinnedHome)) return a.pinnedHome ? -1 : 1;
    if (Boolean(a.builtin) !== Boolean(b.builtin)) return a.builtin ? 1 : -1;
    return b.updatedAt - a.updatedAt;
  });
}

/** 按关键词、slug 或标题匹配技能（用于 `/skill <query>`） */
export function findMatchingSkill(
  skills: PersonalSkill[],
  query: string,
): PersonalSkill | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  return (
    skills.find((s) => s.slug.toLowerCase() === q || s.title.toLowerCase() === q) ??
    skills.find(
      (s) =>
        s.slug.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        (s.keywords ?? []).some((k) => k.toLowerCase().includes(q)),
    )
  );
}
