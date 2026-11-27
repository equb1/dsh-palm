/**
 * 快速模式独立 Node 守护服务（`dsh-light-daemon.cjs`）：
 *
 * 运行在 HostService 拉起的独立 Linux `node` 子进程（`pid_<light_node>`）中，
 * 天然免疫国产 ROM 对主界面进程 `pid_<app>` 的 Cgroup 墓碑冻结（`cgroup.freeze = 1`）
 * 以及 React Native `onHostPause` 定时器暂停。
 *
 * 对外仅监听本机回环 `127.0.0.1:<port>`：
 *  - `GET /health`：探活检查
 *  - `POST /configure`：由原生宿主热注入最新模型/API Key/账号 Token 配置（不中断在途回合）
 *  - `WS /ws`：与 App `EngineClient` 完全同构的请求/事件协议
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

import {
  PROTOCOL_VERSION,
  type EngineEvent,
  type Method,
  type ProtocolError,
  type RequestParams,
} from '../../../app/src/protocol';
import { setBackgroundDaemonMode } from '../../../app/src/lib/backgroundRecovery';
import { NodeBackend } from '../../../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../../../app/src/engine/fs/mount';
import { ShellRunner } from '../../../app/src/engine/shell/bash';
import {
  DEEPSEEK_DEFAULT,
  imageConfigFrom,
  normalizeSetup,
  type LightEngineSetup,
} from '../../../app/src/engine/light/config';
import { LightHost } from '../../../app/src/engine/light/host';
import type { LightModelConfig } from '../../../app/src/engine/light/types';

export interface LightDaemonOptions {
  port?: number;
  host?: string;
  secret?: string;
  workspaceRoot: string;
  dataRoot: string;
  initialSetup?: Partial<LightEngineSetup>;
  hostName?: string;
  onLog?: (line: string) => void;
}

export interface RunningLightDaemon {
  readonly port: number;
  readonly host: LightHost;
  configure(setup: Partial<LightEngineSetup>): Promise<void>;
  close(): Promise<void>;
}

function modelConfigFromSetup(setup: LightEngineSetup): LightModelConfig {
  return {
    baseURL: setup.baseURL,
    apiKey: setup.apiKey,
    ...(setup.authToken ? { authToken: setup.authToken } : {}),
    model: setup.model,
    ...(setup.providerName ? { providerName: setup.providerName } : {}),
    ...(setup.reasoningEffort ? { reasoningEffort: setup.reasoningEffort } : {}),
  };
}

function readRequestBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function verifySecret(req: IncomingMessage, expected: string): boolean {
  if (!expected) return true;
  const headerToken = req.headers['x-dsh-light-token'];
  if (typeof headerToken === 'string' && headerToken === expected) return true;
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    return (url.searchParams.get('token') ?? '') === expected;
  } catch {
    return false;
  }
}

export async function startLightDaemonServer(
  options: LightDaemonOptions,
): Promise<RunningLightDaemon> {
  setBackgroundDaemonMode(true);
  const log = options.onLog ?? ((line: string) => console.log(`[light-daemon] ${line}`));
  const bindHost = options.host ?? '127.0.0.1';
  const secret = (options.secret ?? '').trim();

  const workspaceBackend = new NodeBackend({ root: options.workspaceRoot });
  const mount = await createWorkspaceMount({ backend: workspaceBackend });
  const shell = new ShellRunner({
    fs: mount.fs,
    beforeRun: () => mount.workspace.refreshIndex(),
  });
  const dataBackend = new NodeBackend({ root: options.dataRoot });
  const dataFs = await createDataSandbox(dataBackend);

  const normalizedInitial = normalizeSetup(options.initialSetup ?? DEEPSEEK_DEFAULT);
  let configured = Boolean(
    normalizedInitial.apiKey.trim() || normalizedInitial.authToken?.trim(),
  );

  const lightHost = new LightHost({
    workspace: mount.workspace,
    shell,
    dataFs,
    model: modelConfigFromSetup(normalizedInitial),
    ...(imageConfigFrom(normalizedInitial) ? { image: imageConfigFrom(normalizedInitial)! } : {}),
    hostName: options.hostName ?? 'Crabstack 快速模式（守护进程）',
    onWarn: (msg) => log(`warn: ${msg}`),
    onLog: (msg) => log(msg),
  });
  await lightHost.ready();

  const applySetup = async (rawSetup: Partial<LightEngineSetup>): Promise<void> => {
    const normalized = normalizeSetup(rawSetup);
    configured = Boolean(normalized.apiKey.trim() || normalized.authToken?.trim());
    lightHost.updateModelConfig(
      modelConfigFromSetup(normalized),
      imageConfigFrom(normalized),
    );
    await lightHost.syncDiskSessions();
  };

  const clients = new Set<WebSocket>();
  const detachHostEvents = lightHost.onEvent((event: EngineEvent) => {
    const payload = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(payload);
        } catch {
          // 忽略已半关的连接
        }
      }
    }
  });

  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          bridge: 'light-daemon',
          configured,
          activeRuns: lightHost.hasActiveRuns(),
        }),
      );
      return;
    }

    if (req.method === 'POST' && pathname === '/configure') {
      if (!verifySecret(req, secret)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        return;
      }
      try {
        const body = await readRequestBody(req);
        const parsed = (body.trim() ? JSON.parse(body) : {}) as Partial<LightEngineSetup>;
        await applySetup(parsed);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, configured }));
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  });

  const wss = new WebSocketServer({ server: http, path: '/ws' });
  wss.on('connection', (ws, req) => {
    if (!verifySecret(req, secret)) {
      ws.close(4001, 'unauthorized');
      return;
    }
    clients.add(ws);
    ws.on('close', () => {
      clients.delete(ws);
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'event',
          v: PROTOCOL_VERSION,
          event: 'engine.status',
          seq: 0,
          data: { state: 'ready' },
        }),
      );
    }

    ws.on('message', (raw) => {
      let msg: { type?: string; id?: string; method?: string; params?: unknown };
      try {
        msg = JSON.parse(raw.toString()) as typeof msg;
      } catch {
        return;
      }
      if (msg.type !== 'req' || !msg.id || typeof msg.method !== 'string') return;
      const id = msg.id;
      const method = msg.method as Method;
      const send = (payload: unknown): void => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify(payload));
          } catch {
            // ignore
          }
        }
      };

      lightHost
        .request(method, (msg.params ?? {}) as RequestParams[Method])
        .then((result) => send({ type: 'res', v: PROTOCOL_VERSION, id, ok: true, result }))
        .catch((err: { code?: ProtocolError['code']; message?: string; hint?: string }) =>
          send({
            type: 'res',
            v: PROTOCOL_VERSION,
            id,
            ok: false,
            error: {
              code: err.code ?? 'internal',
              message: err.message ?? '内部错误',
              ...(typeof err.hint === 'string' ? { hint: err.hint } : {}),
            } satisfies ProtocolError,
          }),
        );
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 8789, bindHost, () => resolve());
  });

  const addr = http.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : (options.port ?? 8789);
  log(`listening on http://${bindHost}:${actualPort} (ws /ws) workspace=${options.workspaceRoot} data=${options.dataRoot}`);

  return {
    port: actualPort,
    host: lightHost,
    configure: applySetup,
    close: () =>
      new Promise<void>((resolve) => {
        detachHostEvents();
        lightHost.close();
        for (const ws of clients) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
        clients.clear();
        wss.close();
        http.close(() => resolve());
      }),
  };
}
