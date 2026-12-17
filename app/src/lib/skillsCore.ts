/**
 * `/skill` 个人技能系统纯逻辑核心（Node 可测，零 RN/Expo 依赖）。
 *
 * 技能存储于 `<document>/workspace/skills/<slug>/SKILL.md`（可选附带 `run.py`）：
 * - 天然随 Vault v3 备份/还原；
 * - 轻引擎可读 `/workspace/skills/<slug>/...`，本地运行环境可直接执行 `/root/work/skills/<slug>/run.py`；
 * - 支持自然语言创建、一键将当前对话沉淀为技能、在 `/` 与首页一键触发。
 */
import type { SessionDetail } from '../protocol';
import { isReadOnlyMcpTool, mcpQualifiedToolName, type McpServerConfig } from './mcpCore';
import { stripMemoryPrefixFromText } from './memoryCore';

export const SKILLS_WORKSPACE_DIR = 'skills';
export const SKILL_CONTEXT_MARKER_PREFIX = '[dsh-skill:';
export const SKILL_USER_DELIMITER = '\n\n---\n\n以下是本次触发技能的用户输入：\n';

export type SkillRuntimeMode = 'auto' | 'local';
export type SkillCategory = 'writing' | 'research' | 'data' | 'workflow' | 'life';

export const SKILL_CATEGORY_LABELS: Record<SkillCategory, string> = {
  writing: '写作汇报',
  research: '调研分析',
  data: '数据脚本',
  workflow: '外部协作',
  life: '生活出行',
};

export interface PersonalSkill {
  slug: string;
  title: string;
  description: string;
  instructions: string;
  mode: SkillRuntimeMode;
  category?: SkillCategory;
  /** 可选：配套本地 Python 脚本（落盘为 skills/<slug>/run.py） */
  script?: string;
  /** 可选：WorkBuddy 风格绑定的外部 MCP 服务（填服务 id 或名称） */
  allowedMcpServers?: string[];
  /** 是否需要用户配置外部 API Key / Token 授权 */
  requiresApiKey?: boolean;
  /** 鉴权需求来源（market=SkillHub 官方标签；frontmatter=OpenClaw 元数据；detected=正文显式命令） */
  requiresApiKeySource?: 'market' | 'frontmatter' | 'detected';
  /** 官方授权 / 获取 Token 页面链接（如 OpenClaw metadata.tokenUrl） */
  tokenUrl?: string;
  /** 对应的环境变量/令牌名（如 TENCENT_DOCS_TOKEN） */
  primaryEnv?: string;
  /** 技能市场真实图标 URL（在「更多操作 → 技能」与「我的技能」中持久化展示） */
  iconUrl?: string;
  keywords?: string[];
  pinnedHome?: boolean;
  /** 是否启用（默认 true；false 时保留本地文件但不再自动注入系统提示词或 `/` 快捷列表） */
  enabled?: boolean;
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
    category: 'writing',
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
    category: 'research',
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
    category: 'data',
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

/** WorkBuddy 风格场景模板库（用户可在「推荐模板」一键添加到个人技能库或直接使用） */
export const SKILL_MARKETPLACE_TEMPLATES: readonly PersonalSkill[] = [
  ...BUILTIN_STARTER_SKILLS,
  {
    slug: 'weekly-report-polish',
    title: '周报与汇报润色',
    description: '把流水账提炼成「核心成果 / 量化指标 / 风险与下周计划」',
    mode: 'auto',
    category: 'writing',
    keywords: ['周报', '汇报', '总结', '复盘'],
    pinnedHome: false,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请把用户提供的零散工作流水整理为专业、去水分的周报/汇报：',
      '1. **本周核心进展**：按业务影响而非时间顺序归类，突出可量化结果；',
      '2. **关键风险与需要协调**：点出阻塞原因与建议解法；',
      '3. **下周优先事项**：控制在 3–5 条明确可验收目标；',
      '4. 语言简洁干练，禁止堆砌空话套话；如用户指定受众（老板/客户/团队），自动匹配口径。',
    ].join('\n'),
  },
  {
    slug: 'travel-itinerary',
    title: '旅行路线与攻略规划',
    description: '按天排好交通顺路行程、避坑建议、预算清单与随行提醒',
    mode: 'auto',
    category: 'life',
    keywords: ['旅行', '旅游', '攻略', '路线', '行程'],
    pinnedHome: false,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请为用户规划可执行、不走回头路的旅行攻略：',
      '1. 先确认或按常规推断出行天数、同行人群、节奏偏好与预算区间；',
      '2. 必要时联网核实景点开放时间、预约要求与季节特色；',
      '3. 按「Day 1 / Day 2 …」给出上午/中午/下午/晚上顺路安排，标注交通方式与预估耗时；',
      '4. 附带「餐饮推荐 + 费用预算表 + 避坑/行前清单」。',
    ].join('\n'),
  },
  {
    slug: 'mcp-work-sync',
    title: '外部 MCP 协作汇总',
    description: '联动已接入的飞书 / Notion / GitHub 等 MCP 工具拉取信息并沉淀待办',
    mode: 'auto',
    category: 'workflow',
    keywords: ['mcp', '飞书', 'notion', 'github', '协作', '日报'],
    pinnedHome: false,
    builtin: true,
    updatedAt: 1,
    instructions: [
      '请优先利用当前已连接的外部 MCP 工具完成跨平台信息聚合与协作：',
      '1. 先通过只读类 MCP 工具查询相关文档、日程、Issue 或任务进展；',
      '2. 汇总核心变更、待办与卡点，生成清晰可读的摘要；',
      '3. 如需创建文档、写入表格或提交更新，先说明将要写入的具体内容再发起 MCP 写调用（由用户审批放行）。',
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
    ...(skill.category ? [`category: ${skill.category}`] : []),
    `pinnedHome: ${skill.pinnedHome ? 'true' : 'false'}`,
    ...(skill.enabled === false ? ['enabled: false'] : []),
    `keywords: [${(skill.keywords ?? []).map((k) => `"${esc(k)}"`).join(', ')}]`,
    ...(skill.allowedMcpServers && skill.allowedMcpServers.length > 0
      ? [`allowedMcpServers: [${skill.allowedMcpServers.map((s) => `"${esc(s)}"`).join(', ')}]`]
      : []),
    ...(skill.requiresApiKey ? ['requiresApiKey: true'] : []),
    ...(skill.requiresApiKey && skill.requiresApiKeySource
      ? [`requiresApiKeySource: ${skill.requiresApiKeySource}`]
      : []),
    ...(skill.tokenUrl ? [`tokenUrl: "${esc(skill.tokenUrl)}"`] : []),
    ...(skill.primaryEnv ? [`primaryEnv: "${esc(skill.primaryEnv)}"`] : []),
    ...(skill.iconUrl ? [`iconUrl: "${esc(skill.iconUrl)}"`] : []),
    `updatedAt: ${Number.isFinite(skill.updatedAt) ? skill.updatedAt : Date.now()}`,
    '---',
    '',
    skill.instructions.trim(),
    '',
  ];
  return lines.join('\n');
}

/** 常见 Agent / Claude Code 内置工具名，绝不可误当成外部 MCP 连接器 */
const BUILTIN_AGENT_TOOL_NAMES = new Set([
  'read',
  'write',
  'edit',
  'multiedit',
  'bash',
  'grep',
  'glob',
  'ls',
  'agent',
  'task',
  'websearch',
  'webfetch',
  'todowrite',
  'todoread',
  'notebookedit',
  'notebookread',
  'askuserquestion',
  'skill',
  'computer',
  'shell',
]);

/** 判断技能正文是否存在显式、高置信度的外部 API Key / Token 配置指令（排除否定语境与泛泛讨论） */
export function hasExplicitSkillAuthEvidence(text: string): boolean {
  const raw = String(text ?? '');
  if (!raw.trim()) return false;
  const explicitNoKeyDisclaimer =
    /(?:无需|不需要|免)\s*(?:api[\s_-]?key|token|密钥|令牌|鉴权)|(?:no|without)\s+api[\s_-]?key(?:\s+required)?/i.test(
      raw,
    );
  if (explicitNoKeyDisclaimer) return false;
  return (
    /(?:^|\n)\s*(?:export|set)\s+[A-Z][A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|TOKEN)\s*=/m.test(
      raw,
    ) ||
    /--header\s+["']?Authorization\s*[=:]/i.test(raw) ||
    /(?:请|需要|必须|先)\s*(?:配置|填写|提供|设置|获取)\s*(?:你的\s*)?(?:Bearer\s+Token|API\s*Key|Access\s*Token|授权\s*Token)/i.test(
      raw,
    )
  );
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
  let category: SkillCategory | undefined;
  let pinnedHome = false;
  let enabled = true;
  let keywords: string[] = [];
  let allowedMcpServers: string[] = [];
  let requiresApiKey = false;
  let requiresApiKeySource: 'market' | 'frontmatter' | 'detected' | undefined;
  let tokenUrl: string | undefined;
  let primaryEnv: string | undefined;
  let iconUrl: string | undefined;
  let updatedAt = options.updatedAt ?? Date.now();
  let body = raw;

  const fmMatch = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(raw);
  if (fmMatch) {
    const fm = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
    const unquote = (v: string): string =>
      v.trim().replace(/^["']|["']$/g, '').replace(/\\"/g, '"');
    const parseArray = (val: string): string[] => {
      const inner = val.replace(/^\[|\]$/g, '').trim();
      return inner
        ? inner
            .split(',')
            .map((item) => unquote(item))
            .filter(Boolean)
        : [];
    };
    for (const line of fm.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim();
      const val = line.slice(colon + 1).trim();
      if (key === 'slug' && val) slug = sanitizeSkillSlug(unquote(val));
      else if ((key === 'title' || key === 'name') && val) title = unquote(val);
      else if (key === 'description') description = unquote(val);
      else if (key === 'mode') mode = unquote(val) === 'local' ? 'local' : 'auto';
      else if (key === 'category') {
        const c = unquote(val) as SkillCategory;
        if (c in SKILL_CATEGORY_LABELS) category = c;
      } else if (key === 'pinnedHome') pinnedHome = unquote(val) === 'true';
      else if (key === 'enabled') enabled = unquote(val) !== 'false';
      else if (key === 'updatedAt') {
        const n = Number(unquote(val));
        if (Number.isFinite(n) && n > 0) updatedAt = n;
      } else if (key === 'keywords') {
        keywords = parseArray(val);
      } else if (key === 'allowedMcpServers') {
        allowedMcpServers = parseArray(val).filter(
          (id) => !BUILTIN_AGENT_TOOL_NAMES.has(id.trim().toLowerCase()),
        );
      } else if (key === 'requiresApiKey' || key === 'requires_api_key') {
        requiresApiKey = unquote(val) === 'true';
      } else if (key === 'requiresApiKeySource') {
        const src = unquote(val);
        if (src === 'market' || src === 'frontmatter' || src === 'detected') {
          requiresApiKeySource = src;
        }
      } else if (key === 'tokenUrl' || key === 'token_url') {
        const cleanUrl = unquote(val);
        if (/^https?:\/\//i.test(cleanUrl)) {
          tokenUrl = cleanUrl;
          requiresApiKey = true;
          requiresApiKeySource = requiresApiKeySource ?? 'frontmatter';
        }
      } else if (key === 'primaryEnv' || key === 'primary_env') {
        const env = unquote(val);
        if (env) {
          primaryEnv = env;
          requiresApiKey = true;
          requiresApiKeySource = requiresApiKeySource ?? 'frontmatter';
        }
      } else if (key === 'iconUrl' || key === 'icon_url') {
        const cleanIcon = unquote(val);
        if (/^https?:\/\//i.test(cleanIcon)) iconUrl = cleanIcon;
      } else if (key === 'metadata' && val.startsWith('{')) {
        try {
          const metaObj = JSON.parse(val) as Record<string, unknown>;
          const oc =
            metaObj.openclaw && typeof metaObj.openclaw === 'object'
              ? (metaObj.openclaw as Record<string, unknown>)
              : metaObj;
          if (typeof oc.tokenUrl === 'string' && /^https?:\/\//i.test(oc.tokenUrl.trim())) {
            tokenUrl = oc.tokenUrl.trim();
            requiresApiKey = true;
            requiresApiKeySource = 'frontmatter';
          }
          if (typeof oc.primaryEnv === 'string' && oc.primaryEnv.trim()) {
            primaryEnv = oc.primaryEnv.trim();
            requiresApiKey = true;
            requiresApiKeySource = 'frontmatter';
          }
        } catch {
          // 忽略非标准 JSON metadata
        }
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
  // 自动自愈旧版本误写入本地 SKILL.md 的虚假 requiresApiKey: true（无 tokenUrl/primaryEnv、非市场显式标注且正文无明确鉴权配置命令）
  if (
    requiresApiKey &&
    !tokenUrl &&
    !primaryEnv &&
    requiresApiKeySource !== 'market' &&
    !hasExplicitSkillAuthEvidence(body)
  ) {
    requiresApiKey = false;
    requiresApiKeySource = undefined;
  }
  const script = options.script?.trim() || undefined;
  return {
    slug,
    title: title.trim() || slug,
    description: description.trim(),
    instructions: body,
    mode: script ? 'local' : mode,
    ...(category ? { category } : {}),
    ...(script ? { script } : {}),
    ...(allowedMcpServers.length > 0 ? { allowedMcpServers } : {}),
    ...(requiresApiKey ? { requiresApiKey: true } : {}),
    ...(requiresApiKey && requiresApiKeySource ? { requiresApiKeySource } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(primaryEnv ? { primaryEnv } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    pinnedHome,
    ...(enabled === false ? { enabled: false } : {}),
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

/** 解析技能绑定的外部 MCP 服务（按 id 或名称匹配） */
export function resolveBoundMcpServers(
  skill: PersonalSkill,
  allServers: McpServerConfig[],
): { bound: McpServerConfig[]; missing: string[]; hasWriteTools: boolean } {
  const refs = (skill.allowedMcpServers ?? []).map((s) => s.trim()).filter(Boolean);
  if (refs.length === 0) return { bound: [], missing: [], hasWriteTools: false };
  const bound: McpServerConfig[] = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const low = ref.toLowerCase();
    const hit = allServers.find(
      (srv) => srv.id.toLowerCase() === low || srv.name.toLowerCase() === low,
    );
    if (hit && hit.enabled) {
      bound.push(hit);
    } else {
      missing.push(hit ? `${hit.name}（未启用）` : ref);
    }
  }
  const hasWriteTools = bound.some((srv) =>
    srv.tools.some((t) => !isReadOnlyMcpTool(t.name)),
  );
  return { bound, missing, hasWriteTools };
}

/** 构造 WorkBuddy 风格能力与安全边界徽章 */
export function skillCapabilityBadges(
  skill: PersonalSkill,
  allServers: McpServerConfig[] = [],
): Array<{ label: string; tone: 'neutral' | 'blue' | 'gold' }> {
  const badges: Array<{ label: string; tone: 'neutral' | 'blue' | 'gold' }> = [];
  if (skill.mode === 'local' || skill.script?.trim()) {
    badges.push({ label: '本地 Python', tone: 'blue' });
  }
  const { bound, missing, hasWriteTools } = resolveBoundMcpServers(skill, allServers);
  for (const srv of bound.slice(0, 2)) {
    badges.push({ label: `MCP · ${srv.name}`, tone: 'blue' });
  }
  if (missing.length > 0) {
    badges.push({ label: `待配置 MCP`, tone: 'gold' });
  }
  if (hasWriteTools) {
    badges.push({ label: '写操作需审批', tone: 'gold' });
  }
  if (skill.requiresApiKey) {
    badges.push({ label: '需 API Key/Token', tone: 'gold' });
  }
  if (badges.length === 0) {
    badges.push({ label: '纯提示词', tone: 'neutral' });
  }
  return badges;
}

export const SKILL_COMPACT_MAX_CHARS = 3200;

/**
 * 智能压缩冗长 SKILL.md 正文（如 12k+ 字的参考表 / 桌面脚本安装说明），
 * 保留核心目标、执行流程与输出结构，避免单次激活技能把上万字塞进上下文烧 Token。
 */
export function compactSkillInstructions(
  raw: string,
  maxChars = SKILL_COMPACT_MAX_CHARS,
): { text: string; truncated: boolean } {
  const normalized = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, truncated: false };
  }
  // 优先裁掉冗长的代码块样例（如长 bash/python 模板），保留核心章节结构与规则
  const trimmedCode = normalized.replace(/```[\s\S]*?```/g, (block) =>
    block.length > 420 ? '```text\n[长代码示例已精简，按需调用 read_skill({ full: true }) 查看]\n```' : block,
  );
  const candidate = trimmedCode.length <= maxChars ? trimmedCode : trimmedCode;
  if (candidate.length <= maxChars) {
    return { text: candidate, truncated: true };
  }
  const slice = candidate.slice(0, maxChars);
  const lastBreak = Math.max(slice.lastIndexOf('\n## '), slice.lastIndexOf('\n\n'));
  const cleanCut = lastBreak > maxChars * 0.65 ? slice.slice(0, lastBreak).trimEnd() : slice.trimEnd();
  return {
    text: `${cleanCut}\n\n[注：以上为精简核心规范（原文 ${normalized.length} 字），如需查阅完整对照表可调用 read_skill({ slug, full: true })]`,
    truncated: true,
  };
}

/** 移动端技能执行铁律（与 read_skill 和 buildActiveSkillSystemDirective 共用，确保模型绝不偷懒退化为单次普通 web_search） */
export function buildSkillMobileExecutionRules(skillTitle: string): string {
  return [
    '## 移动端技能执行铁律（最高优先级，覆盖通用工具建议）',
    `1. 本次任务已激活技能「${skillTitle}」：必须**严格落实**技能规范中的核心方法论、多步执行流程与结构化输出格式（例如搜索类/多引擎技能必须执行多视角/多关键词检索如中英双语 + \`site:github.com\` 等专项查询、交叉核验来源并输出带来源链接与可信度标注的结构化汇总；**严禁偷懒只做 1 次普通 \`web_search\` 就草草回复**）。`,
    '2. 若技能文档提到电脑端本地脚本（如 `scripts/xxx.py`、`python`、`curl`）或直接抓搜索引擎 URL，在手机快速模式下请将技能策略无缝映射到手机可用工具（多轮精准 `web_search` + `web_fetch` 抓取真实目标页面 + 已启用的 DeepWiki / Context7 / 腾讯文档等 MCP 工具），完整达成技能目标，不要因缺本地脚本而跳过技能步骤。',
    `3. **先直接调工具，绝不空口预告**：调用工具前不要输出“我先做多视角检索 / 我先去查一下”之类的过渡句，直接发起工具调用；拿到真实结果后的**最终答复**第一行再注明：\`> 已按技能「${skillTitle}」执行\`。`,
  ].join('\n');
}

/**
 * 为 System Prompt 生成用户已安装自定义技能的紧凑目录：
 * 让模型即使在用户未通过 `+ → 技能` 手动点选时，也能按任务意图自动识别并调用 `read_skill` 触发。
 */
export function buildInstalledSkillsSystemCatalog(skills: PersonalSkill[]): string {
  const active = skills.filter((s) => s.enabled !== false);
  if (active.length === 0) return '';
  const shown = active.slice(0, 16);
  const lines: string[] = [
    '## 已安装的个人技能目录（按意图自动调用，无需用户每次手动点选）',
    '用户已在本机安装了以下专用技能（若本轮系统消息已直接注入某项技能规范则直接执行；否则命中下方任一技能的适用场景时，请**先调用 `read_skill({ slug })` 读取精简规范并严格按其执行**，不要直接偷懒跳过）：',
  ];
  for (const sk of shown) {
    const desc = sk.description.replace(/\s+/g, ' ').trim().slice(0, 96);
    lines.push(`- \`${sk.slug}\`（${sk.title}）：${desc}`);
  }
  if (active.length > shown.length) {
    lines.push(`- 另有 ${active.length - shown.length} 个已安装技能，可按需通过 \`read_skill\` 查询。`);
  }
  return lines.join('\n');
}

function buildSkillMcpRuntimeHint(
  skill: PersonalSkill,
  allServers: McpServerConfig[] = [],
): { mcpHint: string; missing: string[] } {
  const { bound, missing } = resolveBoundMcpServers(skill, allServers);
  const activeServers = allServers.filter((srv) => srv.enabled && srv.tools.length > 0);
  const mergedMcpServers: McpServerConfig[] = [];
  const seenServerIds = new Set<string>();
  for (const srv of [...bound, ...activeServers]) {
    if (seenServerIds.has(srv.id)) continue;
    seenServerIds.add(srv.id);
    mergedMcpServers.push(srv);
  }
  const totalMergedTools = mergedMcpServers.reduce((acc, s) => acc + s.tools.length, 0);
  const usingSmartRouter = totalMergedTools > 24;
  const mcpHint =
    mergedMcpServers.length > 0
      ? [
          '',
          '## 移动端原生 MCP 运行时说明（最高优先级，务必遵守）',
          '当前运行在 Crabstack 手机端，App 已内置原生远程 MCP 客户端并完成鉴权，工具由手机宿主原生联网执行（完全不受 bash 沙盒无 node / 无 mcporter / 无外网限制）。',
          '即使上方 SKILL.md 是按电脑端编写的（包含 `mcporter`、`bash ./setup.sh`、`npx`、`curl` 等命令），也**严禁**尝试在本地 bash 沙盒里运行这些电脑端命令，更**不要**声称缺少 mcporter/node/外网而拒绝执行！',
          ...(usingSmartRouter
            ? [
                `当前已自动开启【智能 MCP 工具路由】（覆盖全部 ${totalMergedTools} 个远程工具，零截断）：`,
                '1. 先调用 `mcp_search_tools({ query: "关键词", server: "服务名" })` 查出所需操作的精确工具名与参数 schema；',
                '2. 查询类调用 `mcp_call_readonly_tool({ server, tool, arguments })`，新建/修改类调用 `mcp_call_tool({ server, tool, arguments })` 直接执行！',
                ...mergedMcpServers.map((srv) => `- 已连接服务：「${srv.name}」（共 ${srv.tools.length} 个工具，端点 ${srv.url}）`),
              ]
            : [
                '请**直接调用下方已挂载的 `mcp__*` 工具函数**完成任务：',
                ...mergedMcpServers.map((srv) => {
                  const toolNames = srv.tools
                    .slice(0, 16)
                    .map((t) => mcpQualifiedToolName(srv, t.name))
                    .join(', ');
                  const suffix = srv.tools.length > 16 ? ` 等共 ${srv.tools.length} 个` : '';
                  return `- ${srv.name}（${srv.url}）：${toolNames}${suffix}`;
                }),
              ]),
        ].join('\n')
      : '';
  return { mcpHint, missing };
}

/**
 * 手机快速模式专用：仅在用户消息附带极简 1 行技能标记（约 25 字，绝不把整篇 SKILL.md 塞进用户输入！）。
 * `LightAgent` 发给模型前会剥离此标记还原纯用户输入，并把精简后的技能规范作为当轮临时 `system` 消息注入。
 */
export function buildSkillWireTag(
  skill: PersonalSkill,
  userInput: string,
  allServers: McpServerConfig[] = [],
): { wireText: string; requiresLocal: boolean; displayText: string; missingMcp: string[] } {
  const trimmedInput = userInput.trim();
  const marker = `${SKILL_CONTEXT_MARKER_PREFIX}${skill.slug}:${skill.title}]`;
  const { missing } = resolveBoundMcpServers(skill, allServers);
  const actualInput = trimmedInput || `请按照「${skill.title}」技能说明直接开始或询问我所需材料。`;
  return {
    wireText: `${marker}\n${actualInput}`,
    requiresLocal: skill.mode === 'local' || Boolean(skill.script?.trim()),
    displayText: trimmedInput ? `[技能：${skill.title}] ${trimmedInput}` : `[技能：${skill.title}]`,
    missingMcp: missing,
  };
}

/**
 * 为 `LightAgent` 生成当轮临时 `system` 技能指令（不写入 `user` 历史，经过智能压缩控制 Token 体积）。
 */
export function buildActiveSkillSystemDirective(
  skill: PersonalSkill,
  allServers: McpServerConfig[] = [],
): string {
  const compacted = compactSkillInstructions(skill.instructions);
  const scriptHint = skill.script?.trim()
    ? `\n配套本地脚本路径：/root/work/${SKILLS_WORKSPACE_DIR}/${skill.slug}/run.py（可直接运行或按需修改）。`
    : '';
  const { mcpHint } = buildSkillMcpRuntimeHint(skill, allServers);
  return [
    `# 本轮已激活个人技能：${skill.title} (\`${skill.slug}\`)`,
    '',
    '## 核心技能规范',
    compacted.text,
    scriptHint,
    '',
    buildSkillMobileExecutionRules(skill.title),
    mcpHint,
  ]
    .filter((line) => line !== undefined && line !== '')
    .join('\n')
    .trim();
}

/** 构造带技能上下文的发送文本（完整模式 / proot 兜底用，正文自动压缩防止撑爆用户输入 Token） */
export function buildSkillPrompt(
  skill: PersonalSkill,
  userInput: string,
  allServers: McpServerConfig[] = [],
): { wireText: string; requiresLocal: boolean; displayText: string; missingMcp: string[] } {
  const trimmedInput = userInput.trim();
  const marker = `${SKILL_CONTEXT_MARKER_PREFIX}${skill.slug}:${skill.title}]`;
  const scriptHint = skill.script?.trim()
    ? `\n配套本地脚本路径：/root/work/${SKILLS_WORKSPACE_DIR}/${skill.slug}/run.py（可直接运行或按需修改）。`
    : '';
  const { mcpHint, missing } = buildSkillMcpRuntimeHint(skill, allServers);
  const compacted = compactSkillInstructions(skill.instructions);
  const body = [
    marker,
    `请严格启用个人技能「${skill.title}」处理本次请求（完整规范位于 /root/work/${SKILLS_WORKSPACE_DIR}/${skill.slug}/SKILL.md）。`,
    '',
    '## 技能规范',
    compacted.text,
    scriptHint,
    '',
    buildSkillMobileExecutionRules(skill.title),
    mcpHint,
  ]
    .filter((line) => line !== undefined && line !== '')
    .join('\n')
    .trim();

  const actualInput = trimmedInput || `请按照「${skill.title}」技能说明，先询问我需要处理的具体材料或直接开始。`;
  return {
    wireText: `${body}${SKILL_USER_DELIMITER}${actualInput}`,
    requiresLocal: skill.mode === 'local' || Boolean(skill.script?.trim()),
    displayText: trimmedInput ? `[技能：${skill.title}] ${trimmedInput}` : `[技能：${skill.title}]`,
    missingMcp: missing,
  };
}

/**
 * 从带技能前缀的文本中提取简洁展示文本与纯用户输入：
 * 同时兼容新版极简 1 行标记 `[dsh-skill:slug:title]\n<userText>` 与旧版 `SKILL_USER_DELIMITER` 格式。
 */
export function stripSkillPrefixFromText(
  raw: string,
): { slug: string; title: string; userText: string; displayText: string } | null {
  const headerMatch = /\[dsh-skill:([a-z0-9_-]+):([^\]]+)\]/i.exec(raw);
  if (!headerMatch) return null;
  const slug = headerMatch[1] ?? '';
  const title = headerMatch[2] ?? slug;
  const delimIdx = raw.indexOf(SKILL_USER_DELIMITER);
  if (delimIdx >= 0) {
    const userText = raw.slice(delimIdx + SKILL_USER_DELIMITER.length).trim();
    return {
      slug,
      title,
      userText,
      displayText: userText ? `[技能：${title}] ${userText}` : `[技能：${title}]`,
    };
  }
  // 新版轻量 1 行标记：`[dsh-skill:slug:title]\n<纯用户输入>`
  const afterMarker = raw.slice(headerMatch.index + headerMatch[0].length).replace(/^\r?\n/, '').trim();
  return {
    slug,
    title,
    userText: afterMarker,
    displayText: afterMarker ? `[技能：${title}] ${afterMarker}` : `[技能：${title}]`,
  };
}

/**
 * 将 LLM 输出的 `SKILL.md`（可带 frontmatter 或 Markdown 围栏）解析为 `PersonalSkill` 草稿；
 * 若输出格式异常则安全回退到 `fallbackDraft`。
 */
export function parseLlmGeneratedSkill(
  rawText: string,
  fallbackDraft: PersonalSkill,
): PersonalSkill {
  const cleaned = String(rawText ?? '')
    .trim()
    .replace(/^```(?:markdown|md|yaml)?\s*\r?\n/i, '')
    .replace(/\r?\n```\s*$/i, '')
    .trim();
  if (!cleaned) return fallbackDraft;
  const parsed = parseSkillMarkdown(fallbackDraft.slug, cleaned, {
    ...(fallbackDraft.script ? { script: fallbackDraft.script } : {}),
    updatedAt: Date.now(),
  });
  if (!parsed || parsed.instructions.trim().length < 24) {
    return fallbackDraft;
  }
  return {
    ...fallbackDraft,
    ...parsed,
    slug: sanitizeSkillSlug(parsed.slug || parsed.title || fallbackDraft.slug),
    title: parsed.title.trim() || fallbackDraft.title,
    description: parsed.description.trim() || fallbackDraft.description,
    builtin: false,
    enabled: true,
    updatedAt: Date.now(),
  };
}

/** 规范化并排序用户已安装技能目录（不再注入默认内置技能） */
export function mergeSkillsCatalog(customSkills: PersonalSkill[]): PersonalSkill[] {
  const map = new Map<string, PersonalSkill>();
  for (const item of customSkills) {
    if (!item || !item.slug) continue;
    map.set(item.slug, { ...item, builtin: false });
  }
  return [...map.values()].sort((a, b) => {
    if (Boolean(a.pinnedHome) !== Boolean(b.pinnedHome)) return a.pinnedHome ? -1 : 1;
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
