/**
 * Vault 同步 & 「在电脑继续」零预扣手递测试：
 *  1. startRealBridge `/health` 返回 kind，并正确存储/过滤 vault.push / vault.manifest / vault.pull；
 *  2. Store.pushSessionToComputer 仅建远端会话与缓存待注入上下文（不提前发 sessions.send 烧 token）；
 *  3. 用户首次在电脑端会话 send 时注入 deferred seed，并在成功后清除以免二次重复注入。
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';

import { EngineClient } from '../app/src/lib/client';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store, type HandoffDeps } from '../app/src/state/store';
import type { RequestParams, SessionDetail, SessionSummary } from '../app/src/protocol';
import { startRealBridge, type RealBridge } from '../engine/src/real/server';

let temp = '';
let workspace = '';
let fakeBackend: Server;
let desktopBridge: RealBridge;
let phoneBridge: RealBridge;
let client: EngineClient;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'dsh-vault-bridge-'));
  workspace = join(temp, 'workspace');
  await mkdir(workspace, { recursive: true });
  fakeBackend = createServer((req, res) => {
    if (req.url?.startsWith('/?token=')) {
      res.writeHead(303, { 'set-cookie': 'dsh-auth=test; Path=/' });
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => {
      let parsed: { rpcId?: string; method?: string } = {};
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        /* ignore */
      }
      const method = String(parsed.method ?? '');
      let value: unknown = {};
      if (method === 'agentPresets/list') value = { presets: [] };
      else if (method === 'session/list') value = { items: [] };
      else if (method === 'session/modelCatalog') value = { groups: [] };
      else if (method === 'workspace/initializeDefault' || method === 'workspace/create') {
        value = { workspace: { workspaceId: 'ws1', title: 'Work', path: workspace } };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          type: 'server-response',
          rpcId: parsed.rpcId,
          result: { ok: true, value },
        }),
      );
    });
  });
  const wss = new WebSocketServer({ server: fakeBackend, path: '/api/remote.mux' });
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { streamId?: string; endpoint?: string };
      if (!msg.streamId) return;
      if (msg.endpoint === '$events') {
        ws.send(JSON.stringify({ streamId: msg.streamId, value: { type: 'ready', clientId: 'test-client' } }));
      } else if (msg.endpoint === 'workspace/follow') {
        ws.send(
          JSON.stringify({
            streamId: msg.streamId,
            value: {
              type: 'baseline',
              value: {
                items: [{ workspaceId: 'ws1', path: workspace, title: 'Work', sessionIds: [] }],
                archivedSessionIds: [],
                pinnedSessionIds: [],
              },
            },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => fakeBackend.listen(0, '127.0.0.1', resolve));
  const addr = fakeBackend.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  desktopBridge = await startRealBridge({
    baseUrl: `http://127.0.0.1:${port}`,
    token: 'test-token',
    port: 0,
    pairCode: '',
    devicesFile: join(temp, 'devices-desktop.json'),
    identityFile: join(temp, 'identity-desktop.json'),
    workspaceRoot: workspace,
    dshHome: join(temp, 'dsh-desktop'),
    vaultDir: join(temp, 'vault'),
    hostKind: 'desktop',
    advertise: false,
  });

  phoneBridge = await startRealBridge({
    baseUrl: `http://127.0.0.1:${port}`,
    token: 'test-token',
    port: 0,
    pairCode: '',
    devicesFile: join(temp, 'devices-phone.json'),
    identityFile: join(temp, 'identity-phone.json'),
    workspaceRoot: workspace,
    dshHome: join(temp, 'dsh-phone'),
    vaultDir: join(temp, 'vault-phone'),
    hostKind: 'phone',
    // 默认 advertise：应自动为 false，不参与桌面扫描广播
  });

  client = new EngineClient({ url: `ws://127.0.0.1:${desktopBridge.port}/ws` });
  await client.connect();
});

after(async () => {
  client?.close();
  await desktopBridge?.close();
  await phoneBridge?.close();
  await new Promise<void>((resolve) => fakeBackend?.close(() => resolve()));
  await rm(temp, { recursive: true, force: true });
});

describe('Vault 桥同步与宿主身份识别', () => {
  it('/health 返回宿主 kind（desktop / phone）', async () => {
    const desktopHealth = (await (await fetch(`http://127.0.0.1:${desktopBridge.port}/health`)).json()) as {
      ok: boolean;
      kind?: string;
    };
    const phoneHealth = (await (await fetch(`http://127.0.0.1:${phoneBridge.port}/health`)).json()) as {
      ok: boolean;
      kind?: string;
    };
    assert.equal(desktopHealth.ok, true);
    assert.equal(desktopHealth.kind, 'desktop');
    assert.equal(phoneHealth.ok, true);
    assert.equal(phoneHealth.kind, 'phone');
  });

  it('Store.connect 默认拒绝本机 127.0.0.1，放行 SSH 时若目标 kind===phone 仍拦截防回环', async () => {
    const store = new Store(
      {
        hostAvailable: false,
        hostStatus: async () => null,
        startHost: async () => false,
        stopHost: async () => true,
        deviceConditions: async () => null,
        setRunActive: () => undefined,
        loadLightConfig: async () => null,
        now: () => 3000,
      },
      {
        requestLight: (async () => ({})) as unknown as HandoffDeps['requestLight'],
        requestFull: (async () => ({})) as unknown as HandoffDeps['requestFull'],
        switchToFull: async () => false,
        switchToLight: async () => true,
      },
    );

    await store.connect('ws://127.0.0.1:8788/ws');
    assert.match(store.getSnapshot().error ?? '', /本机完整引擎的地址/);

    await store.connect(`ws://127.0.0.1:${phoneBridge.port}/ws`, { allowLoopbackRemote: true });
    assert.notEqual(store.getSnapshot().engineKind, 'remote');
    assert.match(store.getSnapshot().error ?? '', /手机本地引擎/);
  });

  it('vault.push / manifest / pull 往返 utf8 与 base64，并拦截路径穿越', async () => {
    const binPayload = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58, 0x11, 0x22]).toString('base64');
    const pushed = await client.request('vault.push', {
      deviceId: 'phone-test-01',
      entries: [
        {
          key: 'light/s_light_1.json',
          encoding: 'utf8',
          content: JSON.stringify({ id: 's_light_1', title: '高铁纪要' }),
          updatedAt: 1700000000000,
          engine: 'light',
          title: '高铁纪要',
        },
        {
          key: 'full/proj1/s_full_1/events.zstd',
          encoding: 'base64',
          content: binPayload,
          updatedAt: 1700000001000,
          engine: 'full',
        },
        {
          key: '../escape.json',
          encoding: 'utf8',
          content: 'malicious',
          updatedAt: 1700000002000,
          engine: 'meta',
        },
        {
          key: '/etc/passwd',
          encoding: 'utf8',
          content: 'malicious',
          updatedAt: 1700000003000,
          engine: 'meta',
        },
      ],
    });
    assert.equal(pushed.stored, 2);
    assert.equal(pushed.total, 2);

    const manifest = await client.request('vault.manifest', { deviceId: 'phone-test-01' });
    assert.equal(manifest.entries.length, 2);
    assert.deepEqual(
      manifest.entries.map((entry) => entry.key).sort(),
      ['full/proj1/s_full_1/events.zstd', 'light/s_light_1.json'],
    );

    const pulledFiltered = await client.request('vault.pull', {
      deviceId: 'phone-test-01',
      keys: ['full/proj1/s_full_1/events.zstd'],
    });
    assert.equal(pulledFiltered.entries.length, 1);
    assert.equal(pulledFiltered.entries[0]?.encoding, 'base64');
    assert.equal(pulledFiltered.entries[0]?.content, binPayload);

    const diskMeta = JSON.parse(
      await readFile(join(temp, 'vault', 'phone-test-01', 'files', 'light', 's_light_1.json'), 'utf8'),
    ) as { title: string };
    assert.equal(diskMeta.title, '高铁纪要');
  });
});

describe('在电脑继续 · 延迟注入 seed（零预扣 token）', () => {
  it('pushSessionToComputer 不提前调 sessions.send；首条提问时自动拼接并在完成后消费', async () => {
    const sentRequests: Array<{ method: string; text?: string; sessionId?: string }> = [];
    const createdSummary: SessionSummary = {
      id: 's_remote_1',
      title: '手机草稿',
      presetId: 'standard',
      workspaceId: 'ws1',
      hostId: 'desktop',
      status: 'idle',
      updatedAt: 100,
      unread: 0,
      preview: '',
    };
    const createdDetail: SessionDetail = {
      ...createdSummary,
      turns: [],
      contract: { tools: [], net: 'allow' },
    };
    const localDetail: SessionDetail = {
      id: 's_phone_1',
      title: '手机草稿',
      presetId: 'standard',
      workspaceId: 'ws',
      hostId: 'light',
      status: 'idle',
      updatedAt: 50,
      unread: 0,
      preview: '上一轮回答',
      turns: [
        {
          id: 'u1',
          role: 'user',
          createdAt: 10,
          status: 'done',
          blocks: [{ kind: 'text', id: 'ub1', text: '帮我列出本周待办' }],
        },
        {
          id: 'a1',
          role: 'assistant',
          createdAt: 20,
          status: 'done',
          blocks: [{ kind: 'text', id: 'ab1', text: '1. 完成 Vault 备份；2. 修好局域网发现' }],
        },
      ],
      contract: { tools: [], net: 'allow' },
    };

    const requestFull = (async (method: string, params?: RequestParams) => {
      const p = (params ?? {}) as Record<string, unknown>;
      sentRequests.push({
        method,
        ...(typeof p.text === 'string' ? { text: p.text } : {}),
        ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}),
      });
      if (method === 'sessions.create') return { session: createdSummary };
      if (method === 'sessions.list') return { sessions: [createdSummary] };
      if (method === 'sessions.get') return { session: createdDetail };
      if (method === 'sessions.send') return { runId: 'run-1' };
      if (method === 'sessions.rename') return { ok: true };
      if (method === 'vault.push') return { stored: 0, total: 0 };
      if (method === 'vault.manifest') return { entries: [] };
      throw new Error(`unexpected full method: ${method}`);
    }) as unknown as HandoffDeps['requestFull'];

    const store = new Store(
      {
        hostAvailable: false,
        hostStatus: async () => null,
        startHost: async () => false,
        stopHost: async () => true,
        deviceConditions: async () => null,
        setRunActive: () => undefined,
        loadLightConfig: async () => null,
        now: () => 2000,
      },
      {
        requestLight: (async () => {
          throw new Error('should not call light');
        }) as unknown as HandoffDeps['requestLight'],
        requestFull,
        switchToFull: async () => true,
        switchToLight: async () => true,
      },
    );

    const fakeRemoteClient = {
      request: requestFull,
    };

    (store as unknown as { patch: (next: unknown) => void; client: unknown; remoteClient: unknown }).client =
      fakeRemoteClient;
    (store as unknown as { remoteClient: unknown }).remoteClient = fakeRemoteClient;
    (store as unknown as { patch: (next: unknown) => void }).patch({
      conn: 'connected',
      engine: {
        ...initialEngineState,
        mode: 'full',
        target: 'full',
        link: 'full',
        lightReady: true,
      },
      engineKind: 'remote',
      remoteHost: { name: 'MyPC', url: 'ws://192.168.1.10:8788/ws', hostId: 'pc1' },
      caps: {
        version: '0.2.9',
        engines: ['full'],
        tools: [],
        presets: [{ id: 'standard', name: '标准' }],
        host: { id: 'pc1', name: 'MyPC', kind: 'desktop', os: 'win32' },
        features: { approvals: true, questions: true, streaming: true },
      },
      currentId: 's_phone_1',
      detail: localDetail,
      sessions: [createdSummary],
    });

    const pushed = await store.pushSessionToComputer('s_phone_1');
    assert.equal(pushed, true);
    assert.equal(
      sentRequests.some((r) => r.method === 'sessions.send'),
      false,
      'pushSessionToComputer must NOT call sessions.send upfront',
    );
    assert.ok(store.getSnapshot().inAppNotice?.title.includes('已在电脑端建好接力会话'));

    // 切到新建的远端会话，发出第一条提问
    (store as unknown as { patch: (next: unknown) => void }).patch({
      currentId: 's_remote_1',
      detail: createdDetail,
    });
    const firstOk = await store.send('请基于上面列表排一下优先级', { skipRoute: true });
    assert.equal(firstOk, true);
    const sendsAfterFirst = sentRequests.filter((r) => r.method === 'sessions.send');
    assert.equal(sendsAfterFirst.length, 1);
    assert.match(sendsAfterFirst[0]?.text ?? '', /帮我列出本周待办/);
    assert.match(sendsAfterFirst[0]?.text ?? '', /请基于上面列表排一下优先级/);

    // 第二条提问不应再重复拼入 seed
    const secondOk = await store.send('顺便给第一项估个工时', { skipRoute: true });
    assert.equal(secondOk, true);
    const sendsAfterSecond = sentRequests.filter((r) => r.method === 'sessions.send');
    assert.equal(sendsAfterSecond.length, 2);
    assert.equal(sendsAfterSecond[1]?.text, '顺便给第一项估个工时');
  });
});
