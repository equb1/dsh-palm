import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';

import { EngineClient, EngineProtocolError } from '../app/src/lib/client';
import { LightHost } from '../app/src/engine/light/host';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { PROTOCOL_VERSION } from '../app/src/protocol';
import { Store } from '../app/src/state/store';
import { startRealBridge } from '../engine/src/real/server';

describe('P0.3 弱网 seq 断点续传与增量事件校准', () => {
  it('LightHost.events.since 按 seq 增量返回缺失事件并在越界时标 truncated', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-seq-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: join(dir, 'work') }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: join(dir, 'data') }));
      const bash = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
      const host = new LightHost({
        workspace: mount.workspace,
        dataFs,
        shell: bash,
        model: { baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm' },
        stream: async (_cfg, _opts, handlers) => {
          handlers?.onText?.('第一段');
          handlers?.onText?.('第二段');
          return { text: '第一段第二段', thinking: '', toolCalls: [] };
        },
      });

      const { session: s1 } = await host.request('sessions.create', { presetId: 'light', title: 'S1' });
      const { session: s2 } = await host.request('sessions.create', { presetId: 'light', title: 'S2' });
      const baseline = await host.request('events.since', { sinceSeq: 0 });
      const seqBefore = baseline.latestSeq;

      await host.request('sessions.send', { sessionId: s1.id, text: 'hello' });
      await new Promise((r) => setTimeout(r, 40));

      const inc = await host.request('events.since', { sinceSeq: seqBefore, sessionId: s1.id });
      assert.equal(inc.truncated, false);
      assert.ok(inc.events.length > 0);
      assert.ok(inc.events.every((e) => e.seq > seqBefore));
      assert.ok(inc.latestSeq >= inc.events[inc.events.length - 1]!.seq);

      const otherOnly = await host.request('events.since', { sinceSeq: seqBefore, sessionId: s2.id });
      assert.equal(otherOnly.events.some((e) => e.event === 'run.started'), false);

      // 模拟宿主重启后 seq 归零导致客户端 sinceSeq > latestSeq
      const future = await host.request('events.since', { sinceSeq: inc.latestSeq + 100 });
      assert.equal(future.truncated, true);
      assert.deepEqual(future.events, []);
      host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('EngineClient 实时记录 lastSeq 并支持重连后对齐', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const port = (wss.address() as AddressInfo).port;

    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const req = JSON.parse(String(raw)) as { id: string; method: string };
        if (req.method === 'capabilities.get') {
          ws.send(
            JSON.stringify({
              type: 'res',
              v: PROTOCOL_VERSION,
              id: req.id,
              ok: true,
              result: {
                protocol: PROTOCOL_VERSION,
                host: { id: 'h1', kind: 'desktop', name: 'PC', platform: 'win', engineVersion: '1' },
                events: [],
                actions: [],
                presets: [],
                workspaces: [],
                limits: { maxAttachmentMB: 10, maxFetchFileMB: 10 },
              },
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'event',
              v: PROTOCOL_VERSION,
              event: 'session.updated',
              seq: 42,
              data: { session: { id: 'x' } },
            }),
          );
        }
      });
    });

    const client = new EngineClient({ url: `ws://127.0.0.1:${port}`, autoReconnect: false });
    try {
      await client.connect();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(client.lastSeq, 42);
    } finally {
      client.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it('真引擎桥在同一会话发送时不重复断开 session/follow，且断线重连后能收口已结束回合', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-follow-heal-'));
    const work = join(dir, 'work');
    const dshHome = join(dir, 'dsh');
    await mkdir(work, { recursive: true });
    await mkdir(dshHome, { recursive: true });

    let followOpenCount = 0;
    let activeFollowWs: import('ws').WebSocket | null = null;
    let activeFollowStreamId = '';
    let snapshotTurnEnded = false;

    const fake: Server = createServer((req, res) => {
      if (req.url?.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'dsh-auth=test; Path=/' });
        res.end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => { body += String(chunk); });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { rpcId?: string; method?: string };
        const method = String(parsed.method ?? '');
        let value: unknown = {};
        if (method === 'agentPresets/list') value = { presets: [{ id: 'standard', isDefault: true }] };
        else if (method === 'session/list') {
          value = {
            items: [{
              sessionId: 's-follow',
              updatedAt: 100,
              running: !snapshotTurnEnded,
              cwd: work,
              projections: {
                values: {
                  title: 'Follow 测试',
                  workingDirectory: work,
                  agentPreset: 'standard',
                  modelSelection: { next: { provider: 'deepseek-account', model: 'deepseek-flash' } },
                },
              },
            }],
          };
        } else if (method === 'session/modelCatalog') {
          value = {
            routableProviders: ['deepseek-account'],
            groups: [{ id: 'deepseek-account', models: [{ id: 'deepseek-flash' }] }],
          };
        } else if (method === 'session/prompt') {
          value = { accepted: true };
          setTimeout(() => {
            if (!activeFollowWs || activeFollowWs.readyState !== 1) return;
            activeFollowWs.send(JSON.stringify({
              streamId: activeFollowStreamId,
              value: {
                type: 'assistant-stream',
                frame: { type: 'start', attemptId: 'att-1', turn: 1, step: 1 },
              },
            }));
            // 模拟上游 mux 流短暂断开前只收到了 start，期间回合已结束
            snapshotTurnEnded = true;
            activeFollowWs.close();
          }, 20);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          type: 'server-response',
          rpcId: parsed.rpcId,
          result: { ok: true, value },
        }));
      });
    });

    const mux = new WebSocketServer({ server: fake, path: '/api/remote.mux' });
    mux.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { streamId?: string; endpoint?: string };
        if (!msg.streamId) return;
        if (msg.endpoint === '$events') {
          ws.send(JSON.stringify({ streamId: msg.streamId, value: { type: 'ready', clientId: 'c1' } }));
        } else if (msg.endpoint === 'workspace/follow') {
          ws.send(JSON.stringify({
            streamId: msg.streamId,
            value: {
              type: 'baseline',
              value: { items: [{ workspaceId: 'w1', path: work, title: 'Work', sessionIds: ['s-follow'] }] },
            },
          }));
        } else if (msg.endpoint === 'session/follow') {
          followOpenCount += 1;
          activeFollowWs = ws;
          activeFollowStreamId = msg.streamId;
          const records = snapshotTurnEnded
            ? [
                {
                  type: 'event',
                  event: {
                    type: 'assistant/message',
                    seq: 2,
                    time: 200,
                    data: {
                      turn: 1,
                      step: 1,
                      message: { content: [{ type: 'text', text: '重连快照恢复的正文' }] },
                    },
                  },
                },
                {
                  type: 'event',
                  event: {
                    type: 'turn/end',
                    seq: 3,
                    time: 210,
                    data: { turn: 1, reason: { kind: 'completed' } },
                  },
                },
              ]
            : [];
          ws.send(JSON.stringify({
            streamId: msg.streamId,
            value: {
              type: 'snapshot',
              header: { version: 4, id: 's-follow', createdAt: 100, cwd: work, agentPreset: 'standard' },
              cursor: snapshotTurnEnded ? 3 : 0,
              records,
              hasMore: false,
            },
          }));
        }
      });
    });

    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', () => resolve()));
    const fakePort = (fake.address() as AddressInfo).port;
    const bridge = await startRealBridge({
      baseUrl: `http://127.0.0.1:${fakePort}`,
      token: 'tok',
      port: 0,
      pairCode: '',
      workspaceRoot: work,
      dshHome,
      identityFile: join(dir, 'identity.json'),
      advertise: false,
    });
    const client = new EngineClient({ url: `ws://127.0.0.1:${bridge.port}/ws`, autoReconnect: false });
    const events: Array<{ event: string; data: unknown }> = [];
    client.onAny((ev) => events.push({ event: ev.event, data: ev.data }));
    try {
      await client.connect();
      await client.request('sessions.get', { sessionId: 's-follow' });
      const waitOpenDeadline = Date.now() + 2000;
      while (Date.now() < waitOpenDeadline && followOpenCount < 2) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const opensBeforeSend = followOpenCount;
      await client.request('sessions.send', { sessionId: 's-follow', text: '你好' });
      // sessions.send 不应把已在跟随同一会话的 session/follow 拆掉重建
      assert.equal(followOpenCount, opensBeforeSend);

      // 等待 mux 断线后由 openStream 自动指数退避重连并在 snapshot 中补齐 turn/end
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !events.some((e) => e.event === 'run.finished')) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(followOpenCount >= opensBeforeSend + 1, 'session/follow 断线后应自动重连');
      assert.ok(events.some((e) => e.event === 'run.finished'), '重连 snapshot 应触发 run.finished 收口');
    } finally {
      client.close();
      await bridge.close();
      await new Promise<void>((resolve) => fake.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('Store 在完整引擎卡在等待模型时自动兜底对账，并在 sessions.send 超时时探测已受理回合', async () => {
    let clock = 10_000;
    const store = new Store({ now: () => clock });
    let sessionsGetCalls = 0;
    const fakeClient = {
      connectionState: 'connected' as const,
      caps: null,
      lastSeq: 0,
      connect: async () => { throw new Error('unused'); },
      on: () => () => undefined,
      onAny: () => () => undefined,
      onStateChange: () => () => undefined,
      close: () => undefined,
      request: async (method: string) => {
        if (method === 'sessions.send') {
          throw new EngineProtocolError({ code: 'internal', message: '请求超时：sessions.send' });
        }
        if (method === 'sessions.get') {
          sessionsGetCalls += 1;
          const settled = sessionsGetCalls >= 2;
          return {
            session: {
              id: 's-proot',
              title: '完整模式',
              presetId: 'standard',
              workspaceId: 'ws-1',
              hostId: 'host',
              status: settled ? 'idle' : 'running',
              updatedAt: clock,
              unread: 0,
              preview: settled ? '模型已回答' : '',
              contract: { tools: [], net: 'allow' },
              turns: [
                {
                  id: 'u1',
                  role: 'user',
                  createdAt: 1000,
                  status: 'done',
                  blocks: [{ kind: 'text', id: 'u1-b', text: '测试', done: true }],
                },
                {
                  id: 'a1',
                  role: 'assistant',
                  createdAt: 1001,
                  status: settled ? 'done' : 'streaming',
                  blocks: settled ? [{ kind: 'text', id: 'a1-b', text: '模型已回答', done: true }] : [],
                },
              ],
            },
          };
        }
        if (method === 'approvals.list') return { approvals: [] };
        return {};
      },
    };

    const priv = store as unknown as {
      client: typeof fakeClient;
      patch: (p: Record<string, unknown>) => void;
      reconcileStalledRunIfNeeded: () => Promise<void>;
      stopRunReconciler: () => void;
    };
    priv.client = fakeClient;
    priv.patch({
      conn: 'connected',
      engineKind: 'proot',
      currentId: 's-proot',
      detail: {
        id: 's-proot',
        title: '完整模式',
        presetId: 'standard',
        workspaceId: 'ws-1',
        hostId: 'host',
        status: 'idle',
        updatedAt: clock,
        unread: 0,
        preview: '',
        contract: { tools: [], net: 'allow' },
        turns: [],
      },
    });

    try {
      const sent = await store.send('测试', { skipRoute: true });
      assert.equal(sent, true);
      assert.equal(store.getSnapshot().detail?.status, 'running');

      // 超过 8 秒无流式事件，触发兜底对账拉回已完成的回答
      clock += 9_000;
      await priv.reconcileStalledRunIfNeeded();
      assert.equal(store.getSnapshot().detail?.status, 'idle');
      const lastTurn = store.getSnapshot().detail?.turns.at(-1);
      assert.equal(lastTurn?.blocks[0]?.kind, 'text');
      if (lastTurn?.blocks[0]?.kind === 'text') {
        assert.equal(lastTurn.blocks[0].text, '模型已回答');
      }
    } finally {
      priv.stopRunReconciler();
    }
  });

  it('syncActiveSessionAfterRecovery 对联动会话使用 physicalId 查 events.since，且仍处于 running 时继续走快照对齐', async () => {
    const store = new Store({
      hostAvailable: false,
      startHost: async () => false,
      hostStatus: async () => null,
    });
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const fakeClient = {
      connectionState: 'connected',
      caps: {
        v: 1,
        host: { id: 'h', name: 'h', kind: 'phone' },
        features: [],
        presets: [{ id: 'standard', name: '标准' }],
        actions: ['stop', 'steer'],
        limits: { maxAttachmentMB: 10, maxFetchFileMB: 10 },
      },
      lastSeq: 5,
      connect: async () => fakeClient.caps,
      close: () => undefined,
      on: () => () => undefined,
      onAny: () => () => undefined,
      onStateChange: () => () => undefined,
      request: async (method: string, params: Record<string, unknown>) => {
        requests.push({ method, params });
        if (method === 'sessions.list') return { sessions: [] };
        if (method === 'events.since') return { events: [], latestSeq: 5, truncated: false };
        if (method === 'sessions.get') {
          return {
            session: {
              id: 's-full-phys',
              title: '完整侧',
              presetId: 'standard',
              workspaceId: 'ws-1',
              hostId: 'h',
              status: 'idle',
              updatedAt: 2000,
              unread: 0,
              preview: '完成',
              contract: { tools: [], net: 'allow' },
              turns: [
                {
                  id: 'u1',
                  role: 'user',
                  createdAt: 1000,
                  status: 'done',
                  blocks: [{ kind: 'text', id: 'u1-b', text: '问一句' }],
                },
                {
                  id: 'a1',
                  role: 'assistant',
                  createdAt: 1001,
                  status: 'done',
                  blocks: [{ kind: 'text', id: 'a1-b', text: '快照补齐的回答', done: true }],
                },
              ],
            },
          };
        }
        if (method === 'approvals.list') return { approvals: [] };
        return {};
      },
    };

    const priv = store as unknown as {
      client: typeof fakeClient;
      lastEventSeq: number;
      patch: (p: Record<string, unknown>) => void;
      syncActiveSessionAfterRecovery: () => Promise<void>;
    };
    priv.client = fakeClient;
    priv.lastEventSeq = 5;
    priv.patch({
      conn: 'connected',
      engineKind: 'proot',
      engine: { mode: 'full', switching: false, prootWarm: true },
      currentId: 's-light-logical',
      links: [
        {
          id: 's-light-logical',
          origin: 'light',
          activeSide: 'full',
          lightSessionId: 's-light-logical',
          fullSessionId: 's-full-phys',
          title: '联动会话',
          presetId: 'standard',
          updatedAt: 1000,
        },
      ],
      detail: {
        id: 's-light-logical',
        title: '联动会话',
        presetId: 'standard',
        workspaceId: 'ws-1',
        hostId: 'h',
        status: 'running',
        updatedAt: 1000,
        unread: 0,
        preview: '',
        contract: { tools: [], net: 'allow' },
        turns: [],
      },
    });

    await priv.syncActiveSessionAfterRecovery();
    const sinceReq = requests.find((r) => r.method === 'events.since');
    assert.equal(sinceReq?.params.sessionId, 's-full-phys');
    assert.ok(requests.some((r) => r.method === 'sessions.get' && r.params.sessionId === 's-full-phys'));
    assert.equal(store.getSnapshot().detail?.status, 'idle');
  });
});
