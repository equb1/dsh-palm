/**
 * 自动回轻的落地端：轻引擎 sessions.appendImport（原地追加）。
 *
 * 覆盖：幂等 / seed 过滤 / 引擎提示过滤 / user 回合补全 / 重试与重叠批次去重 /
 * 保留会话元信息 / 重启后仍然幂等。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import type { LightModelConfig, StoredSession } from '../app/src/engine/light/types';
import type { RequestParams, Turn } from '../app/src/protocol';

const roots: string[] = [];
const MODEL: LightModelConfig = {
  baseURL: 'https://example.invalid/v1',
  apiKey: 'test-key',
  model: 'fake-model',
  providerName: 'Fake',
};
const SEED_MARKER = '[dsh-handoff:h_append01]';
const SEED_TEXT = `${SEED_MARKER}\n这是一次交接。`;

after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

async function makeHost(dataRoot: string): Promise<LightHost> {
  const workspaceRoot = await tempDir('dsh-palm-append-ws-');
  const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workspaceRoot }) });
  const dataFs = await createDataSandbox(new NodeBackend({ root: dataRoot }));
  const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
  const host = new LightHost({ workspace: mount.workspace, shell, dataFs, model: MODEL, maxSteps: 1 });
  await host.ready();
  return host;
}

function userTurn(id: string, text: string, createdAt = 1): Turn {
  return {
    id,
    role: 'user',
    createdAt,
    status: 'done',
    blocks: [{ kind: 'text', id: `${id}_b`, text }],
  };
}

function assistantTurn(id: string, text: string, createdAt = 2): Turn {
  return {
    id,
    role: 'assistant',
    createdAt,
    status: 'done',
    blocks: [{ kind: 'text', id: `${id}_b`, text }],
  };
}

function seedTurn(): Turn {
  return userTurn('seed_original', SEED_TEXT, 0);
}

/** 导入一条带 seed 的既有轻会话（模拟轻 → 完整交接前的那条原会话） */
async function importSession(host: LightHost): Promise<string> {
  const { session } = await host.request('sessions.import', {
    presetId: 'standard',
    title: '既有轻会话',
    text: SEED_TEXT,
  });
  return session.id;
}

function stored(host: LightHost, sessionId: string): StoredSession {
  const session = (host as unknown as { sessions: Map<string, StoredSession> }).sessions.get(sessionId);
  assert.ok(session, '会话应该还在');
  return session;
}

describe('auto-return · sessions.appendImport', () => {
  it('同一 appendId 重复调用只追加一次，会话 id/title/元信息不变', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const before = stored(host, sessionId);
    const createdAt = before.createdAt;
    const presetId = before.presetId;
    assert.equal(before.title, '既有轻会话');
    // 轻引擎的模型/权限/标题都属于原会话，append 不能顺手改掉
    await host.request('sessions.setModel', {
      sessionId,
      provider: 'deepseek',
      model: 'deepseek-chat',
    });
    await host.request('sessions.setPermission', { sessionId, preset: 'danger-full-access' });

    const params: RequestParams['sessions.appendImport'] = {
      sessionId,
      appendId: 'ap_same',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [seedTurn(), userTurn('fu1', '帮我跑一下脚本'), assistantTurn('fa1', '跑完了')],
    };
    const first = await host.request('sessions.appendImport', params);
    assert.equal(first.appended, true);
    assert.equal(first.alreadyImported, false);
    assert.equal(first.session.id, sessionId);
    assert.equal(first.appendedTurns, 2, 'seed 被过滤，只追加 user + assistant');

    const afterFirst = stored(host, sessionId);
    const turnsAfterFirst = afterFirst.turns.length;
    const historyAfterFirst = afterFirst.history.length;

    const second = await host.request('sessions.appendImport', params);
    assert.equal(second.appended, false);
    assert.equal(second.alreadyImported, true);
    assert.equal(second.session.turns.length, turnsAfterFirst);
    assert.equal(stored(host, sessionId).history.length, historyAfterFirst);

    const detail = (await host.request('sessions.get', { sessionId })).session;
    assert.equal(detail.id, sessionId);
    assert.equal(detail.title, '既有轻会话');
    assert.equal(detail.presetId, presetId);
    const session = stored(host, sessionId);
    assert.equal(session.presetId, presetId);
    assert.equal(session.permission, 'danger-full-access');
    assert.equal(session.model?.model, 'deepseek-chat');
    assert.equal(session.createdAt, createdAt);
    assert.equal(session.pinned, false);
    assert.equal(session.archived, false);
    assert.equal(session.handoffSeedMarker, undefined);
  });

  it('seed 用户回合与 approval policy 提示不会进正文', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const notice = userTurn('fu_notice', 'The approval policy changed from workspace-write to danger-full-access');
    const result = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_filter',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [seedTurn(), notice, assistantTurn('fa1', '好的')],
    });
    assert.equal(result.appendedTurns, 1);
    const text = JSON.stringify(result.session.turns);
    assert.equal((text.match(/dsh-handoff:h_append01/g) ?? []).length, 1, 'seed 只保留原来的那一条');
    assert.equal(text.includes('approval policy changed'), false);
    assert.match(text, /好的/);

    // seed 用户回合在原来的位置没被截断
    assert.equal(result.session.turns[0]?.role, 'user');
    assert.match(JSON.stringify(result.session.turns[0]?.blocks), /dsh-handoff:h_append01/);
    assert.equal(stored(host, sessionId).history.filter((m) => m.role === 'user').length, 1);
  });

  it('完整侧缺 user 文本时补一条，最终用户消息只出现一次', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const result = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_user',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [assistantTurn('fa1', '直接给结论')],
      userText: '继续跑',
    });
    const users = result.session.turns.filter((turn) => turn.role === 'user');
    assert.equal(users.length, 2, '原 seed + 补的一条 user');
    assert.equal(
      users.filter((turn) => JSON.stringify(turn.blocks).includes('继续跑')).length,
      1,
    );
    const historyUsers = stored(host, sessionId).history.filter((m) => m.role === 'user');
    assert.equal(historyUsers.length, 2);
    assert.match(JSON.stringify(historyUsers.at(-1)?.content), /继续跑/);

    // 已经有 user 文本时不再补（不会出现第二条）
    const next = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_user2',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [userTurn('fu2', '第二条'), assistantTurn('fa2', '收到')],
      userText: '不该被补进去',
    });
    assert.equal(next.session.turns.filter((turn) => turn.role === 'user').length, 3);
    assert.equal(JSON.stringify(next.session.turns).includes('不该被补进去'), false);
  });

  it('重叠批次（新 appendId 带旧回合）按回合 id 去重，不重复追加', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const firstBatch = [userTurn('fu1', '第一句'), assistantTurn('fa1', '第一答')];
    await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_batch_1',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: firstBatch,
    });
    const second = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_batch_2',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [...firstBatch, userTurn('fu2', '第二句'), assistantTurn('fa2', '第二答')],
    });
    assert.equal(second.appendedTurns, 2, '只有新回合被追加');
    const storedTurns = stored(host, sessionId).turns;
    assert.equal(new Set(storedTurns.map((turn) => turn.id)).size, storedTurns.length, '回合 id 不重复');
    assert.equal(JSON.stringify(storedTurns).match(/第一句/g)?.length, 1);
  });

  it('同一 appendId 重试时带上新回合：旧回合去重，新回合照常追加', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const firstBatch = [userTurn('fu1', '第一句'), assistantTurn('fa1', '第一答')];
    const first = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_retry_merge',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: firstBatch,
    });
    assert.equal(first.appendedTurns, 2);
    // 模拟：append 成功但切换失败；期间完整侧又跑了一轮，重试仍复用旧 appendId
    const retried = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_retry_merge',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      turns: [...firstBatch, userTurn('fu2', '第二句'), assistantTurn('fa2', '第二答')],
    });
    assert.equal(retried.alreadyImported, true);
    assert.equal(retried.appendedTurns, 2, '只有新回合被追加');
    assert.equal(retried.appended, true);
    const text = JSON.stringify(retried.session.turns);
    assert.equal(text.match(/第一句/g)?.length, 1);
    assert.equal(text.match(/第二句/g)?.length, 1);
  });

  it('不同完整会话的 turn id 不互相吞掉（命名空间）', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const one = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_ns_1',
      fullSessionId: 's_full_a',
      seedMarker: SEED_MARKER,
      turns: [assistantTurn('fa1', 'A 的回答')],
    });
    const two = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_ns_2',
      fullSessionId: 's_full_b',
      seedMarker: SEED_MARKER,
      turns: [assistantTurn('fa1', 'B 的回答')],
    });
    assert.equal(one.appendedTurns, 1);
    assert.equal(two.appendedTurns, 1);
    const text = JSON.stringify(two.session.turns);
    assert.match(text, /A 的回答/);
    assert.match(text, /B 的回答/);
  });

  it('重启后仍然幂等（appendId 已落盘）', async () => {
    const dataRoot = await tempDir('dsh-palm-append-data-');
    const host = await makeHost(dataRoot);
    const sessionId = await importSession(host);
    const params: RequestParams['sessions.appendImport'] = {
      sessionId,
      appendId: 'ap_restart',
      fullSessionId: 's_full_1',
      turns: [assistantTurn('fa1', '重启前')],
    };
    await host.request('sessions.appendImport', params);
    const restarted = await makeHost(dataRoot);
    const again = await restarted.request('sessions.appendImport', params);
    assert.equal(again.alreadyImported, true);
    assert.equal(again.appended, false);
    assert.equal(again.session.turns.filter((turn) => JSON.stringify(turn.blocks).includes('重启前')).length, 1);
  });

  it('只有 history 的调用方也能原地追加（模型上下文不丢）', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    const result = await host.request('sessions.appendImport', {
      sessionId,
      appendId: 'ap_history',
      fullSessionId: 's_full_1',
      seedMarker: SEED_MARKER,
      history: [
        { role: 'user', content: '只有历史' },
        { role: 'assistant', content: '好的' },
      ],
    });
    assert.equal(result.appended, true);
    assert.equal(result.session.turns.length, 1, 'history 不凭空造 turns');
    const history = stored(host, sessionId).history;
    assert.deepEqual(history.map((message) => message.role), ['user', 'user', 'assistant']);
    assert.match(JSON.stringify(history), /只有历史/);
  });

  it('缺 appendId/runId 直接拒绝，不写半成品', async () => {
    const host = await makeHost(await tempDir('dsh-palm-append-data-'));
    const sessionId = await importSession(host);
    await assert.rejects(
      () =>
        host.request('sessions.appendImport', {
          sessionId,
          appendId: ' ',
          turns: [assistantTurn('fa1', 'x')],
        }),
      /appendId/,
    );
    assert.equal(stored(host, sessionId).turns.length, 1);
  });
});
