import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';

import { DirectDshTransport } from '../app/src/lib/directDshTransport';
import { parsePcConnectInput } from '../app/src/lib/pcConnect';

describe('电脑端免脚本直连 (方案 A + 方案 B Cordis 插件)', () => {
  it('parsePcConnectInput 自动区分原生 DSH ?token=、dshpalm://pair 与桥接 IP', () => {
    const nativeDsh = parsePcConnectInput('https://my-pc.trycloudflare.com/?token=secret-123');
    assert.deepEqual(nativeDsh, {
      kind: 'dsh-web',
      baseUrl: 'https://my-pc.trycloudflare.com',
      token: 'secret-123',
      hostLabel: 'my-pc.trycloudflare.com',
    });

    const pair = parsePcConnectInput('dshpalm://pair?url=http://192.168.1.9:8787&code=246810&name=OfficePC');
    assert.deepEqual(pair, {
      kind: 'bridge',
      wsUrl: 'ws://192.168.1.9:8787/ws',
      pairCode: '246810',
      hostLabel: 'OfficePC',
    });

    const rawIp = parsePcConnectInput('192.168.1.9');
    assert.deepEqual(rawIp, {
      kind: 'bridge',
      wsUrl: 'ws://192.168.1.9:8787/ws',
      hostLabel: '192.168.1.9',
    });
  });

  it('DirectDshTransport 可免桥接直连模拟 DSH Web 并收发会话与流', async () => {
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/?token=')) {
        res.writeHead(200, { 'set-cookie': 'dsh-auth=ok; Path=/' });
        res.end();
        return;
      }
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { rpcId?: string; method?: string };
        let value: unknown = {};
        if (parsed.method === 'agentPresets/list') value = { presets: [{ id: 'standard', isDefault: true }] };
        else if (parsed.method === 'session/list') {
          value = {
            items: [{ sessionId: 's1', updatedAt: 1000, running: false, projections: { values: { title: 'PC 原生会话' } } }],
          };
        } else if (parsed.method === 'session/modelCatalog') {
          value = {
            groups: [
              {
                id: 'deepseek-account',
                name: 'DeepSeek',
                models: [{ id: 'v4.1', name: 'V4.1', reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }],
              },
            ],
          };
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'server-response', rpcId: parsed.rpcId, result: { ok: true, value } }));
      });
    });

    const wss = new WebSocketServer({ server, path: '/api/remote.mux' });
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { streamId?: string; endpoint?: string };
        if (msg.endpoint === 'session/follow') {
          ws.send(JSON.stringify({
            streamId: msg.streamId,
            value: { header: { agentPreset: 'standard' }, records: [], projections: { values: { title: 'PC 原生会话' } } },
          }));
        }
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address() as { port: number };
    const transport = new DirectDshTransport({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      token: 'secret-123',
      webSocketImpl: WebSocket as never,
    });

    try {
      const caps = await transport.connect();
      assert.equal(caps.host.kind, 'desktop');
      const { sessions } = await transport.request('sessions.list', {});
      assert.equal(sessions[0]?.title, 'PC 原生会话');
      const models = await transport.request('models.list', {});
      assert.equal(models.models[0]?.defaultEffort, 'low');
    } finally {
      transport.close();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('dsh-plugin-palm 导出符合 DSH Cordis 插件规范的 name 与 apply', () => {
    const req = createRequire(import.meta.url);
    const plugin = req('../scripts/dsh-plugin-palm/index.cjs') as { name?: string; apply?: unknown };
    assert.equal(plugin.name, 'dsh-palm-bridge');
    assert.equal(typeof plugin.apply, 'function');
  });
});
