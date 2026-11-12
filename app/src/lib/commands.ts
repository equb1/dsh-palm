/**
 * `/` 命令面板的注册表（纯函数）。
 *
 * 参考 DSH 的命令面板：命令、标题、一句说明；客户端动作优先，
 * 需要宿主能力的再走 store。技能/插件最后做，所以 /skill 先标 disabled。
 */
export type CommandId = 'plan' | 'compact' | 'model' | 'permission' | 'export' | 'skill';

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
}

export const COMMANDS: CommandDef[] = [
  {
    id: 'plan',
    name: 'plan',
    title: '计划模式',
    description: '只出计划，不执行工具；确认后再开始',
    keywords: ['计划', 'planmode'],
  },
  {
    id: 'compact',
    name: 'compact',
    title: '压缩上下文',
    description: '把较早对话压成摘要，减少下一轮上下文',
    keywords: ['压缩', '摘要', 'compact'],
  },
  {
    id: 'model',
    name: 'model',
    title: '切换模型',
    description: '打开模型选择面板',
    keywords: ['模型', 'model'],
  },
  {
    id: 'permission',
    name: 'permission',
    title: '切换权限',
    description: '切换会话的工作权限预设',
    keywords: ['权限', 'permission'],
  },
  {
    id: 'export',
    name: 'export',
    title: '导出本轮对话',
    description: '把当前会话导出为文本并打开系统分享',
    keywords: ['导出', '分享', 'export'],
  },
  {
    id: 'skill',
    name: 'skill',
    title: '技能 / 插件',
    description: '技能市场最后做，本次先占位',
    keywords: ['技能', '插件', 'skill'],
    disabled: true,
    hint: '技能/插件在最后阶段实现',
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

export interface ParsedCommand {
  command: CommandDef;
  args: string;
  raw: string;
}

/** 只认整段以 /name 开头；`/` 后允许中文/字母/数字/-/_ */
export function parseSlashCommand(text: string): ParsedCommand | null {
  const match = /^\s*\/([a-zA-Z][\w-]*)(?:\s+([\s\S]*))?$/u.exec(text);
  if (!match) return null;
  const name = (match[1] ?? '').toLowerCase();
  const command = COMMANDS.find((item) => item.name === name || item.id === name);
  if (!command) return null;
  return { command, args: (match[2] ?? '').trim(), raw: text.trim() };
}

/** 输入框是否应该打开命令面板：以 / 开头且还没换行 */
export function commandQueryForDraft(draft: string): string | null {
  if (!draft.startsWith('/')) return null;
  if (draft.includes('\n')) return null;
  return draft.slice(1);
}
