import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  commandQueryForDraft,
  matchCommands,
  parseSlashCommand,
} from '../app/src/lib/commands';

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

  it('解析 /plan、/plan 参数、未知命令', () => {
    assert.equal(parseSlashCommand('/plan')?.command.id, 'plan');
    assert.equal(parseSlashCommand('/plan 做周报')?.args, '做周报');
    assert.equal(parseSlashCommand('/unknown'), null);
    assert.equal(parseSlashCommand('普通消息 /plan'), null);
  });

  it('输入框只在 / 开头且未换行时打开面板', () => {
    assert.equal(commandQueryForDraft('/pl'), 'pl');
    assert.equal(commandQueryForDraft(' /pl'), null);
    assert.equal(commandQueryForDraft('/plan\n正文'), null);
    assert.equal(commandQueryForDraft('普通'), null);
  });

  it('技能最后做，当前禁用', () => {
    const skill = matchCommands('skill').find((command) => command.id === 'skill');
    assert.equal(skill?.disabled, true);
  });
});
