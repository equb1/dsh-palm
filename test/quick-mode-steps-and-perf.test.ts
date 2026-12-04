/**
 * 快速模式（轻引擎）单回合统一、步数上限优雅收尾 & 思考列表零卡顿渲染回归测试：
 *  - 多步工具执行只生成一个稳定 turn.id 的 assistant 回合（与完整模式 DSH 一致），不碎裂、不重建 TurnView；
 *  - 默认 maxSteps 提升至 60 并在跑满步数后执行无工具优雅收尾总结（以 done 正常结束，不暴力报「超过最大步数」）；
 *  - planOnly 模式下即便模型硬吐 toolCalls 也不会报「超过最大步数（1）」；
 *  - 连续 3 次相同失败调用后自动向历史注入软纠偏提示；
 *  - mergeTurn 合并同 runId 时优先保留 prev.id 稳定不变；
 *  - hasToolExpandableContent O(1) 预检与 buildToolDetailModel 结果完全一致。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { Agent, type RunSink } from '../app/src/engine/light/agent';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';
import type { LightModelConfig, LightRun, StoredSession } from '../app/src/engine/light/types';
import type { EngineEvent, Turn } from '../app/src/protocol';
import { mergeTurn } from '../app/src/protocol/turns';
import { buildToolDetailModel, hasToolExpandableContent } from '../app/src/ui/chat/toolDetailFormat';

const MODEL: LightModelConfig = {
  baseURL: 'https://example.invalid/v1',
  apiKey: 'test-key',
  model: 'deepseek-reasoner',
};

function makeSession(permission: 'workspace-write' | 'danger-full-access' = 'danger-full-access'): StoredSession {
  return {
    id: 's_quick_unified',
    title: '统一回合测试',
    presetId: 'light',
    workspaceId: 'local',
    createdAt: 1,
    updatedAt: 1,
    pinned: false,
    archived: false,
    permission,
    turns: [{ id: 'u1', role: 'user', createdAt: 1, blocks: [{ kind: 'text', id: 'u1b', text: '测试' }], status: 'done' }],
    history: [{ role: 'user', content: '测试' }],
  };
}

function makeRun(): LightRun {
  return {
    sessionId: 's_quick_unified',
    runId: 'run_unified_1',
    step: new AbortController(),
    abortKind: null,
    finished: false,
  };
}

function call(name: string, args: Record<string, unknown>, id: string) {
  return { id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
}

async function createRealToolsDeps() {
  const wsRoot = await mkdtemp(join(tmpdir(), 'dsh-quick-ws-'));
  const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-quick-data-'));
  const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsRoot }) });
  const dataFs = await createDataSandbox(new NodeBackend({ root: dataRoot }));
  const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
  return { workspace: mount.workspace, bash: shell, dataFs };
}

describe('快速模式与完整模式单回合对齐 & 步数上限优雅收尾', () => {
  it('多步工具执行复用同一个 assistant Turn 与稳定 turn.id，不再每步碎片新建', async () => {
    const deps = await createRealToolsDeps();
    const events: EngineEvent[] = [];
    const sink: RunSink = {
      emit: (ev, data) => events.push({ event: ev, data } as EngineEvent),
      requestApproval: async () => 'approve',
      askUser: async () => ({ id: 'q', selected: [] }),
      setStatus: () => undefined,
      persist: async () => undefined,
    };

    let idx = 0;
    const stream = async (
      _cfg: LightModelConfig,
      _opts: StreamOptions,
      handlers: StreamHandlers,
    ): Promise<StreamResult> => {
      idx += 1;
      handlers.onThinking?.(`第 ${idx} 步思考…`);
      if (idx <= 3) {
        return {
          text: '',
          thinking: `第 ${idx} 步思考…`,
          toolCalls: [call('list_dir', { path: '.' }, `c_${idx}`)],
        };
      }
      handlers.onText?.('全部 3 步检查完成。');
      return { text: '全部 3 步检查完成。', thinking: `第 ${idx} 步思考…`, toolCalls: [] };
    };

    const agent = new Agent({
      model: MODEL,
      workspace: deps.workspace,
      bash: deps.bash,
      maxSteps: 10,
      stream: stream as unknown as typeof import('../app/src/engine/light/provider').streamChat,
    });

    const session = makeSession();
    const outcome = await agent.run(session, makeRun(), sink);
    assert.equal(outcome.reason, 'done');

    const assistantTurns = session.turns.filter((t) => t.role === 'assistant');
    assert.equal(assistantTurns.length, 1, '整个多步 run 只应生成 1 个 assistant Turn');
    const onlyTurn = assistantTurns[0]!;
    assert.equal(onlyTurn.status, 'done');
    const thinkingBlocks = onlyTurn.blocks.filter((b) => b.kind === 'thinking');
    const toolBlocks = onlyTurn.blocks.filter((b) => b.kind === 'tool');
    const textBlocks = onlyTurn.blocks.filter((b) => b.kind === 'text');
    assert.equal(thinkingBlocks.length, 4);
    assert.equal(toolBlocks.length, 3);
    assert.equal(textBlocks.length, 1);

    const emittedTurnIds = new Set(
      events
        .filter((e) => e.event === 'block.appended')
        .map((e) => (e.data as { turn: Turn }).turn.id),
    );
    assert.equal(emittedTurnIds.size, 1, '流式事件中的 assistant turn.id 全程保持唯一稳定');
    assert.equal(emittedTurnIds.has(onlyTurn.id), true);
  });

  it('到达 maxSteps 时自动切无工具收尾总结并以 done 结束，不再红字报超过最大步数', async () => {
    const deps = await createRealToolsDeps();
    const calls: StreamOptions[] = [];
    let step = 0;
    const stream = async (
      _cfg: LightModelConfig,
      opts: StreamOptions,
      handlers: StreamHandlers,
    ): Promise<StreamResult> => {
      calls.push(opts);
      step += 1;
      if (step <= 3) {
        return {
          text: '',
          thinking: '继续查目录',
          toolCalls: [call('list_dir', { path: '.' }, `c_max_${step}`)],
        };
      }
      handlers.onText?.('已完成前 3 步排查，如需继续请回复「继续」。');
      return {
        text: '已完成前 3 步排查，如需继续请回复「继续」。',
        thinking: '',
        toolCalls: [],
      };
    };

    const agent = new Agent({
      model: MODEL,
      workspace: deps.workspace,
      bash: deps.bash,
      maxSteps: 3,
      stream: stream as unknown as typeof import('../app/src/engine/light/provider').streamChat,
    });
    const session = makeSession();
    const outcome = await agent.run(session, makeRun(), {
      emit: () => undefined,
      requestApproval: async () => 'approve',
      askUser: async () => ({ id: 'q', selected: [] }),
      setStatus: () => undefined,
      persist: async () => undefined,
    });

    assert.equal(outcome.reason, 'done');
    assert.equal(calls.length, 4);
    assert.equal(calls[3]?.tools?.length ?? -1, 0, '收尾总结步必须禁用工具以免继续套娃');
    const lastTurn = session.turns[session.turns.length - 1]!;
    assert.equal(lastTurn.status, 'done');
    const finalText = lastTurn.blocks
      .filter((b): b is Extract<typeof b, { kind: 'text' }> => b.kind === 'text')
      .map((b) => b.text)
      .join('');
    assert.match(finalText, /已完成前 3 步排查/);
  });

  it('planOnly 模式下模型即使硬返回 toolCalls 也绝不报超过最大步数（1）', async () => {
    const deps = await createRealToolsDeps();
    let count = 0;
    const stream = async (
      _cfg: LightModelConfig,
      _opts: StreamOptions,
      handlers: StreamHandlers,
    ): Promise<StreamResult> => {
      count += 1;
      if (count === 1) {
        return {
          text: '',
          thinking: '准备调研',
          toolCalls: [call('read_file', { path: 'README.md' }, 'c_plan_1')],
        };
      }
      handlers.onText?.('## 计划清单\n1. 先只读检查。');
      return { text: '## 计划清单\n1. 先只读检查。', thinking: '', toolCalls: [] };
    };

    const agent = new Agent({
      model: MODEL,
      workspace: deps.workspace,
      bash: deps.bash,
      stream: stream as unknown as typeof import('../app/src/engine/light/provider').streamChat,
    });
    const session = makeSession('workspace-write');
    const outcome = await agent.run(session, { ...makeRun(), planOnly: true }, {
      emit: () => undefined,
      requestApproval: async () => 'approve',
      askUser: async () => ({ id: 'q', selected: [] }),
      setStatus: () => undefined,
      persist: async () => undefined,
    });
    assert.equal(outcome.reason, 'done');
    const assistantTurns = session.turns.filter((t) => t.role === 'assistant');
    assert.equal(assistantTurns.length, 1);
    assert.equal(assistantTurns[0]?.meta?.plan, true);
  });

  it('连续 3 次相同失败工具调用后注入软纠偏系统提示', async () => {
    const deps = await createRealToolsDeps();
    let idx = 0;
    const stream = async (): Promise<StreamResult> => {
      idx += 1;
      if (idx <= 3) {
        return {
          text: '',
          thinking: '',
          toolCalls: [call('read_file', { path: 'nonexistent.txt' }, `c_err_${idx}`)],
        };
      }
      return { text: '文件不存在，已直接汇总。', thinking: '', toolCalls: [] };
    };

    const agent = new Agent({
      model: MODEL,
      workspace: deps.workspace,
      bash: deps.bash,
      maxSteps: 6,
      stream: stream as unknown as typeof import('../app/src/engine/light/provider').streamChat,
    });
    const session = makeSession();
    const outcome = await agent.run(session, makeRun(), {
      emit: () => undefined,
      requestApproval: async () => 'approve',
      askUser: async () => ({ id: 'q', selected: [] }),
      setStatus: () => undefined,
      persist: async () => undefined,
    });
    assert.equal(outcome.reason, 'done');
    const toolMsgs = session.history.filter((m) => m.role === 'tool');
    assert.equal(toolMsgs.length, 3);
    assert.match(String(toolMsgs[2]?.content ?? ''), /已连续失败 3 次/);
  });

  it('mergeTurn 合并轻引擎单回合多步更新时保持唯一 turn.id 并保留先序块顺序', () => {
    const prev: Turn = {
      id: 't_stable_1',
      runId: 'r_1',
      role: 'assistant',
      createdAt: 100,
      status: 'streaming',
      blocks: [{ kind: 'thinking', id: 'th1', text: 'step 1' }],
    };
    const next: Turn = {
      id: 't_stable_1',
      runId: 'r_1',
      role: 'assistant',
      createdAt: 100,
      status: 'done',
      blocks: [
        { kind: 'thinking', id: 'th1', text: 'step 1' },
        { kind: 'text', id: 'tx1', text: 'done' },
      ],
    };
    const merged = mergeTurn(prev, next);
    assert.equal(merged.id, 't_stable_1');
    assert.equal(merged.blocks.length, 2);
  });

  it('hasToolExpandableContent 与 buildToolDetailModel.hasExpandableContent 完全一致', () => {
    const cases: Extract<Turn['blocks'][number], { kind: 'tool' }>[] = [
      { kind: 'tool', id: '1', name: 'bash', summary: '$ ls', state: 'done', detail: 'ok' },
      { kind: 'tool', id: '2', name: 'list_dir', summary: '列出 .', state: 'done' },
      { kind: 'tool', id: '3', name: 'read_file', summary: '读取 a.ts', state: 'done', input: { path: 'a.ts' } },
      { kind: 'tool', id: '4', name: 'read_file', summary: 'read', state: 'done', detail: '   \n  ' },
      { kind: 'tool', id: '5', name: 'web_search', summary: 'search', state: 'done', input: { query: 'hi' } },
      {
        kind: 'tool',
        id: '6',
        name: 'web_search',
        summary: 'search',
        state: 'done',
        input: { query: 'x'.repeat(80), maxResults: 5 },
      },
      { kind: 'tool', id: '7', name: 'edit_file', summary: 'edit', state: 'done', input: { old_string: 'a', new_string: 'b' } },
    ];
    for (const c of cases) {
      assert.equal(
        hasToolExpandableContent(c),
        buildToolDetailModel(c).hasExpandableContent,
        `case ${c.id} (${c.name}) mismatch`,
      );
    }
  });
});
