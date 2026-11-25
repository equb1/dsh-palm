import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Agent } from '../app/src/engine/light/agent';
import {
  buildPlanFallbackFromDsml,
  createDsmlStreamFilter,
  stripDsmlMarkup,
} from '../app/src/engine/light/dsml';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import type { LightModelConfig, LightRun, StoredSession } from '../app/src/engine/light/types';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';

describe('快速模式 /plan 防 DSML 泄漏与系统提示清洗', () => {
  it('createDsmlStreamFilter 与 stripDsmlMarkup 完整剔除全角/半角 DSML 调用标签', () => {
    const raw =
      '前言说明。\n' +
      '<｜｜DSML｜｜ calls>\n' +
      '<｜｜DSML｜｜ invoke name="web_search">\n' +
      '<｜｜DSML｜｜ parameter name="query" string="true">平凡的世界 第二部 内容 剧情 梗概</｜｜DSML｜｜ parameter>\n' +
      '</｜｜DSML｜｜ invoke>\n' +
      '</｜｜DSML｜｜ calls>\n';
    const stripped = stripDsmlMarkup(raw);
    assert.equal(stripped.sawDsml, true);
    assert.equal(stripped.cleanText, '前言说明。');
    assert.equal(stripped.extractedCalls.length, 1);
    assert.equal(stripped.extractedCalls[0]?.name, 'web_search');
    assert.equal(stripped.extractedCalls[0]?.params.query, '平凡的世界 第二部 内容 剧情 梗概');

    const filter = createDsmlStreamFilter();
    let streamed = '';
    for (const chunk of raw.match(/.{1,7}/g) ?? []) {
      streamed += filter.push(chunk);
    }
    streamed += filter.flush();
    assert.equal(filter.sawDsml, true);
    assert.equal(streamed.includes('DSML'), false);
    assert.equal(streamed.trim(), '前言说明。');

    const fallback = buildPlanFallbackFromDsml(stripped.extractedCalls);
    assert.match(fallback, /联网检索关键信息.*平凡的世界 第二部/);
  });

  it('Agent planOnly 不注入 TOOL_CONTEXT_HELP，且模型仅返回 DSML 时自动纠正为可执行中文计划', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-plan-dsml-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root }) });
      const bash = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
      const seenSystems: string[] = [];
      let callCount = 0;

      const streamMock = async (
        _cfg: LightModelConfig,
        opts: StreamOptions,
        handlers: StreamHandlers = {},
      ): Promise<StreamResult> => {
        callCount += 1;
        const sys = opts.messages.find((m) => m.role === 'system')?.content;
        seenSystems.push(typeof sys === 'string' ? sys : '');
        if (callCount === 1) {
          const dsmlOnly =
            '<｜｜DSML｜｜ calls>\n' +
            '<｜｜DSML｜｜ invoke name="web_search">\n' +
            '<｜｜DSML｜｜ parameter name="query" string="true">平凡的世界 第二部 剧情</｜｜DSML｜｜ parameter>\n' +
            '</｜｜DSML｜｜ invoke>\n' +
            '</｜｜DSML｜｜ calls>';
          handlers.onText?.(dsmlOnly);
          return { text: dsmlOnly, thinking: '', toolCalls: [] };
        }
        const realPlan = '### 执行计划\n\n1. 先联网检索《平凡的世界》第二部剧情梗概\n2. 整理各条人物主线并输出完整总结';
        handlers.onText?.(realPlan);
        return { text: realPlan, thinking: '', toolCalls: [] };
      };

      const agent = new Agent({
        model: {
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: 'test-key',
          model: 'deepseek-flash',
        },
        workspace: mount.workspace,
        bash,
        stream: streamMock,
      });

      const session: StoredSession = {
        id: 's1',
        title: 'plan test',
        presetId: 'light',
        workspaceId: 'workspace',
        permission: 'workspace-write',
        createdAt: 1,
        updatedAt: 1,
        pinned: false,
        archived: false,
        turns: [],
        history: [{ role: 'user', content: '帮我总结平凡的世界第二部' }],
      };

      const run: LightRun = {
        runId: 'r1',
        sessionId: 's1',
        planOnly: true,
        step: new AbortController(),
        abortKind: null,
        finished: false,
      };

      const deltas: string[] = [];
      const outcome = await agent.run(session, run, {
        emit(event, data) {
          if (event === 'block.delta' && 'text' in data && typeof data.text === 'string') {
            deltas.push(data.text);
          }
        },
        requestApproval: async () => 'approve',
        askUser: async () => ({ id: 'q1', selected: [] }),
        setStatus: () => undefined,
        persist: async () => undefined,
      });

      assert.equal(outcome.reason, 'done');
      assert.equal(callCount, 2, '仅吐 DSML 时应自动纠正重跑 1 次');
      assert.equal(seenSystems[0]?.includes('工具使用约定'), false);
      assert.equal(seenSystems[0]?.includes('需要动手就直接用工具做'), false);
      assert.match(seenSystems[0] ?? '', /计划模式/);
      const outputText = deltas.join('');
      assert.equal(outputText.includes('DSML'), false);
      assert.match(outputText, /执行计划/);
      assert.equal(
        session.history.some(
          (m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('DSML'),
        ),
        false,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
