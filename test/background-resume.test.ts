import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  onForegroundResume,
  resetBackgroundRecoveryForTests,
  setAppForeground,
  wasBackgroundedSince,
} from '../app/src/lib/backgroundRecovery';
import { EngineClient, type EngineTransport } from '../app/src/lib/client';
import { LightRequestError } from '../app/src/lib/errors';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import { LocalEngineClient } from '../app/src/engine/light/localClient';
import { DEEPSEEK_DEFAULT } from '../app/src/engine/light/config';
import { toolByName } from '../app/src/engine/light/tools';
import { setWebViewSearchHandler } from '../app/src/engine/light/webSearchBridge';
import type { LightModelConfig } from '../app/src/engine/light/types';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';
import { Store } from '../app/src/state/store';
import type { Capabilities, EngineEvent, SessionDetail } from '../app/src/protocol';

const CAPS: Capabilities = {
  protocol: 1,
  host: { id: 'host-test', name: 'test-full', engineVersion: '0.2.21', platform: 'linux', kind: 'phone' },
  events: [],
  actions: [],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

describe('后台切回全模式恢复（轻 / 完整·临时 / 完整·待回轻 / 完整）', () => {
  it('backgroundRecovery：准确记录切后台时间戳并通知 onForegroundResume', () => {
    resetBackgroundRecoveryForTests();
    const start = 10_000;
    assert.equal(wasBackgroundedSince(start), false);
    let resumedCount = 0;
    const unsub = onForegroundResume(() => {
      resumedCount += 1;
    });
    setAppForeground(false, 12_000);
    assert.equal(wasBackgroundedSince(start), true);
    assert.equal(resumedCount, 0);
    setAppForeground(true, 18_000);
    assert.equal(resumedCount, 1);
    // 即使已经回到前台，start 之后曾切后台依然返回 true（避免回前台后才触发超时被跳过）
    assert.equal(wasBackgroundedSince(start), true);
    assert.equal(wasBackgroundedSince(20_000), false);
    unsub();
    resetBackgroundRecoveryForTests();
  });

  it('轻引擎：已输出半截文本后在后台断流，回前台后保留已输出内容并无缝自动续写完成', async () => {
    resetBackgroundRecoveryForTests();
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-bg-ws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-bg-data-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));
      const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });

      let callCount = 0;
      const seenUserPrompts: string[] = [];
      const streamImpl = async (
        _config: LightModelConfig,
        options: StreamOptions,
        handlers: StreamHandlers,
      ): Promise<StreamResult> => {
        callCount += 1;
        const lastUser = [...options.messages].reverse().find((m) => m.role === 'user');
        if (typeof lastUser?.content === 'string') seenUserPrompts.push(lastUser.content);
        if (callCount === 1) {
          handlers.onText?.('前半段分析已经生成');
          // 模拟切到后台再切回前台后，半开 Socket 触发超时
          setAppForeground(false, Date.now());
          setAppForeground(true, Date.now() + 10);
          throw new LightRequestError('timeout', '模型响应超时');
        }
        handlers.onText?.('，这是紧接上文续写的后半段结论。');
        return { text: '，这是紧接上文续写的后半段结论。', thinking: '', toolCalls: [] };
      };

      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { ...DEEPSEEK_DEFAULT, apiKey: 'sk-test' },
        stream: streamImpl as unknown as (typeof import('../app/src/engine/light/provider'))['streamChat'],
      });
      const client = new LocalEngineClient(host);
      await client.connect();
      const { session } = await client.request('sessions.create', {
        presetId: 'light',
        title: '后台续写验证',
      });

      const finished = new Promise<string>((resolve) => {
        const unsub = client.on('run.finished', (d) => {
          if (d.sessionId === session.id) {
            unsub();
            resolve(d.reason);
          }
        });
      });

      await client.request('sessions.send', { sessionId: session.id, text: '帮我写一份长报告' });
      const reason = await finished;
      assert.equal(reason, 'done');
      assert.equal(callCount, 2);
      assert.ok(seenUserPrompts[1]?.includes('紧接上面已经输出的内容继续完成'));

      const { session: detail } = await client.request('sessions.get', { sessionId: session.id });
      const assistantTexts = detail.turns
        .filter((t) => t.role === 'assistant')
        .flatMap((t) => t.blocks.filter((b) => b.kind === 'text').map((b) => b.text))
        .join('');
      assert.ok(assistantTexts.includes('前半段分析已经生成'));
      assert.ok(assistantTexts.includes('这是紧接上文续写的后半段结论'));
      client.close();
    } finally {
      resetBackgroundRecoveryForTests();
      await rm(wsDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('EngineClient.verifyOrReconnect：半开死 WebSocket 探活超时后立即强断重连', async () => {
    let created = 0;
    let firstClosed = false;
    class FakeWs {
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: unknown) => void) | null = null;
      readonly idx: number;
      constructor(_url: string) {
        created += 1;
        this.idx = created;
        setTimeout(() => this.onopen?.({}), 5);
      }
      send(raw: string): void {
        const msg = JSON.parse(raw) as { id: string; method: string };
        // 第 1 条连接在首次握手后模拟进入后台变成“半开死连接”，后续请求永不回包
        if (this.idx === 1 && msg.id !== 'r1') return;
        setTimeout(() => {
          this.onmessage?.({
            data: JSON.stringify({ type: 'res', v: 1, id: msg.id, ok: true, result: CAPS }),
          });
        }, 5);
      }
      close(): void {
        if (this.idx === 1) firstClosed = true;
      }
    }

    const client = new EngineClient({
      url: 'ws://127.0.0.1:8788/ws',
      webSocketImpl: FakeWs as unknown as new (url: string) => never,
      requestTimeoutMs: 5_000,
    });
    await client.connect();
    assert.equal(created, 1);

    const recovered = await client.verifyOrReconnect(60);
    assert.equal(recovered, true);
    assert.equal(firstClosed, true);
    assert.equal(created, 2);
    client.close();
  });

  it('Store.onAppForeground：完整模式后台僵尸流探测超时后自动 stop + 续写，且不会重置 lastStreamActivityAt', async () => {
    resetBackgroundRecoveryForTests();
    const stoppedIds: string[] = [];
    const sentTexts: string[] = [];
    let verifyCalled = 0;
    const baseDetail: SessionDetail = {
      id: 'full-1',
      title: '完整后台卡住测试',
      presetId: 'standard',
      contract: { engine: 'full', level: 'full' } as unknown as SessionDetail['contract'],
      workspaceId: 'ws-1',
      hostId: 'host-test',
      unread: 0,
      preview: '第一章：背景介绍',
      updatedAt: 2_000,
      status: 'running',
      turns: [
        {
          id: 'u1',
          role: 'user',
          createdAt: 1_000,
          status: 'done',
          blocks: [{ kind: 'text', id: 'b1', text: '写一份架构文档' }],
        },
        {
          id: 'a1',
          role: 'assistant',
          createdAt: 1_500,
          status: 'streaming',
          blocks: [{ kind: 'text', id: 'b2', text: '第一章：背景介绍' }],
        },
      ],
    };

    const fakeTransport: EngineTransport = {
      connectionState: 'connected',
      caps: CAPS,
      lastSeq: 0,
      async connect() {
        return CAPS;
      },
      async verifyOrReconnect() {
        verifyCalled += 1;
        return true;
      },
      async request(method, params) {
        if (method === 'sessions.list') return { sessions: [baseDetail] } as never;
        if (method === 'sessions.get') return { session: baseDetail } as never;
        if (method === 'approvals.list') return { approvals: [] } as never;
        if (method === 'sessions.stop') {
          stoppedIds.push((params as { sessionId: string }).sessionId);
          return { stopped: true } as never;
        }
        if (method === 'sessions.send') {
          sentTexts.push((params as { text: string }).text);
          return { accepted: true, runId: 'run-resume-1' } as never;
        }
        return {} as never;
      },
      on() {
        return () => undefined;
      },
      onAny(_listener: (event: EngineEvent) => void) {
        return () => undefined;
      },
      onStateChange() {
        return () => undefined;
      },
      close() {},
    };

    const store = new Store();
    const internal = store as unknown as {
      client: EngineTransport | null;
      engineStarted: boolean;
      lastStreamActivityAt: number;
      foregroundStallProbeMs: number;
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
    };
    internal.client = fakeTransport;
    internal.engineStarted = true;
    internal.lastStreamActivityAt = 1_800;
    internal.foregroundStallProbeMs = 30;
    internal.patch({
      conn: 'connected',
      engineKind: 'proot',
      engine: { ...store.getSnapshot().engine, mode: 'full', prootWarm: true },
      currentId: 'full-1',
      detail: baseDetail,
      busy: true,
      lastStreamActivityAt: 1_800,
    });

    await store.onAppBackground();
    await store.onAppForeground();
    assert.equal(verifyCalled, 1);
    // 回前台拉快照同步，绝不能重置权威 lastStreamActivityAt
    assert.equal(store.getSnapshot().lastStreamActivityAt, 1_800);

    // 等待短探测窗口（30ms）+ stop 缓冲（350ms）触发僵尸流止损续写
    await new Promise((r) => setTimeout(r, 520));
    assert.deepEqual(stoppedIds, ['full-1']);
    assert.equal(sentTexts.length, 1);
    assert.ok(sentTexts[0]?.includes('继续完成'));
    resetBackgroundRecoveryForTests();
  });

  it('A5 · backgroundKeepalive 开启时发送瞬间即拉起保活，关闭后不再拉起', async () => {
    const activeEvents: boolean[] = [];
    let releaseSend: (() => void) | null = null;
    const store = new Store({
      setRunActive: (active) => {
        activeEvents.push(active);
      },
    });
    const fakeTransport: EngineTransport = {
      connectionState: 'connected',
      caps: CAPS,
      lastSeq: 1,
      async connect() {
        return CAPS;
      },
      async request(method) {
        if (method === 'sessions.send') {
          await new Promise<void>((resolve) => {
            releaseSend = resolve;
          });
          return { accepted: true, runId: 'r-bg-1' } as never;
        }
        return {} as never;
      },
      on() {
        return () => undefined;
      },
      onAny() {
        return () => undefined;
      },
      onStateChange() {
        return () => undefined;
      },
      close() {},
    };
    const internal = store as unknown as {
      client: EngineTransport | null;
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
    };
    internal.client = fakeTransport;
    internal.patch({
      conn: 'connected',
      engineKind: 'light',
      caps: CAPS,
      currentId: 's-bg-1',
      detail: {
        id: 's-bg-1',
        title: '后台保活测试',
        presetId: 'standard',
        workspaceId: 'ws',
        hostId: 'h',
        status: 'idle',
        updatedAt: 1000,
        unread: 0,
        preview: '',
        turns: [],
        contract: { tools: [], net: 'allow' },
      },
      backgroundKeepalive: true,
    });

    const sendPromise = store.send('请后台跑完任务', { skipRoute: true });
    // 请求尚未返回，必须已立即触发 setRunActive(true)
    assert.deepEqual(activeEvents, [true]);
    assert.ok(releaseSend);
    (releaseSend as () => void)();
    await sendPromise;

    store.setBackgroundKeepalive(false);
    assert.deepEqual(activeEvents, [true, false]);
    const sendPromise2 = store.send('关闭后发送', { skipRoute: true });
    assert.deepEqual(activeEvents, [true, false], '关闭后不应再触发 setRunActive(true)');
    assert.equal(sendPromise2 !== null, true);
    (releaseSend as (() => void) | null)?.();
    await sendPromise2;
  });

  it('轻引擎：应用持续留在后台时遇到瞬时断流，无需切回前台即可直接在后台自动续写跑完', async () => {
    resetBackgroundRecoveryForTests();
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-bg-stay-ws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-bg-stay-data-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));
      const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });

      let callCount = 0;
      const streamImpl = async (
        _config: LightModelConfig,
        _options: StreamOptions,
        handlers: StreamHandlers,
      ): Promise<StreamResult> => {
        callCount += 1;
        if (callCount === 1) {
          handlers.onText?.('后台任务第一部分');
          // 模拟一直留在后台，并未回到前台
          setAppForeground(false, Date.now());
          throw new LightRequestError('timeout', '后台瞬时网络抖动');
        }
        handlers.onText?.('，后台直接续写完成全部任务。');
        return { text: '，后台直接续写完成全部任务。', thinking: '', toolCalls: [] };
      };

      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { ...DEEPSEEK_DEFAULT, apiKey: 'sk-test' },
        stream: streamImpl as unknown as (typeof import('../app/src/engine/light/provider'))['streamChat'],
      });
      const client = new LocalEngineClient(host);
      await client.connect();
      const { session } = await client.request('sessions.create', {
        presetId: 'light',
        title: '纯后台续跑测试',
      });

      const finished = new Promise<string>((resolve) => {
        const unsub = client.on('run.finished', (d) => {
          if (d.sessionId === session.id) {
            unsub();
            resolve(d.reason);
          }
        });
      });

      await client.request('sessions.send', { sessionId: session.id, text: '在后台帮我整理完' });
      const reason = await finished;
      assert.equal(reason, 'done');
      assert.equal(callCount, 2);
      client.close();
    } finally {
      resetBackgroundRecoveryForTests();
      await rm(wsDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('Store.onAppForeground（轻引擎）：后台冻结 requestAnimationFrame 时不锁死 deltaScheduled，回前台立即刷出积压流式内容并对齐会话状态', async () => {
    resetBackgroundRecoveryForTests();
    const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    // 模拟 Android 后台挂起 Choreographer：requestAnimationFrame 永远不触发回调
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 999;
    try {
      const store = new Store();
      let remoteStatus: 'running' | 'idle' = 'running';
      let remoteText = '第一段已输出';
      const fakeTransport: EngineTransport = {
        connectionState: 'connected',
        caps: CAPS,
        lastSeq: 1,
        async connect() {
          return CAPS;
        },
        async request(method) {
          if (method === 'sessions.list') {
            return {
              sessions: [
                {
                  id: 's-light-raf',
                  title: '快速模式后台流式',
                  presetId: 'light',
                  workspaceId: 'local',
                  hostId: 'light-local',
                  status: remoteStatus,
                  updatedAt: 2000,
                  unread: 0,
                  preview: remoteText,
                },
              ],
            } as never;
          }
          if (method === 'sessions.get') {
            return {
              session: {
                id: 's-light-raf',
                title: '快速模式后台流式',
                presetId: 'light',
                workspaceId: 'local',
                hostId: 'light-local',
                status: remoteStatus,
                updatedAt: 2000,
                unread: 0,
                preview: remoteText,
                contract: { tools: [], net: 'allow' },
                turns: [
                  {
                    id: 't-light-1',
                    role: 'assistant',
                    createdAt: 1500,
                    status: remoteStatus === 'running' ? 'streaming' : 'done',
                    blocks: [{ kind: 'text', id: 'txt-1', text: remoteText }],
                  },
                ],
              },
            } as never;
          }
          if (method === 'approvals.list') {
            return { approvals: [] } as never;
          }
          return {} as never;
        },
        on() {
          return () => undefined;
        },
        onAny() {
          return () => undefined;
        },
        onStateChange() {
          return () => undefined;
        },
        close() {},
      };

      const internal = store as unknown as {
        client: EngineTransport | null;
        engineStarted: boolean;
        applyEvent: (name: string, data: unknown) => void;
        patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
        deltaScheduled: boolean;
      };
      internal.client = fakeTransport;
      internal.engineStarted = true;
      internal.patch({
        conn: 'connected',
        engineKind: 'light',
        caps: CAPS,
        currentId: 's-light-raf',
        detail: {
          id: 's-light-raf',
          title: '快速模式后台流式',
          presetId: 'light',
          workspaceId: 'local',
          hostId: 'light-local',
          status: 'running',
          updatedAt: 1500,
          unread: 0,
          preview: '',
          contract: { tools: [], net: 'allow' },
          turns: [
            {
              id: 't-light-1',
              role: 'assistant',
              createdAt: 1500,
              status: 'streaming',
              blocks: [{ kind: 'text', id: 'txt-1', text: '' }],
            },
          ],
        },
      });

      await store.onAppBackground();
      internal.applyEvent('block.delta', {
        sessionId: 's-light-raf',
        runId: 'r-1',
        turnId: 't-light-1',
        blockId: 'txt-1',
        op: 'append',
        text: '后台增量A',
      });
      internal.applyEvent('block.delta', {
        sessionId: 's-light-raf',
        runId: 'r-1',
        turnId: 't-light-1',
        blockId: 'txt-1',
        op: 'append',
        text: '后台增量B',
      });
      assert.equal(internal.deltaScheduled, false, '后台态不应挂起 RAF 导致 deltaScheduled 卡在 true');

      remoteStatus = 'idle';
      remoteText = '后台增量A后台增量B（后台已全部完成）';
      await store.onAppForeground();

      const snap = store.getSnapshot();
      assert.equal(snap.detail?.status, 'idle');
      assert.equal(snap.busy, false);
      const textBlock = snap.detail?.turns[0]?.blocks[0];
      assert.equal(textBlock?.kind, 'text');
      if (textBlock?.kind === 'text') {
        assert.equal(textBlock.text, '后台增量A后台增量B（后台已全部完成）');
      }
    } finally {
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
      resetBackgroundRecoveryForTests();
    }
  });

  it('轻引擎 web_search：处于后台时跳过挂起的隐藏 WebView 兜底，绝不死锁', async () => {
    resetBackgroundRecoveryForTests();
    const origFetch = globalThis.fetch;
    let webViewCalled = false;
    setWebViewSearchHandler(() => {
      webViewCalled = true;
      // 模拟后台冻结的 WebView + setTimeout 永远不 resolve
      return new Promise(() => undefined);
    });
    globalThis.fetch = (async () =>
      new Response('<html><body>安全验证 wappass.baidu.com</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;

    try {
      setAppForeground(false, Date.now());
      const searchTool = toolByName('web_search');
      assert.ok(searchTool);
      const wsDir = await mkdtemp(join(tmpdir(), 'dsh-bg-websearch-'));
      try {
        const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
        const shell = new ShellRunner({ fs: mount.fs });
        const out = await searchTool.execute(
          { query: '后台搜索防死锁测试' },
          {
            fs: mount.workspace,
            bash: shell,
            permission: 'read-only',
            signal: new AbortController().signal,
            requestApproval: async () => 'approve',
            askUser: async () => ({ id: 'q', selected: [] }),
          },
        );
        assert.equal(webViewCalled, false, '后台态必须跳过 WebView 搜索桥接');
        assert.match(out, /未获取到有效搜索结果/);
      } finally {
        await rm(wsDir, { recursive: true, force: true });
      }
    } finally {
      globalThis.fetch = origFetch;
      setWebViewSearchHandler(null);
      resetBackgroundRecoveryForTests();
    }
  });
});
