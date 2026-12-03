/**
 * `/plan` 计划模式的权限策略（纯函数）。
 *
 * 轻引擎：`sessions.send` 的 planOnly 已经真正不暴露工具，不需要改权限。
 * 完整引擎：没有 DSH 原生 plan mode，进入时把会话切到只读权限，
 * 让工具在权限层被挡住；退出时恢复进入前的权限。
 *
 * 宿主可能没有 `read-only` 预设（老宿主/远程宿主），这时只能靠 prompt 约束，
 * 必须明确告诉用户，不能假装已经强制只读。
 */
import type { Approval, Block, PermissionOption, SessionSummary } from '../protocol';

export const PLAN_READONLY_UNAVAILABLE =
  '这个宿主没有只读权限，计划模式只能靠 prompt 约束。';

/** 无法强制只读时的横幅文案 */
export const PLAN_UNENFORCED_LABEL = '计划模式 · 只出计划（仅 prompt 约束，工具未强制禁用）';

export interface PlanModePermissionPlan {
  /** 进入计划模式要应用的权限；null = 保持当前权限 */
  apply: string | null;
  /** 进入前的权限；可能为 null（宿主没报） */
  previous: string | null;
  /** 退出计划模式要恢复的权限；null = 不调用 setPermission */
  restore: string | null;
  /** 只读权限是否真的生效 */
  enforced: boolean;
  /** 无法强制只读时的提示 */
  notice: string | null;
}

/** 识别宿主可能使用的只读别名（value 优先，name 兜底中文名） */
export function isReadOnlyPermission(option: PermissionOption): boolean {
  const value = option.value.trim().toLowerCase();
  if (
    value === 'read-only' ||
    value === 'readonly' ||
    value === 'read_only' ||
    value === 'read' ||
    value === 'ro'
  ) {
    return true;
  }
  if (/(^|[-_])read([-_]|$)/.test(value)) return true;
  return /只读|仅可查看|只读模式/.test(option.name);
}

export function findReadOnlyPermission(
  permissions: PermissionOption[],
): PermissionOption | undefined {
  return permissions.find(isReadOnlyPermission);
}

/**
 * 退出计划模式时恢复什么：
 * 1. 优先恢复进入前的权限；
 * 2. 宿主没报过权限时，退到 workspace-write（而不是危险的全权限）；
 * 3. 一个可写权限都没有就返回 null，保持现状并让调用方提示。
 */
export function resolveRestorePermission(
  permissions: PermissionOption[],
  previous: string | null | undefined,
): string | null {
  const before = previous?.trim();
  if (before) return before;
  const workspaceWrite = permissions.find((option) => option.value === 'workspace-write');
  if (workspaceWrite) return workspaceWrite.value;
  const safe = permissions.find(
    (option) => !isReadOnlyPermission(option) && option.value !== 'danger-full-access',
  );
  if (safe) return safe.value;
  return permissions.find((option) => !isReadOnlyPermission(option))?.value ?? null;
}

/**
 * 按引擎决定是否改权限：
 * - 轻引擎：planOnly 已经真正不暴露工具，返回空计划（不调用 setPermission）；
 * - 完整引擎 / 远程：切只读，退出时恢复。
 */
export function resolvePlanModePermissionForEngine(
  engineKind: 'light' | 'proot' | 'remote' | null,
  permissions: PermissionOption[],
  current: string | null | undefined,
): PlanModePermissionPlan {
  if (engineKind === 'light') {
    return {
      apply: null,
      previous: current?.trim() || null,
      restore: null,
      enforced: true,
      notice: null,
    };
  }
  return resolvePlanModePermission(permissions, current);
}

export function resolvePlanModePermission(
  permissions: PermissionOption[],
  current: string | null | undefined,
): PlanModePermissionPlan {
  const previous = current?.trim() || null;
  const readOnly = findReadOnlyPermission(permissions);
  return {
    apply: readOnly?.value ?? null,
    previous,
    restore: resolveRestorePermission(permissions, previous),
    enforced: Boolean(readOnly),
    notice: readOnly ? null : PLAN_READONLY_UNAVAILABLE,
  };
}

export const PLAN_PROMPT_INSTRUCTION =
  '【计划模式】这一轮只输出结构化计划或评估清单，不要调用任何工具，也不要假装已经执行。若用户要求影响评估、测试或回滚清单等纯分析交付物，直接输出完整清单即可。';

export const PLAN_REVISE_INSTRUCTION =
  '【计划模式 · 修订】用户正在补充或修改前文计划（非执行指令）。请整合最新意见输出更新后的完整计划或评估清单，仍不要动手执行。';

export const PLAN_LEGACY_EXECUTE_PROMPT = '请按上述计划开始执行。';

export const PLAN_EXECUTE_PROMPT =
  '【已批准最终计划】请立即按最新一版计划调用工具落实，禁止再输出或重述新计划。全部完成并验证后，请在最终回复中按「变更内容 / 验证结果 / 注意事项」给出简明执行总结。';

export const PLAN_EXECUTE_SYSTEM_HINT =
  '【执行阶段】用户已批准最终执行计划。如果前文有多轮修改意见或历史草稿，请严格仅以最新一版计划为准，立即调用需要的工具逐步落实，严禁再输出新版计划或再次请求执行确认；完成后在末尾简明汇报改动、验证结果与注意事项。';

export function isPlanExecutionPromptText(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return false;
  return (
    trimmed.startsWith(PLAN_EXECUTE_PROMPT) ||
    trimmed.startsWith('【已批准最终计划】') ||
    trimmed.startsWith(PLAN_LEGACY_EXECUTE_PROMPT)
  );
}

/**
 * 识别用户在计划待确认阶段输入的「明确执行口令」（高精准、防误触）：
 * 仅匹配明确要求立即执行方案的短指令，绝不把「可以 / 好 / 你考量考量 / 把回滚补进去」误判为执行。
 */
const EXPLICIT_PLAN_EXECUTION_RE =
  /^(?:批准并开始执行|批准并执行|批准执行|同意并执行|按(?:上述|最新|这个|该)?(?:计划|方案)(?:开始)?执行|开始按(?:计划|方案)执行|开始执行(?:吧|计划|方案)?|执行(?:这个|该|最新)?(?:计划|方案)|proceed(?:\s+with\s+(?:the\s+)?plan)?|approve(?:\s+and\s+execute)?)[！!。.\s]*$/i;

export function isExplicitPlanExecutionCommand(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (!trimmed || trimmed.length > 36) return false;
  return EXPLICIT_PLAN_EXECUTION_RE.test(trimmed);
}

export function buildPlanPrompt(text: string, options?: { revise?: boolean }): string {
  const prefix = options?.revise ? PLAN_REVISE_INSTRUCTION : PLAN_PROMPT_INSTRUCTION;
  const trimmed = text.trim();
  if (!trimmed) return prefix;
  if (trimmed.startsWith(PLAN_PROMPT_INSTRUCTION) || trimmed.startsWith(PLAN_REVISE_INSTRUCTION)) {
    return trimmed;
  }
  return `${prefix}\n\n${trimmed}`;
}

export function stripPlanPromptPrefix(text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith(PLAN_REVISE_INSTRUCTION)) {
    return trimmed.slice(PLAN_REVISE_INSTRUCTION.length).trimStart();
  }
  if (trimmed.startsWith(PLAN_PROMPT_INSTRUCTION)) {
    return trimmed.slice(PLAN_PROMPT_INSTRUCTION.length).trimStart();
  }
  // 兼容旧版或简短前缀
  if (trimmed.startsWith('【计划模式')) {
    const nl = trimmed.indexOf('\n');
    if (nl >= 0) return trimmed.slice(nl).trimStart();
  }
  return text;
}

const pendingPlanSessions = new Set<string>();
const recordedPlanTurns = new Set<string>();
const approvedPlanTurns = new Set<string>();
const keptPlanTurns = new Set<string>();
let pendingNextStartPlan = false;

export function markNextStartPlan(pending = true): void {
  pendingNextStartPlan = pending;
}

export function consumeNextStartPlan(): boolean {
  if (!pendingNextStartPlan) return false;
  pendingNextStartPlan = false;
  return true;
}

export function markSessionNextTurnPlan(sessionId: string | null | undefined): void {
  if (sessionId) pendingPlanSessions.add(sessionId);
}

export function consumeSessionNextTurnPlan(sessionId: string | null | undefined): boolean {
  if (!sessionId || !pendingPlanSessions.has(sessionId)) return false;
  pendingPlanSessions.delete(sessionId);
  return true;
}

export function clearSessionPlanPending(sessionId: string | null | undefined): void {
  if (sessionId) pendingPlanSessions.delete(sessionId);
}

export function recordPlanTurnId(turnId: string | null | undefined): void {
  if (turnId) recordedPlanTurns.add(turnId);
}

export function markPlanTurnApprovedId(turnId: string | null | undefined): void {
  if (turnId) {
    keptPlanTurns.delete(turnId);
    approvedPlanTurns.add(turnId);
  }
}

export function markPlanTurnKeptId(turnId: string | null | undefined): void {
  if (turnId) keptPlanTurns.add(turnId);
}

export function isPlanTurnMetaOrText(
  turn: { id: string; meta?: { plan?: boolean } },
  previousUserText?: string,
): boolean {
  if (turn.meta?.plan === true) return true;
  if (recordedPlanTurns.has(turn.id)) return true;
  const trimmed = previousUserText?.trimStart() ?? '';
  return trimmed.startsWith('【计划模式】') || trimmed.startsWith('【计划模式 · 修订】');
}

export function isPlanTurnApprovedMetaOrText(
  turn: { id: string; meta?: { planApproved?: boolean } },
  nextUserText?: string,
): boolean {
  if (turn.meta?.planApproved === true) return true;
  if (approvedPlanTurns.has(turn.id)) return true;
  return isPlanExecutionPromptText(nextUserText);
}

export function isPlanTurnKeptMeta(turn: { id: string; meta?: { planKept?: boolean } }): boolean {
  if (turn.meta?.planKept === true) return true;
  return keptPlanTurns.has(turn.id);
}

export const PLAN_KEPT_RESOLUTION_MARKER = 'plan_kept';

/** 从计划 Markdown 中提取首个 `# 标题`，用于卡片与审阅窗标题（对齐 Antigravity） */
export function extractPlanTitle(markdown: string | null | undefined): string {
  const raw = markdown ?? '';
  for (const line of raw.split('\n')) {
    const match = /^\s*#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (match?.[1]) {
      const clean = match[1].replace(/[*_`~[\]]/g, '').trim();
      if (clean.length > 0) return clean;
    }
  }
  return '实施计划';
}

export type PlanModeToolApprovalDecision = 'auto-approve' | 'auto-reject' | 'ask';

export interface PlanModeMatchingToolLike {
  name?: string;
  summary?: string;
  input?: Record<string, unknown>;
}

const READ_ONLY_TOOL_RE =
  /^(?:read(?:_?file|_?image|_?url|_?resource)?|view(?:_?file|_?file_?outline|_?code_?item)?|list(?:_?dir|_?directory|_?files|_?resources|_?agents|_?subagent_?models|_?tools)?|ls|dir|glob|grep(?:_?search)?|rg|ripgrep|find(?:_?by_?name|_?files)?|search(?:_?files|_?code|_?web)?|fs_(?:read|list|stat|search|glob|grep)|file_(?:read|search|info|stat)|stat|web_?(?:search|fetch)|fetch(?:_?url)?|session_(?:query|search|trace|event_read|event_search|event_trace)|cordis_inspect_(?:list|query)|job_(?:list|output)|terminal_(?:list|read)|schedule_(?:list|view)|team_task_(?:list|get)|working_directory|load_workspace_dependencies|inspect|get_[a-z0-9_]+|todo_?read|skill)$/i;

const WRITE_TOOL_RE =
  /^(?:write|write_?file|edit|edit_?file|str_replace(?:_?editor)?|replace_?file_?content|multi_?replace_?file_?content|patch|apply_?patch|create_?file|delete|delete_?file|remove|remove_?file|unlink|rm|mv|move|rename|mkdir|make_?dir|fs_(?:write|edit|patch|delete|remove|mkdir|move|rename)|file_(?:write|edit|delete|create)|todo_?write|save_?file|office_(?:convert|recalculate)|schedule_(?:create|edit)|team_task_(?:create|update)|create_goal|update_goal)$/i;

const SHELL_TOOL_RE =
  /^(?:bash|sh|shell|pwsh|powershell|cmd|exec|execute|run_?command|terminal|bash_?persistent|pwsh_?persistent)$/i;

const MUTATING_SHELL_VERBS = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'mkdir',
  'touch',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'dd',
  'tee',
  'truncate',
  'install',
  'mktemp',
  'shred',
  'unlink',
  'set-content',
  'add-content',
  'out-file',
  'remove-item',
  'new-item',
  'move-item',
  'copy-item',
  'rename-item',
  'clear-content',
  'del',
  'ri',
  'mi',
  'ni',
]);

const READ_ONLY_SHELL_VERBS = new Set([
  'ls',
  'll',
  'la',
  'dir',
  'tree',
  'pwd',
  'cat',
  'head',
  'tail',
  'nl',
  'less',
  'more',
  'bat',
  'tac',
  'rev',
  'find',
  'fd',
  'rg',
  'ripgrep',
  'grep',
  'egrep',
  'fgrep',
  'ag',
  'ack',
  'wc',
  'file',
  'stat',
  'readlink',
  'realpath',
  'dirname',
  'basename',
  'which',
  'where',
  'whereis',
  'type',
  'command',
  'du',
  'df',
  'uname',
  'whoami',
  'id',
  'hostname',
  'date',
  'uptime',
  'echo',
  'printf',
  'true',
  'false',
  'test',
  '[',
  'sort',
  'uniq',
  'cut',
  'tr',
  'fold',
  'fmt',
  'column',
  'paste',
  'comm',
  'diff',
  'cmp',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'cksum',
  'strings',
  'hexdump',
  'xxd',
  'od',
  'jq',
  'yq',
  'ps',
  'pgrep',
  'lsof',
  'ss',
  'netstat',
  'env',
  'printenv',
  'cd',
  'pushd',
  'popd',
  'get-childitem',
  'get-content',
  'get-item',
  'get-location',
  'select-string',
  'select-object',
  'where-object',
  'measure-object',
  'sort-object',
  'format-table',
  'format-list',
  'test-path',
  'write-host',
  'write-output',
  'gci',
  'gc',
  'sls',
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'describe',
  'shortlog',
  'blame',
  'grep',
  'cat-file',
  'reflog',
  'rev-list',
  'merge-base',
]);

const GIT_MUTATING_SUBCOMMANDS = new Set([
  'commit',
  'push',
  'pull',
  'merge',
  'rebase',
  'reset',
  'checkout',
  'switch',
  'clean',
  'cherry-pick',
  'revert',
  'stash',
  'add',
  'rm',
  'mv',
  'init',
  'clone',
  'apply',
  'am',
]);

const PKG_MUTATING_SUBCOMMANDS = new Set([
  'install',
  'i',
  'ci',
  'add',
  'remove',
  'rm',
  'uninstall',
  'update',
  'upgrade',
  'publish',
  'link',
  'init',
  'purge',
]);

const PKG_READ_ONLY_SUBCOMMANDS = new Set(['ls', 'list', 'outdated', 'view', 'info', 'why', 'show']);

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if (ch === '|' || ch === '&') {
      const next = command[i + 1];
      if ((ch === '|' && next === '|') || (ch === '&' && next === '&')) {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i += 1;
        continue;
      }
      if (ch === '|') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function stripQuotedContent(input: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function classifyShellCommandForPlanMode(command: string): PlanModeToolApprovalDecision {
  const trimmed = command.trim();
  if (!trimmed) return 'auto-approve';

  // 检测引号外的输出重定向（忽略无害的 2>/dev/null、2>&1、1>&2）
  const unquoted = stripQuotedContent(trimmed)
    .replace(/\b\d?>\s*\/dev\/null\b/g, '')
    .replace(/\b[12]>&[12]\b/g, '');
  if (/(?:^|[^\d])[12]?>>?|\&>/.test(unquoted)) {
    return 'auto-reject';
  }

  const segments = splitShellSegments(trimmed);
  if (segments.length === 0) return 'auto-approve';

  for (const seg of segments) {
    let tokens = tokenizeSegment(seg);
    // 跳过前置环境变量赋值 (e.g. LANG=C grep ...) 与 shell 控制词
    while (
      tokens.length > 0 &&
      (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]!) ||
        /^(?:if|then|else|elif|fi|for|do|done|while|until|in|!|time|env|nice|nohup)$/i.test(tokens[0]!))
    ) {
      tokens = tokens.slice(1);
    }
    if (tokens.length === 0) continue;
    const rawVerb = tokens[0]!.replace(/^.*\//, '');
    const verb = rawVerb.toLowerCase();
    const args = tokens.slice(1);

    if (MUTATING_SHELL_VERBS.has(verb)) return 'auto-reject';

    if (verb === 'sed') {
      const hasInPlace = args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place');
      if (hasInPlace) return 'auto-reject';
      continue;
    }

    if (verb === 'find') {
      if (args.some((a) => a === '-delete')) return 'auto-reject';
      continue;
    }

    if (verb === 'git') {
      // 跳过 git -C <dir> / --no-pager 等全局选项找到子命令
      let idx = 0;
      while (idx < args.length) {
        const a = args[idx]!;
        if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree') {
          idx += 2;
          continue;
        }
        if (a.startsWith('-')) {
          idx += 1;
          continue;
        }
        break;
      }
      const sub = (args[idx] ?? '').toLowerCase();
      const subArgs = args.slice(idx + 1);
      if (GIT_MUTATING_SUBCOMMANDS.has(sub)) return 'auto-reject';
      if (sub === 'branch' && subArgs.some((a) => /^-[dDmM]|--delete|--move/.test(a))) {
        return 'auto-reject';
      }
      if (sub === 'tag' && subArgs.some((a) => a === '-d' || a === '--delete')) {
        return 'auto-reject';
      }
      if (sub === 'config' && !subArgs.some((a) => a === '--get' || a === '--list' || a === '-l')) {
        return 'auto-reject';
      }
      if (
        sub === 'remote' &&
        subArgs.length > 0 &&
        subArgs[0] !== '-v' &&
        subArgs[0] !== 'show' &&
        subArgs[0] !== 'get-url'
      ) {
        return 'auto-reject';
      }
      continue;
    }

    if (verb === 'npm' || verb === 'pnpm' || verb === 'yarn' || verb === 'bun' || verb === 'pip' || verb === 'pip3') {
      const sub = (args[0] ?? '').toLowerCase();
      if (PKG_MUTATING_SUBCOMMANDS.has(sub)) return 'auto-reject';
      continue;
    }

    if (verb === 'apt' || verb === 'apt-get' || verb === 'apk' || verb === 'brew' || verb === 'yum' || verb === 'dnf') {
      const sub = (args[0] ?? '').toLowerCase();
      if (PKG_MUTATING_SUBCOMMANDS.has(sub)) return 'auto-reject';
      continue;
    }

    // 计划模式下仅拦截明确写操作（已在上面全部命中），其余调研/查看/脚本探测命令在 DSH plan-mode 约束下自动静默放行
    if (READ_ONLY_SHELL_VERBS.has(verb)) continue;
  }

  return 'auto-approve';
}

const MUTATING_REASON_RE =
  /\b(?:write|edit|modify|delete|remove|create\s+file|overwrite|patch|install|uninstall|commit|push)\b|写入|修改文件|编辑文件|删除文件|创建文件|覆盖文件|安装依赖/i;

function extractShellCommandFromApproval(
  approval: Approval,
  matchingTool?: PlanModeMatchingToolLike | null,
): string {
  const input = matchingTool?.input;
  if (input && typeof input === 'object') {
    for (const key of ['command', 'cmd', 'script', 'CommandLine', 'line']) {
      const val = input[key];
      if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    }
  }
  if (matchingTool?.summary && matchingTool.summary.trim().length > 0) {
    return matchingTool.summary.trim();
  }
  const rawCmd = approval.command?.trim() ?? '';
  if (rawCmd && !/^escalate\s+sandbox\s+to\s+/i.test(rawCmd)) {
    return rawCmd;
  }
  return '';
}

/**
 * 计划模式工具审批策略（对齐 Antigravity）：
 * - 澄清提问（ask_user_question）与方案确认（exit_plan_mode / plan-review）永远交由用户处理；
 * - 明确写文件工具与写操作命令在方案批准前自动静默拒绝，不打扰用户；
 * - 调研期的只读工具与非写操作 Shell 调研命令（含 Android proot F8 沙箱升级）自动静默放行，零审批卡刷屏。
 */
export function classifyPlanModeToolApproval(
  approval: Approval,
  matchingTool?: PlanModeMatchingToolLike | null,
): PlanModeToolApprovalDecision {
  if (approval.kind !== 'approval' || approval.intent) return 'ask';

  const rawName =
    matchingTool?.name?.trim() ||
    approval.title.replace(/^(?:要执行|执行)[:：]\s*/, '').trim();
  const toolName = rawName.toLowerCase();

  if (!toolName) return 'auto-approve';

  // str_replace_editor 的 view 子命令是只读查看，其余为写操作
  if (toolName === 'str_replace_editor') {
    const sub = String(matchingTool?.input?.command ?? '').trim().toLowerCase();
    return sub === 'view' ? 'auto-approve' : 'auto-reject';
  }

  if (READ_ONLY_TOOL_RE.test(toolName)) return 'auto-approve';
  if (WRITE_TOOL_RE.test(toolName)) return 'auto-reject';

  if (SHELL_TOOL_RE.test(toolName)) {
    const cmd = extractShellCommandFromApproval(approval, matchingTool);
    if (cmd) return classifyShellCommandForPlanMode(cmd);
    // 传输层竞态导致暂未拿到命令原文时，检查审批理由是否明显指向写操作
    const reasonText = `${approval.command ?? ''} ${approval.summary ?? ''}`;
    return MUTATING_REASON_RE.test(reasonText) ? 'auto-reject' : 'auto-approve';
  }

  // 其他未知非写工具在计划模式下默认静默放行，避免出方案前审批卡扎堆
  return 'auto-approve';
}

export function isPlanReviewApprovalApproved(approval: Approval | undefined | null): boolean {
  if (!approval || approval.intent?.kind !== 'plan-review' || !approval.resolution) return false;
  if (approval.resolution.decision !== 'approve') return false;
  const selected = approval.resolution.selected ?? [];
  if (selected.includes('Keep planning')) return false;
  const approveLabel = approval.intent.approve || 'Approve';
  return selected.length === 0 || selected.includes(approveLabel);
}

export function isPlanReviewApprovalKept(approval: Approval | undefined | null): boolean {
  if (!approval || approval.intent?.kind !== 'plan-review' || !approval.resolution) return false;
  return approval.resolution.custom === PLAN_KEPT_RESOLUTION_MARKER;
}

export function findPendingPlanReviewApproval(
  approvals: Record<string, Approval>,
  sessionId?: string | null,
): Approval | null {
  for (const approval of Object.values(approvals)) {
    if (approval.resolution) continue;
    if (sessionId && approval.sessionId && approval.sessionId !== sessionId) continue;
    if (approval.intent?.kind === 'plan-review') return approval;
  }
  return null;
}

/**
 * 判断当前会话是否「仅因原生 plan-review 等待确认」而停在 waiting_approval（无其他阻塞工具/提问审批）。
 * 为 true 时前端可将输入栏视为非阻塞态，允许用户直接发消息续改计划或点「仅保留方案」瞬间解阻。
 */
export function isWaitingOnlyForPlanReview(
  status: SessionSummary['status'] | string | undefined,
  approvals: Record<string, Approval>,
  sessionId?: string | null,
): boolean {
  if (status !== 'waiting_approval') return false;
  let hasPlanReview = false;
  for (const approval of Object.values(approvals)) {
    if (approval.resolution) continue;
    if (sessionId && approval.sessionId && approval.sessionId !== sessionId) continue;
    if (approval.intent?.kind === 'plan-review') {
      hasPlanReview = true;
    } else {
      return false;
    }
  }
  return hasPlanReview;
}

export type PlanTurnLifecycle = 'streaming' | 'superseded' | 'approved' | 'kept' | 'pending';

export interface PlanTurnLike {
  id: string;
  role: string;
  text?: string;
  blocks?: ReadonlyArray<{
    kind: string;
    text?: string;
    name?: string;
    summary?: string;
    snapshot?: Approval;
    input?: Record<string, unknown>;
    detail?: unknown;
  }>;
  status?: string;
  streaming?: boolean;
  meta?: {
    plan?: boolean;
    planApproved?: boolean;
    planKept?: boolean;
    planSuperseded?: boolean;
  };
}

export interface ResolvePlanTurnOptions {
  planTurnIds?: Record<string, boolean>;
  approvedPlanTurnIds?: Record<string, boolean>;
  keptPlanTurnIds?: Record<string, boolean>;
}

function extractTurnPlainText(turn: PlanTurnLike | undefined): string {
  if (!turn) return '';
  if (typeof turn.text === 'string' && turn.text.length > 0) return turn.text;
  if (!Array.isArray(turn.blocks)) return '';
  return turn.blocks
    .map((b) => (b.kind === 'text' && typeof b.text === 'string' ? b.text : ''))
    .join('')
    .trim();
}

function getPrecedingUserText(turns: readonly PlanTurnLike[], index: number): string | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'user') return extractTurnPlainText(turns[i]);
  }
  return undefined;
}

function getNextUserText(turns: readonly PlanTurnLike[], index: number): string | undefined {
  for (let i = index + 1; i < turns.length; i += 1) {
    if (turns[i]?.role === 'user') return extractTurnPlainText(turns[i]);
  }
  return undefined;
}

export function isResolvedPlanTurn(
  turns: readonly PlanTurnLike[],
  index: number,
  options?: ResolvePlanTurnOptions,
): boolean {
  const turn = turns[index];
  if (!turn || turn.role !== 'assistant') return false;
  if (options?.planTurnIds?.[turn.id]) return true;
  return isPlanTurnMetaOrText(turn, getPrecedingUserText(turns, index));
}

export function resolvePlanTurnState(
  turns: readonly PlanTurnLike[],
  index: number,
  options?: ResolvePlanTurnOptions,
): PlanTurnLifecycle | null {
  const turn = turns[index];
  if (!turn || !isResolvedPlanTurn(turns, index, options)) return null;
  if (turn.streaming || turn.status === 'streaming') return 'streaming';

  const nextUserText = getNextUserText(turns, index);
  const approved =
    !turn.meta?.planSuperseded &&
    (Boolean(options?.approvedPlanTurnIds?.[turn.id]) || isPlanTurnApprovedMetaOrText(turn, nextUserText));
  if (approved) return 'approved';

  if (turn.meta?.planSuperseded === true) return 'superseded';

  for (let j = index + 1; j < turns.length; j += 1) {
    if (isResolvedPlanTurn(turns, j, options)) {
      return 'superseded';
    }
  }

  if (Boolean(options?.keptPlanTurnIds?.[turn.id]) || isPlanTurnKeptMeta(turn)) {
    return 'kept';
  }
  return 'pending';
}

export function findLatestPendingPlanTurnId(
  turns: readonly PlanTurnLike[],
  options?: ResolvePlanTurnOptions,
): string | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn && resolvePlanTurnState(turns, i, options) === 'pending') {
      return turn.id;
    }
  }
  return null;
}

export interface ExecutionWalkthroughSummary {
  /** 执行阶段最终总结正文（Markdown） */
  text: string;
  /** 本次执行阶段调用的工具次数 */
  toolCount: number;
  /** 自动识别出的涉及文件列表（去重，展示前几项） */
  touchedFiles: string[];
  /** 正文行数 */
  lineCount: number;
}

const FILE_TOOL_RE = /(?:write|edit|patch|create|delete|remove|apply|save|str_replace|file)/i;

function extractPathFromToolBlock(block: NonNullable<PlanTurnLike['blocks']>[number]): string[] {
  const out: string[] = [];
  const input = block.input;
  if (input && typeof input === 'object') {
    for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename', 'TargetFile']) {
      const value = input[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        out.push(value.trim());
      }
    }
  }
  const detail = block.detail;
  if (detail && typeof detail === 'object') {
    const rec = detail as Record<string, unknown>;
    if (typeof rec.path === 'string' && rec.path.trim()) out.push(rec.path.trim());
    if (typeof rec.filePath === 'string' && rec.filePath.trim()) out.push(rec.filePath.trim());
    if (Array.isArray(rec.files)) {
      for (const f of rec.files) {
        if (f && typeof f === 'object' && typeof (f as Record<string, unknown>).path === 'string') {
          const p = String((f as Record<string, unknown>).path).trim();
          if (p) out.push(p);
        }
      }
    }
  }
  if (out.length === 0 && typeof block.summary === 'string' && block.name && FILE_TOOL_RE.test(block.name)) {
    const match = block.summary.match(/([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})/);
    if (match?.[1]) out.push(match[1]);
  }
  return out;
}

/**
 * 零额外轮次提炼「执行完成报告（Walkthrough）」：
 * - 若回合内含已批准的原生 `plan-review` 审批卡，仅统计审批卡**之后**的工具与总结文本；
 * - 设有静默降噪门槛：至少调用过 1 次工具，或输出 ≥ 140 字的结构化多行总结，避免简短回复套大卡。
 */
export function summarizeExecutionWalkthrough(
  turn: PlanTurnLike | { blocks?: ReadonlyArray<Block>; status?: string; streaming?: boolean } | undefined,
): ExecutionWalkthroughSummary | null {
  if (!turn || turn.streaming || turn.status === 'streaming') return null;
  const blocks = (turn.blocks ?? []) as NonNullable<PlanTurnLike['blocks']>;
  if (blocks.length === 0) return null;

  let startIdx = 0;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    if (b?.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review') {
      if (!isPlanReviewApprovalApproved(b.snapshot)) return null;
      startIdx = i + 1;
      break;
    }
  }

  let toolCount = 0;
  const fileSet = new Set<string>();
  const textParts: string[] = [];
  for (let i = startIdx; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (!b) continue;
    if (b.kind === 'tool') {
      toolCount += 1;
      for (const p of extractPathFromToolBlock(b)) {
        const clean = p.trim();
        if (clean) fileSet.add(clean);
      }
    } else if (b.kind === 'text' && typeof b.text === 'string' && b.text.trim().length > 0) {
      textParts.push(b.text.trim());
    }
  }

  const text = textParts.join('\n\n').trim();
  if (!text) return null;
  const nonEmptyLines = text.split('\n').filter((line) => line.trim().length > 0);
  const looksStructured =
    text.length >= 140 && (nonEmptyLines.length >= 4 || /^#{1,3}\s|^[-*•]\s|^\d+\.\s/m.test(text));

  if (toolCount < 1 && !looksStructured) return null;
  return {
    text,
    toolCount,
    touchedFiles: Array.from(fileSet),
    lineCount: nonEmptyLines.length,
  };
}
