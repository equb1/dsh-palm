import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COMMANDS,
  HOME_COMMAND_HINT,
  UNKNOWN_COMMAND_HINT,
  commandQueryForDraft,
  firstExecutableCommand,
  looksLikeCommand,
  homeCommandMessage,
  matchCommands,
  parseSlashCommand,
  type CommandDef,
} from '../app/src/lib/commands';
import {
  PLAN_READONLY_UNAVAILABLE,
  findReadOnlyPermission,
  isReadOnlyPermission,
  resolvePlanModePermission,
  resolvePlanModePermissionForEngine,
  resolveRestorePermission,
} from '../app/src/lib/planMode';
import type { PermissionOption } from '../app/src/protocol';

const PERMISSIONS: PermissionOption[] = [
  { value: 'read-only', name: '仅可查看' },
  { value: 'workspace-write', name: '工作区内修改' },
  { value: 'danger-full-access', name: '完全权限' },
];

describe('斜杠命令', () => {
  it('空 query 返回全部；按标题/关键字过滤', () => {
    assert.ok(matchCommands('').length >= 5);
    assert.deepEqual(
      matchCommands('压缩').map((command) => command.id),
      ['compact'],
    );
    assert.deepEqual(
      matchCommands('model').map((command) => command.id),
      ['model'],
    );
  });

  it('全角 ／ 也打开面板/解析命令（中文输入法常见）', () => {
    assert.equal(commandQueryForDraft('／co'), 'co');
    assert.equal(parseSlashCommand('／plan')?.command.id, 'plan');
    assert.equal(parseSlashCommand('／plan 做周报')?.args, '做周报');
    assert.equal(homeCommandMessage('／plan'), HOME_COMMAND_HINT);
    assert.equal(looksLikeCommand('／co'), true);
  });

  it('输入 /co 只命中 compact（面板过滤回归）', () => {
    assert.equal(commandQueryForDraft('/co'), 'co');
    assert.deepEqual(
      matchCommands('co').map((command) => command.id),
      ['compact'],
    );
    assert.equal(firstExecutableCommand(matchCommands('co'))?.id, 'compact');
  });

  it('未知命令不会解析成可执行命令', () => {
    assert.equal(parseSlashCommand('/nope'), null);
    assert.match(UNKNOWN_COMMAND_HINT, /未知命令/);
    assert.ok(!COMMANDS.some((command) => command.name === 'nope'));
  });

  it('解析 /plan、/plan 参数、未知命令', () => {
    assert.equal(parseSlashCommand('/plan')?.command.id, 'plan');
    assert.equal(parseSlashCommand('/plan 做周报')?.args, '做周报');
    assert.equal(parseSlashCommand('/unknown'), null);
    assert.equal(parseSlashCommand('普通消息 /plan'), null);
  });

  it('输入框只在 / 开头且未换行时打开面板；关闭面板即清空 query', () => {
    assert.equal(commandQueryForDraft('/pl'), 'pl');
    assert.equal(commandQueryForDraft(' /pl'), null);
    assert.equal(commandQueryForDraft('/plan\n正文'), null);
    assert.equal(commandQueryForDraft('普通'), null);
    // 选中/关闭面板后 draft 清空，query 也必须跟着消失
    assert.equal(commandQueryForDraft(''), null);
  });

  it('技能命令已解锁且支持首页触发；回车仍跳过禁用项', () => {
    const skill = matchCommands('skill').find((command) => command.id === 'skill');
    assert.equal(Boolean(skill?.disabled), false);
    assert.equal(skill?.homeSupported, true);
    assert.equal(firstExecutableCommand(matchCommands('skill'))?.id, 'skill');
    // 过滤结果里第一个是禁用项时，回车执行第一个可执行项
    const mixed: CommandDef[] = [
      { id: 'skill', name: 'skill', title: '技能', description: '', disabled: true },
      { id: 'plan', name: 'plan', title: '计划', description: '' },
    ];
    assert.equal(firstExecutableCommand(mixed)?.id, 'plan');
  });

  it('首页只提示去会话页，不执行命令', () => {
    assert.equal(homeCommandMessage('你好'), null);
    assert.equal(homeCommandMessage('  /plan'), HOME_COMMAND_HINT);
    assert.equal(homeCommandMessage('/export'), HOME_COMMAND_HINT);
    assert.match(HOME_COMMAND_HINT, /会话页/);
  });
});

describe('计划模式权限', () => {
  it('完整引擎有 read-only：进入切只读，退出恢复进入前权限', () => {
    const plan = resolvePlanModePermission(PERMISSIONS, 'workspace-write');
    assert.equal(plan.apply, 'read-only');
    assert.equal(plan.previous, 'workspace-write');
    assert.equal(plan.restore, 'workspace-write');
    assert.equal(plan.enforced, true);
    assert.equal(plan.notice, null);
  });

  it('进入前已经是只读：退出仍恢复只读，不会误升权限', () => {
    const plan = resolvePlanModePermission(PERMISSIONS, 'read-only');
    assert.equal(plan.apply, 'read-only');
    assert.equal(plan.restore, 'read-only');
  });

  it('轻引擎不碰权限；只有完整/远程才切只读', () => {
    const light = resolvePlanModePermissionForEngine('light', PERMISSIONS, 'workspace-write');
    assert.equal(light.apply, null);
    assert.equal(light.restore, null);
    assert.equal(light.enforced, true);
    const full = resolvePlanModePermissionForEngine('proot', PERMISSIONS, 'workspace-write');
    assert.equal(full.apply, 'read-only');
    assert.equal(full.restore, 'workspace-write');
    const remote = resolvePlanModePermissionForEngine('remote', PERMISSIONS, null);
    assert.equal(remote.apply, 'read-only');
  });

  it('宿主没有 read-only：保持原权限并给出明确提示', () => {
    const noReadOnly: PermissionOption[] = [
      { value: 'workspace-write', name: '工作区内修改' },
      { value: 'danger-full-access', name: '完全权限' },
    ];
    const plan = resolvePlanModePermission(noReadOnly, 'workspace-write');
    assert.equal(plan.apply, null);
    assert.equal(plan.enforced, false);
    assert.equal(plan.notice, PLAN_READONLY_UNAVAILABLE);
    assert.match(PLAN_READONLY_UNAVAILABLE, /只能靠 prompt 约束/);
    assert.equal(plan.restore, 'workspace-write');
  });

  it('识别只读别名与中文名；恢复时避开 danger-full-access', () => {
    assert.equal(isReadOnlyPermission({ value: 'readOnly', name: '只读' }), true);
    assert.equal(isReadOnlyPermission({ value: 'read_only', name: '' }), true);
    assert.equal(isReadOnlyPermission({ value: 'workspace-write', name: '工作区' }), false);
    assert.equal(
      findReadOnlyPermission([{ value: 'custom', name: '仅可查看' }])?.value,
      'custom',
    );
    const unsafe: PermissionOption[] = [
      { value: 'danger-full-access', name: '完全权限' },
      { value: 'workspace-write', name: '工作区内修改' },
    ];
    assert.equal(resolveRestorePermission(unsafe, null), 'workspace-write');
  });

  it('首页支持的命令与会话限定命令标注正确', () => {
    const byId = new Map(COMMANDS.map((c) => [c.id, c]));
    assert.equal(byId.get('plan')?.homeSupported, true);
    assert.equal(byId.get('model')?.homeSupported, true);
    assert.equal(byId.get('permission')?.homeSupported, true);
    assert.equal(byId.get('compact')?.homeSupported, false);
    assert.equal(byId.get('export')?.homeSupported, false);
  });
});
