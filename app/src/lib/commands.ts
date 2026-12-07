/**
 * `/` 命令面板的注册表（纯函数）。
 *
 * 参考 DSH 的命令面板：命令、标题、一句说明；客户端动作优先，
 * 需要宿主能力的再走 store。技能/插件最后做，所以 /skill 先标 disabled。
 */
export type CommandId = 'plan' | 'local' | 'compact' | 'model' | 'permission' | 'export' | 'skill';

export interface CommandDef {
  id: CommandId;
  /** 不带前导 / */
  name: string;
  title: string;
  description: string;
  /** 额外搜索词 */
  keywords?: string[];
  disabled?: boolean;
  /** 禁用原因/后续说明 */
  hint?: string;
  /** 是否可在首页（无会话上下文时）直接触发 */
  homeSupported?: boolean;
}

export const COMMANDS: CommandDef[] = [
  {
    id: 'plan',
    name: 'plan',
    title: '计划模式',
    description: '只出计划，不执行工具；确认后再开始',
    keywords: ['计划', 'planmode'],
    homeSupported: true,
  },
  {
    id: 'local',
    name: 'local',
    title: '本地运行环境',
    description: '启用或退出本地 Linux/Python 运行环境（不自动执行）',
    keywords: ['本地', '环境', '终端', 'python', '完整', 'local'],
    homeSupported: true,
  },
  {
    id: 'compact',
    name: 'compact',
    title: '压缩上下文',
    description: '把较早对话压成摘要，减少下一轮上下文',
    keywords: ['压缩', '摘要', 'compact'],
    homeSupported: false,
  },
  {
    id: 'model',
    name: 'model',
    title: '切换模型',
    description: '打开模型选择面板',
    keywords: ['模型', 'model'],
    homeSupported: true,
  },
  {
    id: 'permission',
    name: 'permission',
    title: '切换权限',
    description: '切换会话的工作权限预设',
    keywords: ['权限', 'permission'],
    homeSupported: true,
  },
  {
    id: 'export',
    name: 'export',
    title: '导出当前对话',
    description: '分享 Markdown 文本，或导出含会话 JSON 的 ZIP 包',
    keywords: ['导出', '分享', 'export'],
    homeSupported: false,
  },
  {
    id: 'skill',
    name: 'skill',
    title: '技能 / 插件',
    description: '技能市场最后做，本次先占位',
    keywords: ['技能', '插件', 'skill'],
    disabled: true,
    hint: '技能/插件在最后阶段实现',
    homeSupported: false,
  },
];

export function matchCommands(query: string): CommandDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return COMMANDS;
  return COMMANDS.filter((command) => {
    const haystack = [
      command.name,
      command.title,
      command.description,
      ...(command.keywords ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** 面板里禁用的项（/skill）永远不执行；没有可执行项时返回 undefined */
export function firstExecutableCommand(commands: CommandDef[]): CommandDef | undefined {
  return commands.find((command) => !command.disabled);
}

export const UNKNOWN_COMMAND_HINT = '未知命令。输入 / 查看可用命令。';

/** 中文输入法常把半角 / 打成全角 ／；命令面板两种都认 */
export function normalizeCommandSlash(text: string): string {
  return text.replace(/／/g, '/');
}

/** 草稿是不是“命令意图”（含全角斜杠）；首页拦截和会话页分流共用 */
export function looksLikeCommand(text: string): boolean {
  return normalizeCommandSlash(text).trimStart().startsWith('/');
}

/**
 * 首页没有会话上下文，命令一律不执行。
 * HomeScreen 和测试共用这一条文案，避免两边各写一份。
 */
export const HOME_COMMAND_HINT = '命令只能在会话页使用：先新建或打开一个会话，再输入 /。';

/** 首页草稿是不是命令；是则返回给用户看的原因 */
export function homeCommandMessage(draft: string): string | null {
  return looksLikeCommand(draft) ? HOME_COMMAND_HINT : null;
}

export interface ParsedCommand {
  command: CommandDef;
  args: string;
  raw: string;
}

/** 只认整段以 /name 开头；`/` 后允许中文/字母/数字/-/_ */
export function parseSlashCommand(text: string): ParsedCommand | null {
  const match = /^\s*\/([a-zA-Z][\w-]*)(?:\s+([\s\S]*))?$/u.exec(normalizeCommandSlash(text));
  if (!match) return null;
  const name = (match[1] ?? '').toLowerCase();
  const command = COMMANDS.find((item) => item.name === name || item.id === name);
  if (!command) return null;
  return { command, args: (match[2] ?? '').trim(), raw: text.trim() };
}

/** 输入框是否应该打开命令面板：以 / 开头且还没换行 */
export function commandQueryForDraft(draft: string): string | null {
  const normalized = normalizeCommandSlash(draft);
  if (!normalized.startsWith('/')) return null;
  if (normalized.includes('\n')) return null;
  return normalized.slice(1);
}
