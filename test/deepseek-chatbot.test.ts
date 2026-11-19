import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import {
  deepSeekAuthHeaders,
  deepSeekRootUrl,
  isDeepSeekAccountMode,
  isDeepSeekEndpoint,
  supportsDeepSeekBuiltinWebTools,
  supportsDeepSeekFilesApi,
  supportsDeepSeekSpeech,
  supportsDeepSeekTitle,
  supportsDeepSeekWebTools,
} from '../app/src/engine/light/deepseekCaps';
import { LightRequestError } from '../app/src/lib/errors';
import { supportsVisionModel } from '../app/src/engine/light/vision';
import { classifyWithCapabilities } from '../app/src/lib/attachments/classify';
import {
  purposeForFile,
  shouldUploadViaDeepSeekFiles,
  uploadDeepSeekFile,
} from '../app/src/engine/light/files';
import {
  normalizeTextForTts,
  speechUnsupportedHint,
  synthesizeSpeechWithDeepSeek,
  transcribeAudioWithDeepSeek,
} from '../app/src/engine/light/speech';
import { streamChat } from '../app/src/engine/light/provider';
import { Agent } from '../app/src/engine/light/agent';
import { LightHost } from '../app/src/engine/light/host';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import type { LightModelConfig, StoredSession } from '../app/src/engine/light/types';

function makeConfig(overrides: Partial<LightModelConfig> = {}): LightModelConfig {
  return {
    baseURL: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-key',
    model: 'deepseek-flash',
    ...overrides,
  };
}

describe('DeepSeek Chatbot 能力门控与视觉/附件分类', () => {
  it('正确识别 DeepSeek 端点与账号/API Key 模式能力边界', () => {
    assert.equal(isDeepSeekEndpoint('https://api.deepseek.com/v1'), true);
    assert.equal(isDeepSeekEndpoint('https://api.deepseek.com'), true);
    assert.equal(isDeepSeekEndpoint('https://openrouter.ai/api/v1'), false);

    assert.equal(deepSeekRootUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com');
    assert.equal(
      deepSeekRootUrl('https://api.deepseek.com/v1/chat/completions'),
      'https://api.deepseek.com',
    );

    const apiKeyCfg = makeConfig({ apiKey: 'sk-123' });
    assert.equal(isDeepSeekAccountMode(apiKeyCfg), false);
    assert.equal(supportsDeepSeekTitle(apiKeyCfg), true);
    assert.equal(supportsDeepSeekWebTools(apiKeyCfg), true);
    assert.equal(supportsDeepSeekBuiltinWebTools(apiKeyCfg), true);
    assert.equal(supportsDeepSeekBuiltinWebTools({ ...apiKeyCfg, model: 'deepseek-v4-pro' }), false);
    assert.equal(supportsDeepSeekBuiltinWebTools({ ...apiKeyCfg, model: 'deepseek-chat' }), false);
    assert.equal(supportsDeepSeekFilesApi(apiKeyCfg), true);
    assert.equal(supportsDeepSeekSpeech(apiKeyCfg), true);
    assert.deepEqual(deepSeekAuthHeaders(apiKeyCfg), { Authorization: 'Bearer sk-123' });

    const accountCfg = makeConfig({ apiKey: '', authToken: 'acct-token-64' });
    assert.equal(isDeepSeekAccountMode(accountCfg), true);
    assert.equal(supportsDeepSeekTitle(accountCfg), true);
    assert.equal(supportsDeepSeekWebTools(accountCfg), true);
    assert.equal(supportsDeepSeekFilesApi(accountCfg), true);
    assert.equal(supportsDeepSeekSpeech(accountCfg), false);
    assert.deepEqual(deepSeekAuthHeaders(accountCfg), { 'x-dsh-auth-token': 'acct-token-64' });

    const thirdPartyCfg = makeConfig({ baseURL: 'https://openrouter.ai/api/v1', apiKey: 'sk-or' });
    assert.equal(supportsDeepSeekTitle(thirdPartyCfg), false);
    assert.equal(supportsDeepSeekWebTools(thirdPartyCfg), false);
    assert.equal(supportsDeepSeekFilesApi(thirdPartyCfg), false);
    assert.equal(supportsDeepSeekSpeech(thirdPartyCfg), false);
  });

  it('vision.ts 识别 deepseek-flash 与 deepseek-v4 视觉模型', () => {
    assert.equal(supportsVisionModel('deepseek-flash'), true);
    assert.equal(supportsVisionModel('DeepSeek-V4-Pro'), true);
    assert.equal(supportsVisionModel('deepseek-chat'), false);
  });

  it('classifyWithCapabilities 在启用 DeepSeek Files API 时将 PDF/PPTX 标为轻引擎可解析', () => {
    const pdfOff = classifyWithCapabilities('application/pdf', 'report.pdf', 1024, {
      deepSeekFilesApi: false,
    });
    assert.equal(pdfOff.saveOnly, true);
    assert.equal(pdfOff.engine, 'full');

    const pdfOn = classifyWithCapabilities('application/pdf', 'report.pdf', 1024, {
      deepSeekFilesApi: true,
    });
    assert.equal(pdfOn.saveOnly, false);
    assert.equal(pdfOn.engine, 'light');
    assert.match(pdfOn.hint ?? '', /DeepSeek Files API/);

    const pptxOn = classifyWithCapabilities(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'slides.pptx',
      2048,
      { deepSeekFilesApi: true },
    );
    assert.equal(pptxOn.saveOnly, false);
    assert.equal(pptxOn.engine, 'light');

    const largePdf = classifyWithCapabilities('application/pdf', 'huge.pdf', 30 * 1024 * 1024, {
      deepSeekFilesApi: true,
    });
    assert.equal(largePdf.saveOnly, true);
  });
});

describe('DeepSeek Files API 与 Speech API 客户端', () => {
  it('shouldUploadViaDeepSeekFiles 与 purposeForFile 按扩展名分流', () => {
    assert.equal(shouldUploadViaDeepSeekFiles({ name: 'a.pdf', mime: 'application/pdf', bytes: 100 }), true);
    assert.equal(shouldUploadViaDeepSeekFiles({ name: 'deck.pptx', bytes: 100 }), true);
    assert.equal(shouldUploadViaDeepSeekFiles({ name: 'note.txt', mime: 'text/plain', bytes: 100 }), false);
    assert.equal(purposeForFile('a.pdf'), 'text_recognition');
    assert.equal(purposeForFile('deck.pptx'), 'rich_layout_recognition');
  });

  it('uploadDeepSeekFile 正确上传 multipart 并返回 fileId', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const uploaded = await uploadDeepSeekFile(
      makeConfig({ apiKey: '', authToken: 'acct-tok' }),
      { name: 'contract.pdf', mime: 'application/pdf', bytes: 12, path: '/workspace/uploads/contract.pdf' },
      {
        readBytes: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          seenUrl = String(url);
          seenAuth = (init?.headers as Record<string, string>)['x-dsh-auth-token'] ?? '';
          return new Response(
            JSON.stringify({
              id: 'file-api-123',
              filename: 'contract.pdf',
              bytes: 4,
              purpose: 'text_recognition',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }) as typeof fetch,
      },
    );

    assert.equal(seenUrl, 'https://api.deepseek.com/v1/files');
    assert.equal(seenAuth, 'acct-tok');
    assert.equal(uploaded.fileId, 'file-api-123');
    assert.equal(uploaded.purpose, 'text_recognition');
  });

  it('Speech ASR/TTS 在账号模式下给出明确提示，在 API Key 模式下正常调用', async () => {
    const accountCfg = makeConfig({ apiKey: '', authToken: 'acct-tok' });
    assert.match(speechUnsupportedHint(accountCfg) ?? '', /API Key/);
    await assert.rejects(() => transcribeAudioWithDeepSeek(accountCfg, 'file:///tmp/a.wav'), /API Key/);
    await assert.rejects(() => synthesizeSpeechWithDeepSeek(accountCfg, '你好'), /API Key/);

    const apiKeyCfg = makeConfig({ apiKey: 'sk-voice' });
    assert.equal(speechUnsupportedHint(apiKeyCfg), null);

    const text = await transcribeAudioWithDeepSeek(apiKeyCfg, 'file:///tmp/a.wav', {
      bytes: new Uint8Array([1, 2, 3, 4]),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ text: '测试语音转写' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    });
    assert.equal(text, '测试语音转写');

    const wav = await synthesizeSpeechWithDeepSeek(apiKeyCfg, '# 标题\n```ts\nconst x=1\n```\n正文朗读', {
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { text: string; voice_id: string; format: string };
        assert.equal(body.voice_id, 'stella');
        assert.equal(body.format, 'wav');
        assert.match(body.text, /代码段已略/);
        assert.match(body.text, /正文朗读/);
        return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
      }) as typeof fetch,
    });
    assert.deepEqual(Array.from(wav), [82, 73, 70, 70]);
    assert.equal(normalizeTextForTts('**加粗** [链接](https://a.b)'), '加粗 链接');
  });
});

describe('provider & Agent DeepSeek 扩展字段与服务端工具块', () => {
  it('streamChat 在非 DeepSeek 端点不透传 title/deepseek_web_search，file_id 按 type:file 序列化', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => {
        raw += String(c);
      });
      req.on('end', () => {
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '你好', title: '自动标题' }, finish_reason: 'stop' }],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const port = (server.address() as AddressInfo).port;
      let capturedTitle = '';
      const result = await streamChat(
        { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-1', model: 'm' },
        {
          messages: [
            {
              role: 'user',
              content: '总结文件',
              remoteFiles: [{ fileId: 'file-api-99', name: 'a.pdf', purpose: 'text_recognition' }],
            },
          ],
          generateTitle: true,
          useDeepSeekWebTools: true,
        },
        { onTitle: (t) => (capturedTitle = t) },
      );

      assert.equal(bodies.length, 1);
      assert.equal(bodies[0]?.title, undefined);
      assert.equal(bodies[0]?.tools, undefined);
      const sentContent = (bodies[0]?.messages as Array<{ content: unknown }>)[0]?.content as Array<
        Record<string, unknown>
      >;
      assert.deepEqual(sentContent[0], { type: 'file', file_id: 'file-api-99' });
      assert.equal(capturedTitle, '自动标题');
      assert.equal(result.title, '自动标题');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Agent 正确映射 server_tool_calls 与 url_citation 并更新会话标题', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-ds-agent-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: dir }) });
      const bash = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
      let appliedTitle = '';
      const events: Array<{ event: string; data: unknown }> = [];

      const agent = new Agent({
        model: makeConfig(),
        workspace: mount.workspace,
        bash,
        now: () => 1794807600000,
        stream: async (_cfg, opts, handlers) => {
          assert.equal(opts.generateTitle, true);
          assert.equal(opts.useDeepSeekWebTools, true);
          assert.ok((opts.tools ?? []).some((t) => t.name === 'web_search'));
          assert.ok((opts.tools ?? []).some((t) => t.name === 'web_fetch'));
          assert.match(String(opts.messages[0]?.content ?? ''), /当前日期 2026-11-/);
          handlers?.onServerToolCalls?.([
            {
              index: 0,
              calls: [
                {
                  id: 'srv_1',
                  type: 'deepseek_web_search',
                  status: 'completed',
                  action: { type: 'search', queries: ['DeepSeek API'] },
                  sources: [{ url: 'https://api-docs.deepseek.com', title: 'DeepSeek Docs' }],
                },
              ],
            },
          ]);
          handlers?.onText?.('这是搜索总结。');
          handlers?.onTitle?.('DeepSeek 新能力');
          return {
            text: '这是搜索总结。',
            thinking: '',
            toolCalls: [],
            title: 'DeepSeek 新能力',
            annotations: [{ url: 'https://api-docs.deepseek.com', title: 'DeepSeek Docs' }],
          };
        },
      });

      const session: StoredSession = {
        id: 's1',
        title: '新会话',
        presetId: 'light',
        workspaceId: 'local',
        createdAt: 1,
        updatedAt: 1,
        pinned: false,
        archived: false,
        permission: 'workspace-write',
        autoTitlePending: true,
        turns: [],
        history: [{ role: 'user', content: '查一下 DeepSeek 新能力' }],
      };

      const outcome = await agent.run(
        session,
        { sessionId: 's1', runId: 'r1', step: new AbortController(), abortKind: null, finished: false },
        {
          emit: (event, data) => events.push({ event, data }),
          requestApproval: async () => 'approve',
          askUser: async (q) => ({ id: q.id ?? 'q', selected: [] }),
          setStatus: () => undefined,
          persist: async () => undefined,
          onTitle: (t) => {
            appliedTitle = t;
          },
        },
      );

      assert.equal(outcome.reason, 'done');
      assert.equal(appliedTitle, 'DeepSeek 新能力');
      assert.equal(session.autoTitlePending, false);
      const turn = session.turns[0]!;
      const toolBlock = turn.blocks.find((b) => b.kind === 'tool');
      assert.ok(toolBlock && toolBlock.kind === 'tool');
      assert.equal(toolBlock.name, 'deepseek_web_search');
      assert.equal(toolBlock.state, 'done');
      const textBlock = turn.blocks.find((b) => b.kind === 'text');
      assert.ok(textBlock && textBlock.kind === 'text');
      assert.match(textBlock.text, /\[DeepSeek Docs\]\(https:\/\/api-docs\.deepseek\.com\)/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('LightHost 在 DeepSeek 渠道自动更新标题（通过 onTitle 回调）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-ds-host-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: join(dir, 'work') }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: join(dir, 'data') }));
      const bash = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
      const host = new LightHost({
        workspace: mount.workspace,
        dataFs,
        shell: bash,
        model: makeConfig(),
        stream: async (_cfg, _opts, handlers) => {
          handlers?.onText?.('回复正文');
          handlers?.onTitle?.('服务端精炼标题');
          return { text: '回复正文', thinking: '', toolCalls: [], title: '服务端精炼标题' };
        },
      });
      const events: string[] = [];
      host.onEvent((ev) => events.push(ev.event));
      const { session } = await host.request('sessions.create', { presetId: 'light' });
      await host.request('sessions.send', {
        sessionId: session.id,
        text: '这是一段很长很长很长的测试消息用于触发自动标题',
      });
      await new Promise((r) => setTimeout(r, 40));
      const detail = await host.request('sessions.get', { sessionId: session.id });
      assert.equal(detail.session.title, '服务端精炼标题');
      assert.ok(events.includes('session.updated'));
      host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('非 deepseek-flash 模型保留 web_search/web_fetch 且不注入 builtin；deepseek-flash 遇 400 自动退回普通工具流', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-ds-fallback-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: dir }) });
      const bash = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });

      // 1) deepseek-v4-pro 不应开启 useDeepSeekWebTools，且必须保留 web_search / web_fetch
      const proAgent = new Agent({
        model: makeConfig({ model: 'deepseek-v4-pro' }),
        workspace: mount.workspace,
        bash,
        stream: async (_cfg, opts) => {
          assert.equal(opts.useDeepSeekWebTools, undefined);
          assert.ok((opts.tools ?? []).some((t) => t.name === 'web_search'));
          assert.ok((opts.tools ?? []).some((t) => t.name === 'web_fetch'));
          return { text: '走客户端搜索', thinking: '', toolCalls: [] };
        },
      });
      const proSession: StoredSession = {
        id: 's-pro',
        title: '测试',
        presetId: 'light',
        workspaceId: 'local',
        createdAt: 1,
        updatedAt: 1,
        pinned: false,
        archived: false,
        permission: 'workspace-write',
        turns: [],
        history: [{ role: 'user', content: '查今日新闻' }],
      };
      const proOutcome = await proAgent.run(
        proSession,
        { sessionId: 's-pro', runId: 'r-pro', step: new AbortController(), abortKind: null, finished: false },
        {
          emit: () => undefined,
          requestApproval: async () => 'approve',
          askUser: async (q) => ({ id: q.id ?? 'q', selected: [] }),
          setStatus: () => undefined,
          persist: async () => undefined,
        },
      );
      assert.equal(proOutcome.reason, 'done');

      // 2) deepseek-flash 若首次带 useDeepSeekWebTools 收到 HTTP 400，本步应自动关闭内置工具重试一次
      const seenFlags: Array<boolean | undefined> = [];
      const fallbackAgent = new Agent({
        model: makeConfig({ model: 'deepseek-flash' }),
        workspace: mount.workspace,
        bash,
        stream: async (_cfg, opts) => {
          seenFlags.push(opts.useDeepSeekWebTools);
          if (opts.useDeepSeekWebTools) {
            throw new LightRequestError('bad_request', 'HTTP 400 invalid tool type', 400);
          }
          assert.ok((opts.tools ?? []).some((t) => t.name === 'web_search'));
          return { text: '回退成功', thinking: '', toolCalls: [] };
        },
      });
      const flashSession: StoredSession = {
        ...proSession,
        id: 's-flash',
        turns: [],
        history: [{ role: 'user', content: '查天气' }],
      };
      const flashOutcome = await fallbackAgent.run(
        flashSession,
        { sessionId: 's-flash', runId: 'r-flash', step: new AbortController(), abortKind: null, finished: false },
        {
          emit: () => undefined,
          requestApproval: async () => 'approve',
          askUser: async (q) => ({ id: q.id ?? 'q', selected: [] }),
          setStatus: () => undefined,
          persist: async () => undefined,
        },
      );
      assert.equal(flashOutcome.reason, 'done');
      assert.deepEqual(seenFlags, [true, undefined]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
