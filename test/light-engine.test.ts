import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { extractXlsxText } from '../app/src/engine/docs/xlsx';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import { LocalEngineClient } from '../app/src/engine/light/localClient';
import {
  isSearchAntiBotHtml,
  LIGHT_TOOLS,
  parseBaiduMobileSearchHtml,
  parseBingSearchHtml,
  parseDuckDuckGoHtml,
  parseQuarkSearchHtml,
  parseSoSearchHtml,
  toolsForPermission,
} from '../app/src/engine/light/tools';
import { setWebViewSearchHandler } from '../app/src/engine/light/webSearchBridge';
import { generateImage } from '../app/src/engine/light/image';
import { streamChat } from '../app/src/engine/light/provider';
import { setAppForeground } from '../app/src/lib/backgroundRecovery';
import {
  buildPlanPrompt,
  clearSessionPlanPending,
  consumeSessionNextTurnPlan,
  markSessionNextTurnPlan,
  PLAN_EXECUTE_PROMPT,
  stripPlanPromptPrefix,
} from '../app/src/lib/planMode';
import type { LightModelConfig, ToolCall } from '../app/src/engine/light/types';
import type { EngineEvent, FileRef } from '../app/src/protocol';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-palm-light-'));
  roots.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
});

interface FakeStep {
  text?: string;
  thinking?: string;
  toolCalls?: ToolCall[];
  error?: Error;
  /** 一直挂着，直到 abort（测试停止/插话） */
  waitForAbort?: boolean;
}

function call(name: string, args: Record<string, unknown>, id = `call_${name}`): ToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

/** 按顺序吐出预设的响应；用完之后重复最后一个 */
function fakeStream(steps: FakeStep[]) {
  let index = 0;
  const calls: Array<{ messages: StreamOptions['messages']; tools: string[] }> = [];
  const fn = async (
    _config: LightModelConfig,
    options: StreamOptions,
    handlers: StreamHandlers,
  ): Promise<StreamResult> => {
    const step = steps[Math.min(index, steps.length - 1)] as FakeStep;
    index += 1;
    calls.push({
      messages: options.messages,
      tools: (options.tools ?? []).map((tool) => tool.name),
    });
    if (step.waitForAbort) {
      await new Promise<void>((_resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      throw new Error('aborted');
    }
    if (step.error) throw step.error;
    if (step.thinking) handlers.onThinking?.(step.thinking);
    if (step.text) handlers.onText?.(step.text);
    return { text: step.text ?? '', thinking: step.thinking ?? '', toolCalls: step.toolCalls ?? [] };
  };
  return { fn: fn as unknown as (typeof import('../app/src/engine/light/provider'))['streamChat'], calls };
}

const MODEL: LightModelConfig = {
  baseURL: 'https://example.invalid/v1',
  apiKey: 'test-key',
  model: 'fake-model',
  providerName: 'Fake',
};

interface Harness {
  host: LightHost;
  workspaceRoot: string;
  dataRoot: string;
  client: LocalEngineClient;
  events: EngineEvent[];
  stream: ReturnType<typeof fakeStream>;
}

async function makeHost(
  steps: FakeStep[],
  options: {
    hostName?: string;
    dataRoot?: string;
    workspaceRoot?: string;
    model?: LightModelConfig;
  } = {},
): Promise<Harness> {
  const workspaceRoot = options.workspaceRoot ?? (await tempDir());
  const dataRoot = options.dataRoot ?? (await tempDir());
  const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workspaceRoot }) });
  const dataFs = await createDataSandbox(new NodeBackend({ root: dataRoot }));
  const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
  const stream = fakeStream(steps);
  const host = new LightHost({
    workspace: mount.workspace,
    shell,
    dataFs,
    model: options.model ?? MODEL,
    ...(options.hostName ? { hostName: options.hostName } : {}),
    maxSteps: 4,
    approvalTimeoutMs: 5_000,
    questionTimeoutMs: 5_000,
    stream: stream.fn,
  });
  const events: EngineEvent[] = [];
  host.onEvent((event) => events.push(event));
  const client = new LocalEngineClient(host);
  await client.connect();
  return { host, workspaceRoot, dataRoot, client, events, stream };
}

function nextEvent(harness: Harness, name: string): Promise<EngineEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待事件超时：${name}`)), 10_000);
    const off = harness.host.onEvent((event) => {
      if (event.event !== name) return;
      clearTimeout(timer);
      off();
      resolve(event);
    });
  });
}

async function createSession(harness: Harness, presetId = 'light'): Promise<string> {
  const { session } = await harness.client.request('sessions.create', { presetId, title: '测试会话' });
  return session.id;
}

describe('轻引擎 · 协议与流式', () => {
  it('capabilities 形状和真宿主一致', async () => {
    const harness = await makeHost([{ text: 'hi' }]);
    const caps = harness.client.caps;
    assert.ok(caps);
    assert.equal(caps.protocol, 1);
    assert.equal(caps.host.kind, 'phone');
    assert.ok(caps.actions.includes('steer'));
    assert.ok(caps.presets.some((preset) => preset.id === 'light'));
    assert.equal(caps.workspaces[0]?.root, '/workspace');
  });

  it('send：用户回合 + 流式文本 + run.finished(done)', async () => {
    const harness = await makeHost([{ thinking: '想一想…', text: '你好，我是轻引擎' }]);
    const sessionId = await createSession(harness);
    const finished = nextEvent(harness, 'run.finished');
    const accepted = await harness.client.request('sessions.send', { sessionId, text: '在吗' });
    assert.equal(accepted.accepted, true);
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    assert.equal(session.turns[0]?.role, 'user');
    assert.match(JSON.stringify(session.turns[0]?.blocks), /在吗/);
    const assistantText = session.turns
      .filter((turn) => turn.role === 'assistant')
      .flatMap((turn) => turn.blocks)
      .map((block) => (block.kind === 'text' ? block.text : ''))
      .join('');
    assert.match(assistantText, /你好，我是轻引擎/);
    assert.equal(session.permission, 'workspace-write');
    assert.equal(session.contract.fs?.[0]?.path, '/workspace');
  });

  it('/plan planOnly：模型请求里没有任何工具，且持久化的 Turn 带 plan 元数据', async () => {
    const harness = await makeHost([{ text: '1. 先读文件\n2. 再改代码' }]);
    const sessionId = await createSession(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: '帮我改这个脚本',
      planOnly: true,
    });
    await finished;
    assert.deepEqual(harness.stream.calls[0]?.tools, []);
    const system = harness.stream.calls[0]?.messages.find((message) => message.role === 'system');
    assert.match(typeof system?.content === 'string' ? system.content : '', /计划模式/);
    assert.match(typeof system?.content === 'string' ? system.content : '', /不要调用任何工具/);

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const assistantTurn = session.turns.find((t) => t.role === 'assistant');
    assert.equal(assistantTurn?.meta?.plan, true);
  });

  it('/plan 批准执行：剥离历史计划前缀、注入执行指令、恢复工具且不再标记为第二份计划', async () => {
    markSessionNextTurnPlan('s-clear-test');
    clearSessionPlanPending('s-clear-test');
    assert.equal(consumeSessionNextTurnPlan('s-clear-test'), false);
    assert.equal(stripPlanPromptPrefix(buildPlanPrompt('帮我写个脚本')), '帮我写个脚本');

    const harness = await makeHost([
      { text: '1. 先看工作区文件\n2. 再开始执行' },
      { text: '已经按计划执行完成。' },
    ]);
    const sessionId = await createSession(harness);

    const firstFinished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: buildPlanPrompt('帮我改这个脚本'),
      planOnly: true,
    });
    await firstFinished;

    const secondFinished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: PLAN_EXECUTE_PROMPT,
      planOnly: false,
    });
    await secondFinished;

    const secondCall = harness.stream.calls[1];
    assert.ok(secondCall);
    assert.ok((secondCall.tools?.length ?? 0) > 0, '批准执行后应恢复可用工具');
    const secondSystem = secondCall.messages.find((m) => m.role === 'system');
    assert.match(typeof secondSystem?.content === 'string' ? secondSystem.content : '', /用户已批准最终执行计划/);
    assert.match(typeof secondSystem?.content === 'string' ? secondSystem.content : '', /严禁再输出新版计划/);
    const firstUser = secondCall.messages.find((m) => m.role === 'user');
    assert.equal(firstUser?.content, '帮我改这个脚本');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const assistantTurns = session.turns.filter((t) => t.role === 'assistant');
    assert.equal(assistantTurns.length, 2);
    assert.equal(assistantTurns[0]?.meta?.plan, true);
    assert.equal(assistantTurns[1]?.meta?.plan, undefined);
  });

  it('轻引擎工具集：包含只读联网工具 web_search 与 web_fetch 且 read-only 可用', () => {
    const webSearch = LIGHT_TOOLS.find((tool) => tool.name === 'web_search');
    const webFetch = LIGHT_TOOLS.find((tool) => tool.name === 'web_fetch');
    assert.ok(webSearch, 'web_search 应在轻引擎工具列表中');
    assert.ok(webFetch, 'web_fetch 应在轻引擎工具列表中');
    assert.equal(webSearch?.needsApproval, undefined);
    assert.equal(webFetch?.needsApproval, undefined);
    const roNames = toolsForPermission('read-only').map((t) => t.name);
    assert.ok(roNames.includes('web_search'));
    assert.ok(roNames.includes('web_fetch'));

    const bingEncoded = Buffer.from('https://example.com/news/1').toString('base64url');
    const bingItems = parseBingSearchHtml(
      `<li class="b_algo"><h2><a href="/ck/a?!&&p=1&u=a1${bingEncoded}&ntb=1">测试<b>新闻</b></a></h2><div class="b_caption"><p>最新摘要 &amp; 详情</p></div></li>`,
      5,
    );
    assert.equal(bingItems.length, 1);
    assert.equal(bingItems[0]?.title, '测试 新闻');
    assert.equal(bingItems[0]?.url, 'https://example.com/news/1');
    assert.equal(bingItems[0]?.snippet, '最新摘要 & 详情');

    const ddgItems = parseDuckDuckGoHtml(
      `<div class="result"><a class="result__a" href="https://duckduckgo.com/l/?uddg=${encodeURIComponent('https://example.org/doc')}">DDG 标题</a><a class="result__snippet">说明正文</a></div>`,
      5,
    );
    assert.equal(ddgItems.length, 1);
    assert.equal(ddgItems[0]?.url, 'https://example.org/doc');
    assert.equal(ddgItems[0]?.snippet, '说明正文');

    const soItems = parseSoSearchHtml(
      [
        `<li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=abc" data-mdurl="https://news.qq.com/rain/a/123"><em>乌克兰</em>游戏开发商</a></h3><p class="res-desc">最新报道 &amp; 详情</p></li>`,
        `<li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=only-redirect">无真实链接条目</a></h3><p class="res-desc">应跳过</p></li>`,
      ].join(''),
      5,
    );
    assert.equal(soItems.length, 1);
    assert.equal(soItems[0]?.title, '乌克兰 游戏开发商');
    assert.equal(soItems[0]?.url, 'https://news.qq.com/rain/a/123');
    assert.equal(soItems[0]?.snippet, '最新报道 & 详情');
  });

  it('sessions.compact：较早历史压成摘要，最近消息保留', async () => {
    const steps = Array.from({ length: 14 }, (_, index) => ({ text: `回复 ${index}` }));
    const harness = await makeHost(steps);
    const sessionId = await createSession(harness);
    for (let index = 0; index < 14; index += 1) {
      const finished = nextEvent(harness, 'run.finished');
      await harness.client.request('sessions.send', { sessionId, text: `消息 ${index}` });
      await finished;
    }
    const compacted = await harness.client.request('sessions.compact', { sessionId });
    assert.equal(compacted.compacted, true);
    assert.ok(compacted.removed > 0);
    const detail = await harness.client.request('sessions.get', { sessionId });
    assert.ok(detail.session.turns.length >= 2, '界面历史不能被压掉');
  });

  it('会话落盘：换一个 host 还能读到', async () => {
    const first = await makeHost([{ text: '记住了' }]);
    const sessionId = await createSession(first);
    const finished = nextEvent(first, 'run.finished');
    await first.client.request('sessions.send', { sessionId, text: '写点东西' });
    await finished;

    const second = await makeHost([{ text: 'x' }], { dataRoot: first.dataRoot, workspaceRoot: first.workspaceRoot });
    const { sessions } = await second.client.request('sessions.list', {});
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.id, sessionId);
    const detail = await second.client.request('sessions.get', { sessionId });
    assert.ok(detail.session.turns.length >= 2);
  });
});

describe('轻引擎 · 工具与审批', () => {
  it('bash 工具：先弹审批，批准后真的在工作区执行', async () => {
    const harness = await makeHost([
      { toolCalls: [call('bash', { command: 'mkdir -p out && echo from-bash > out/a.txt' })] },
      { text: '写好了' },
    ]);
    const sessionId = await createSession(harness);

    const approval = nextEvent(harness, 'approval.requested');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '建个文件' });

    const requested = await approval;
    const card = requested.data as { approval: { id: string; title: string; command?: string } };
    assert.equal(card.approval.title, '执行命令');
    assert.match(card.approval.command ?? '', /from-bash/);

    // 还没批准：文件不应该存在
    assert.equal(existsSync(join(harness.workspaceRoot, 'out/a.txt')), false);

    await harness.client.request('approvals.resolve', { approvalId: card.approval.id, decision: 'approve' });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const fs = await createWorkspaceMount({ backend: new NodeBackend({ root: harness.workspaceRoot }) });
    assert.equal(await fs.workspace.readFile('/out/a.txt'), 'from-bash\n');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const toolBlocks = session.turns.flatMap((turn) => turn.blocks).filter((block) => block.kind === 'tool');
    assert.equal(toolBlocks.length, 1);
    const toolBlock = toolBlocks[0] as { state: string; detail?: string };
    assert.equal(toolBlock.state, 'done');
  });

  it('文档工具：批准后生成 xlsx，工具结果回灌给模型', async () => {
    const harness = await makeHost([
      {
        toolCalls: [
          call('create_xlsx', {
            path: 'docs/真机表.xlsx',
            sheets: [{ name: '真机表', rows: [['项目', '数值'], ['自检', 47]] }],
          }),
        ],
      },
      { text: '表格好了' },
    ]);
    const sessionId = await createSession(harness);

    const approval = nextEvent(harness, 'approval.requested');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '做个表' });
    const requested = await approval;
    const card = requested.data as { approval: { id: string; title: string; command?: string } };
    assert.equal(card.approval.title, '生成 Excel 表格');
    assert.match(card.approval.command ?? '', /真机表\.xlsx/);

    await harness.client.request('approvals.resolve', { approvalId: card.approval.id, decision: 'approve' });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const bytes = await readFile(join(harness.workspaceRoot, 'docs/真机表.xlsx'));
    assert.equal(bytes.subarray(0, 2).toString('utf8'), 'PK');
    const text = await extractXlsxText(new Uint8Array(bytes));
    assert.match(text, /真机表/);
    assert.match(text, /自检 \| 47/);

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const toolMessage = session.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool' && block.name === 'create_xlsx');
    assert.equal((toolMessage as { state: string }).state, 'done');
  });

  it('拒绝审批：工具不执行，模型收到的是拒绝', async () => {
    const harness = await makeHost([
      { toolCalls: [call('bash', { command: 'echo should-not-run > blocked.txt' })] },
      { text: '好，那我不写了' },
    ]);
    const sessionId = await createSession(harness);

    const approval = nextEvent(harness, 'approval.requested');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '写文件' });
    const requested = await approval;
    const approvalId = (requested.data as { approval: { id: string } }).approval.id;
    await harness.client.request('approvals.resolve', { approvalId, decision: 'reject' });
    await finished;

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const toolMessages = session.turns.flatMap((turn) => turn.blocks).filter((block) => block.kind === 'tool');
    assert.equal((toolMessages[0] as { state: string }).state, 'error');

    const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: harness.workspaceRoot }) });
    assert.equal(await mount.workspace.exists('/blocked.txt'), false);
  });

  it('ask_user_question：问题卡片 → 回答进入工具结果', async () => {
    const harness = await makeHost([
      {
        toolCalls: [
          call('ask_user_question', {
            questions: [
              {
                id: 'q1',
                header: '选个格式',
                question: '纪要要什么格式？',
                options: [{ label: 'Markdown' }, { label: 'Word' }],
              },
            ],
          }),
        ],
      },
      { text: '好的，用 Markdown' },
    ]);
    const sessionId = await createSession(harness);

    const requested = nextEvent(harness, 'approval.requested');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '写个纪要' });
    const event = await requested;
    const approval = (event.data as { approval: { id: string; kind: string; questionId?: string; options?: unknown[] } })
      .approval;
    assert.equal(approval.kind, 'question');
    assert.equal(approval.questionId, 'q1');
    assert.equal(approval.options?.length, 2);

    await harness.client.request('questions.answer', {
      sessionId,
      callId: approval.id,
      answers: [{ id: 'q1', selected: ['Markdown'] }],
    });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const toolMessage = session.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool' && block.name === 'ask_user_question');
    assert.ok(toolMessage);
    assert.match(JSON.stringify(session.turns), /Markdown/);
  });

  it('read-only 预设：工具表里没有 bash，模型硬要调用会报错', async () => {
    const harness = await makeHost([
      { toolCalls: [call('bash', { command: 'echo nope' })] },
      { text: '权限不允许' },
    ]);
    const sessionId = await createSession(harness, 'reader');

    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '跑个命令' });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    assert.equal(session.permission, 'read-only');
    const toolBlock = session.turns.flatMap((turn) => turn.blocks).find((block) => block.kind === 'tool');
    assert.equal((toolBlock as { state: string }).state, 'error');
    assert.match((toolBlock as { detail?: string }).detail ?? '', /没有这个工具/);
  });
});

describe('轻引擎 · 停止与插话', () => {
  it('stop：中断模型调用，run.finished(stopped)', async () => {
    const harness = await makeHost([{ waitForAbort: true }]);
    const sessionId = await createSession(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '慢慢想' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.client.request('sessions.stop', { sessionId });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'stopped');
  });

  it('steer：打断当前一步，带着新消息继续同一个 run', async () => {
    const harness = await makeHost([{ waitForAbort: true }, { text: '按你说的改' }]);
    const sessionId = await createSession(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '先写一版' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.client.request('sessions.steer', { sessionId, text: '换成英文' });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'done');

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const userTexts = session.turns
      .filter((turn) => turn.role === 'user')
      .map((turn) => (turn.blocks[0] as { kind: string; text?: string }).text ?? '');
    assert.deepEqual(userTexts, ['先写一版', '换成英文']);
    const assistantText = session.turns
      .filter((turn) => turn.role === 'assistant')
      .flatMap((turn) => turn.blocks)
      .map((block) => (block.kind === 'text' ? block.text : ''))
      .join('');
    assert.match(assistantText, /按你说的改/);
  });

  it('停止时挂着的审批会被拒绝，agent 不会卡死', async () => {
    const harness = await makeHost([
      { toolCalls: [call('bash', { command: 'echo x' })] },
      { text: '好' },
    ]);
    const sessionId = await createSession(harness);
    const approval = nextEvent(harness, 'approval.requested');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '执行' });
    await approval;
    await harness.client.request('sessions.stop', { sessionId });
    const done = await finished;
    assert.equal((done.data as { reason: string }).reason, 'stopped');
    const { approvals } = await harness.client.request('approvals.list', { sessionId });
    assert.equal(approvals.length, 0);
  });
});

describe('LocalEngineClient', () => {
  it('connect / request / 事件 / 关闭', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    const sessionId = await createSession(harness);
    const seen: string[] = [];
    const off = harness.client.on('run.finished', () => seen.push('finished'));
    const anyOff = harness.client.onAny((event) => {
      if (event.event === 'run.started') seen.push('started');
    });
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: 'hi' });
    await finished;
    off();
    anyOff();
    assert.deepEqual(seen, ['started', 'finished']);
    assert.equal(harness.client.connectionState, 'connected');
    harness.client.close();
    assert.equal(harness.client.connectionState, 'closed');
    await assert.rejects(harness.client.request('sessions.list', {}), /还没连上/);
  });

  it('providers.list 显示单渠道；discover 用当前 Key 拉 /models（M2.5）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    const { providers } = await harness.client.request('providers.list', {});
    assert.equal(providers.length, 1);
    assert.equal(providers[0]?.baseURL, MODEL.baseURL);
    assert.equal(providers[0]?.configured, true);
    assert.equal(providers[0]?.models[0]?.id, MODEL.model);

    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify({ data: [{ id: 'fake-model', context_window: 65536 }, { id: 'fake-model-2' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    try {
      const { models } = await harness.client.request('providers.discover', {
        baseURL: MODEL.baseURL,
        api: 'openai-completions',
      });
      assert.deepEqual(models.map((model) => model.id), ['fake-model', 'fake-model-2']);
      assert.equal(calls[0]?.url, `${MODEL.baseURL}/models`);
      // 没填新 Key、Base URL 没变：沿用当前渠道的 Key
      assert.equal(calls[0]?.headers.Authorization, 'Bearer test-key');
    } finally {
      globalThis.fetch = original;
    }

    await assert.rejects(
      harness.client.request('providers.discover', { baseURL: MODEL.baseURL, api: 'anthropic-messages' }),
      (error: unknown) => (error as { code?: string }).code === 'unsupported',
    );
  });

  it('未实现的方法返回 unsupported 而不是假装成功', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    await assert.rejects(harness.client.request('providers.save', { mode: 'custom', id: 'x', baseURL: 'https://x', api: 'openai-completions', models: [] }), (error: unknown) => {
      return (error as { code?: string }).code === 'unsupported';
    });
  });

  it('fs.list 列出工作区目录和文件大小，越界路径报错（U8）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    await mkdir(join(harness.workspaceRoot, 'docs'), { recursive: true });
    await writeFile(join(harness.workspaceRoot, 'docs', 'a.txt'), 'hello');

    const root = await harness.client.request('fs.list', { path: '/' });
    assert.equal(root.path, '/');
    const docs = root.entries.find((entry) => entry.name === 'docs');
    assert.equal(docs?.kind, 'dir');

    const inner = await harness.client.request('fs.list', { path: '/docs' });
    const file = inner.entries.find((entry) => entry.name === 'a.txt');
    assert.equal(file?.kind, 'file');
    assert.equal(file?.size, 5);

    await assert.rejects(
      harness.client.request('fs.list', { path: '/nope' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
  });

  it('fs.rename / fs.delete 改工作区文件，根目录拒绝（U8）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    await mkdir(join(harness.workspaceRoot, 'docs'), { recursive: true });
    await writeFile(join(harness.workspaceRoot, 'docs', 'a.txt'), 'hello');

    await harness.client.request('fs.rename', { path: '/docs/a.txt', to: '/docs/b.txt' });
    const renamed = await harness.client.request('fs.list', { path: '/docs' });
    assert.equal(renamed.entries.some((entry) => entry.name === 'a.txt'), false);
    assert.equal(renamed.entries.find((entry) => entry.name === 'b.txt')?.size, 5);

    await harness.client.request('fs.delete', { path: '/docs/b.txt' });
    const after = await harness.client.request('fs.list', { path: '/docs' });
    assert.equal(after.entries.some((entry) => entry.name === 'b.txt'), false);

    await assert.rejects(
      harness.client.request('fs.delete', { path: '/' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
    await assert.rejects(
      harness.client.request('fs.rename', { path: '/docs', to: '/' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
  });

  it('shell.run 只读终端：pwd/echo 可跑，写操作被拒（U8）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    const pwd = await harness.client.request('shell.run', { command: 'pwd' });
    assert.equal(pwd.exitCode, 0);
    assert.equal(pwd.stdout.trim(), '/workspace');

    const echo = await harness.client.request('shell.run', { command: 'echo hello' });
    assert.equal(echo.exitCode, 0);
    assert.equal(echo.stdout.trim(), 'hello');

    const ls = await harness.client.request('shell.run', { command: 'ls' });
    assert.equal(ls.exitCode, 0);

    const write = await harness.client.request('shell.run', {
      command: 'echo x > /workspace/terminal-write.txt',
    });
    assert.notEqual(write.exitCode, 0);
    assert.match(write.stderr, /read-only|EACCES/i);

    const listing = await harness.client.request('fs.list', { path: '/' });
    assert.equal(listing.entries.some((entry) => entry.name === 'terminal-write.txt'), false);

    await assert.rejects(
      harness.client.request('shell.run', { command: '   ' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
  });

  it('运行中再发消息排队，当前 run 结束后自动开始下一轮（E2）', async () => {
    const harness = await makeHost([{ waitForAbort: true }, { text: '排队回复' }]);
    const sessionId = await createSession(harness);
    await harness.client.request('sessions.send', { sessionId, text: '第一轮' });
    await new Promise((resolve) => setTimeout(resolve, 40));

    const queued = await harness.client.request('sessions.send', { sessionId, text: '第二轮' });
    assert.equal(queued.queued, true);

    const finished: string[] = [];
    const off = harness.host.onEvent((event) => {
      if (event.event === 'run.finished') finished.push(event.event);
    });
    await harness.client.request('sessions.stop', { sessionId });
    const deadline = Date.now() + 10_000;
    while (finished.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    off();
    assert.equal(finished.length, 2, '排队消息没有自动开始下一轮');

    const detail = await harness.client.request('sessions.get', { sessionId });
    const replied = detail.session.turns.some((turn) =>
      turn.blocks.some((block) => block.kind === 'text' && block.text.includes('排队回复')),
    );
    assert.equal(replied, true, '第二轮没有生成回复');
  });

  it('sessions.pin 后 summary 带 pinned（U6 置顶分组）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    const sessionId = await createSession(harness);
    await harness.client.request('sessions.pin', { sessionId, pinned: true });
    const pinnedList = await harness.client.request('sessions.list', {});
    assert.equal(pinnedList.sessions.find((session) => session.id === sessionId)?.pinned, true);

    await harness.client.request('sessions.pin', { sessionId, pinned: false });
    const normalList = await harness.client.request('sessions.list', {});
    assert.equal(normalList.sessions.find((session) => session.id === sessionId)?.pinned, false);
  });

  it('sessions.search 搜会话正文并返回片段（E3）', async () => {
    const harness = await makeHost([{ text: '你好，这是关于 python 的回复。' }]);
    const sessionId = await createSession(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', { sessionId, text: '聊聊 python' });
    await finished;

    const { results } = await harness.client.request('sessions.search', { query: 'python' });
    assert.equal(results.length, 1);
    assert.equal(results[0]?.sessionId, sessionId);
    assert.match(results[0]?.snippet ?? '', /python/i);
    assert.ok((results[0]?.matches ?? 0) >= 1);

    await assert.rejects(
      harness.client.request('sessions.search', { query: '   ' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
  });

  it('sessions.delete 删除会话，运行中的会话拒绝删除（E3）', async () => {
    const harness = await makeHost([{ text: 'ok' }]);
    const a = await createSession(harness);
    const b = await createSession(harness);
    await harness.client.request('sessions.delete', { sessionId: a });
    const list = await harness.client.request('sessions.list', {});
    assert.equal(list.sessions.some((session) => session.id === a), false);
    assert.equal(list.sessions.some((session) => session.id === b), true);

    const busy = await makeHost([{ waitForAbort: true }]);
    const running = await createSession(busy);
    await busy.client.request('sessions.send', { sessionId: running, text: '慢慢跑' });
    await new Promise((resolve) => setTimeout(resolve, 40));
    await assert.rejects(
      busy.client.request('sessions.delete', { sessionId: running }),
      (error: unknown) => (error as { code?: string }).code === 'bad_request',
    );
    await busy.client.request('sessions.stop', { sessionId: running });
  });
});

describe('轻引擎 · 图片视觉（M2.4）', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  async function seedImage(
    harness: Harness,
    name = 'tiny.png',
    bytes = PNG,
  ): Promise<FileRef> {
    await mkdir(join(harness.workspaceRoot, 'uploads'), { recursive: true });
    await writeFile(join(harness.workspaceRoot, 'uploads', name), bytes);
    return {
      path: `/data/user/0/cool.cnb.dshpalm/files/workspace/uploads/${name}`,
      relPath: `uploads/${name}`,
      name,
      mime: 'image/png',
      bytes: bytes.length,
      hash: 'test-hash',
    };
  }

  it('视觉模型：图片作为 image_url 发给模型，历史只存路径', async () => {
    const harness = await makeHost([{ text: '看到了' }], {
      model: { ...MODEL, model: 'gpt-4o' },
    });
    const sessionId = await createSession(harness);
    const image = await seedImage(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: '看看这张图',
      files: [image],
    });
    await finished;

    const user = harness.stream.calls[0]?.messages.find((message) => message.role === 'user');
    assert.ok(user);
    assert.equal(user.images?.length, 1);
    assert.match(user.images?.[0] ?? '', /^data:image\/png;base64,/);

    const { session } = await harness.client.request('sessions.get', { sessionId });
    const userTurn = session.turns.find((turn) => turn.role === 'user');
    assert.match(JSON.stringify(userTurn?.blocks), /视觉输入/);

    const handoff = await harness.client.request('sessions.handoff', {
      sessionId,
      reason: 'test',
    });
    assert.equal(JSON.stringify(handoff).includes('data:image'), false);
    const raw = await readFile(join(harness.dataRoot, 'sessions', `${sessionId}.json`), 'utf8');
    assert.equal(raw.includes('data:image'), false);
    assert.match(raw, /uploads\/tiny\.png/);
  });

  it('非视觉模型：不发 image_url，正文明确提示只保留路径', async () => {
    const harness = await makeHost([{ text: '收到' }], {
      model: { ...MODEL, model: 'deepseek-chat' },
    });
    const sessionId = await createSession(harness);
    const image = await seedImage(harness);
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: '看看这张图',
      files: [image],
    });
    await finished;

    const user = harness.stream.calls[0]?.messages.find((message) => message.role === 'user');
    assert.ok(user);
    assert.equal(user.images, undefined);
    assert.match(String(user.content), /未解析/);
    assert.match(String(user.content), /当前模型未声明视觉能力/);
  });

  it('超过视觉上限的图片降级为路径，不发送 image_url', async () => {
    const harness = await makeHost([{ text: '收到' }], {
      model: { ...MODEL, model: 'gpt-4o' },
    });
    const sessionId = await createSession(harness);
    const image = await seedImage(harness, 'huge.png');
    const finished = nextEvent(harness, 'run.finished');
    await harness.client.request('sessions.send', {
      sessionId,
      text: '看看大图',
      files: [{ ...image, bytes: 17 * 1024 * 1024 }],
    });
    await finished;

    const user = harness.stream.calls[0]?.messages.find((message) => message.role === 'user');
    assert.ok(user);
    assert.equal(user.images, undefined);
    assert.match(String(user.content), /视觉上限/);
  });
});

describe('Search resilience & background recovery', () => {
  it('识别 360 / 百度 / 搜狗反爬拦截页，并正确解析百度移动/360移动/夸克搜索结果', () => {
    assert.equal(isSearchAntiBotHtml('<title>访问异常页面</title>'), true);
    assert.equal(isSearchAntiBotHtml('<script src="https://wappass.baidu.com/static/"></script>'), true);
    assert.equal(isSearchAntiBotHtml('https://www.sogou.com/antispider/?from=%2Fcaptcha%2F'), true);
    assert.equal(isSearchAntiBotHtml('<html><body>正常搜索结果页</body></html>'), false);

    const baiduHtml = `
      <div class="c-result result" data-log="{&quot;mu&quot;:&quot;https://example.com/news/1&quot;,&quot;order&quot;:1}">
        <h3>AI 最新进展</h3>
        <div class="c-abstract">这是一条来自百度移动端的真实摘要。</div>
      </div>
    `;
    const baiduItems = parseBaiduMobileSearchHtml(baiduHtml, 5);
    assert.equal(baiduItems.length, 1);
    assert.equal(baiduItems[0]?.title, 'AI 最新进展');
    assert.equal(baiduItems[0]?.url, 'https://example.com/news/1');
    assert.match(baiduItems[0]?.snippet ?? '', /真实摘要/);

    const soMobileHtml = `
      <div class="g-card res-list">
        <h3><a href="https://m.so.com/jump?u=https%3A%2F%2Fdocs.example.org%2Fguide">开发指南</a></h3>
        <p class="res-desc">移动端 360 搜索跳转链接解码</p>
      </div>
    `;
    const soItems = parseSoSearchHtml(soMobileHtml, 5);
    assert.equal(soItems.length, 1);
    assert.equal(soItems[0]?.url, 'https://docs.example.org/guide');

    const quarkHtml = `
      <div class="sc">
        <h3><a data-url="https://quark-target.example.net/doc" href="https://quark.sm.cn/redirect">夸克文档</a></h3>
        <p>夸克结果摘要</p>
      </div>
    `;
    const quarkItems = parseQuarkSearchHtml(quarkHtml, 5);
    assert.equal(quarkItems.length, 1);
    assert.equal(quarkItems[0]?.url, 'https://quark-target.example.net/doc');
  });

  it('web_search 在 HTTP 遭遇反爬时自动退回 WebView 桥接并格式化结果', async () => {
    const webSearch = LIGHT_TOOLS.find((t) => t.name === 'web_search');
    assert.ok(webSearch);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response('<html><title>访问异常页面</title></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;
    setWebViewSearchHandler(async (query, limit) => ({
      source: '百度搜索(WebView)',
      items: [
        {
          title: `${query} 权威条目`,
          url: 'https://example.com/webview-hit',
          snippet: `限制 ${limit} 条下的真实浏览结果`,
        },
      ],
    }));

    try {
      const result = await webSearch.execute(
        { query: 'Gemini 2.5', max_results: 3 },
        {
          fs: {} as never,
          bash: {} as never,
          permission: 'workspace-write',
          requestApproval: async () => 'approve',
          askUser: async () => ({ id: 'q', selected: [] }),
          signal: new AbortController().signal,
        },
      );
      assert.match(result, /来源：百度搜索\(WebView\)/);
      assert.match(result, /https:\/\/example\.com\/webview-hit/);
    } finally {
      globalThis.fetch = originalFetch;
      setWebViewSearchHandler(null);
    }
  });

  it('生图在后台断网中断时不立刻失败，切回前台后自动重试一次并成功', async () => {
    const originalFetch = globalThis.fetch;
    // 最小 1x1 PNG base64
    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    let attempt = 0;
    globalThis.fetch = (async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError('Network request failed');
      }
      return new Response(JSON.stringify({ data: [{ b64_json: tinyPngB64 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    setAppForeground(false);
    try {
      let settled = false;
      const pending = generateImage(
        { baseURL: 'https://img.example.com/v1', model: 'flux', apiKey: 'k' },
        '一只小猫',
      ).then((res) => {
        settled = true;
        return res;
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(settled, false, '后台中断期间应挂起等待回到前台，而非提前失败');
      setAppForeground(true);
      const image = await pending;
      assert.equal(attempt, 2);
      assert.equal(image.mime, 'image/png');
      assert.ok(image.bytes.length > 0);
    } finally {
      globalThis.fetch = originalFetch;
      setAppForeground(true);
    }
  });

  it('LightHost 启动加载落盘会话时将遗留 streaming 回合收敛为可重试 error', async () => {
    const dataRoot = await tempDir();
    const workspaceRoot = await tempDir();
    const sessionsDir = join(dataRoot, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(
      join(sessionsDir, 'stale-1.json'),
      JSON.stringify({
        id: 'stale-1',
        title: '被系统杀死的生图',
        presetId: 'standard',
        workspaceId: 'light-local',
        hostId: 'light',
        status: 'idle',
        updatedAt: 1000,
        unread: 0,
        preview: '',
        turns: [
          {
            id: 'turn-1',
            role: 'assistant',
            status: 'streaming',
            createdAt: 1000,
            blocks: [{ kind: 'text', id: 'b1', text: '正在生成图片…' }],
          },
        ],
        history: [],
        permission: 'workspace-write',
        contract: { tools: ['generate_image'], net: 'allow' },
      }),
      'utf8',
    );

    const harness = await makeHost([], { dataRoot, workspaceRoot });
    const { session } = await harness.client.request('sessions.get', { sessionId: 'stale-1' });
    const recoveredTurn = session.turns[0];
    assert.equal(recoveredTurn?.status, 'error');
    const joined = recoveredTurn?.blocks
      .map((b) => (b.kind === 'text' ? b.text : ''))
      .join('');
    assert.match(joined ?? '', /系统回收/);
  });

  it('默认 maxSteps 大于 8，多轮搜索/抓取不再轻易触发超过最大步数（8）', async () => {
    const steps: FakeStep[] = Array.from({ length: 12 }, (_, idx) =>
      idx < 10
        ? { toolCalls: [call('list_dir', { path: '.' }, `call_${idx}`)] }
        : { text: '11 步后顺利汇总完成' },
    );
    const harness = await makeHost([], {});
    // 使用默认 maxSteps（未显式传 maxSteps）验证不再卡在 8 步
    const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: harness.workspaceRoot }) });
    const dataFs = await createDataSandbox(new NodeBackend({ root: harness.dataRoot }));
    let index = 0;
    const defaultHost = new LightHost({
      workspace: mount.workspace,
      shell: new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() }),
      dataFs,
      stream: (async () => {
        const current = steps[Math.min(index, steps.length - 1)]!;
        index += 1;
        return { text: current.text ?? '', thinking: '', toolCalls: current.toolCalls ?? [] };
      }) as unknown as (typeof import('../app/src/engine/light/provider'))['streamChat'],
      model: MODEL,
    });
    const { session } = await defaultHost.request('sessions.create', { presetId: 'standard' });
    const finished = new Promise<EngineEvent<'run.finished'>>((resolve) => {
      const off = defaultHost.onEvent((ev) => {
        if (ev.event === 'run.finished') {
          off();
          resolve(ev as EngineEvent<'run.finished'>);
        }
      });
    });
    await defaultHost.request('sessions.send', { sessionId: session.id, text: '跑 11 步任务' });
    const done = await finished;
    assert.equal(done.data.reason, 'done');
    assert.equal(index, 11);
  });

  it('streamChat 在后台开流前断网时不直接失败，切回前台后自动重试成功', async () => {
    const originalFetch = globalThis.fetch;
    let attempt = 0;
    globalThis.fetch = (async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('Network request failed');
      const sse = [
        'data: {"choices":[{"delta":{"content":"后台切回恢复"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;

    setAppForeground(false);
    try {
      let finished = false;
      const run = streamChat(MODEL, { messages: [{ role: 'user', content: 'hi' }] }).then((r) => {
        finished = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(finished, false);
      setAppForeground(true);
      const res = await run;
      assert.equal(attempt, 2);
      assert.equal(res.text, '后台切回恢复');
    } finally {
      globalThis.fetch = originalFetch;
      setAppForeground(true);
    }
  });
});
