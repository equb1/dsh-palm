import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import {
  buildMcpAgentTools,
  formatMcpCallResult,
  isReadOnlyMcpTool,
  mcpCallTool,
  mcpDiscoverTools,
  mcpQualifiedToolName,
  validateMcpUrl,
  type McpServerConfig,
} from '../app/src/lib/mcpCore';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import { LocalEngineClient } from '../app/src/engine/light/localClient';
import type { LightModelConfig, ToolCall } from '../app/src/engine/light/types';
import type { EngineEvent } from '../app/src/protocol';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';

const ROOT = join(import.meta.dirname, '..');
const cleanups: Array<() => Promise<void>> = [];

after(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => {});
  }
});

async function startHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = createServer(handler);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const close = () =>
    new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, close };
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

describe('Stage 2 · MCP 核心校验与工具命名', () => {
  it('URL 校验、只读启发式与合法工具名生成', () => {
    assert.equal(validateMcpUrl('https://mcp.example.com/mcp'), 'https://mcp.example.com/mcp');
    assert.equal(validateMcpUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
    assert.equal(validateMcpUrl('ftp://invalid.example.com'), null);
    assert.equal(validateMcpUrl('not-a-url'), null);

    assert.equal(isReadOnlyMcpTool('search_docs'), true);
    assert.equal(isReadOnlyMcpTool('get_page'), true);
    assert.equal(isReadOnlyMcpTool('list_issues'), true);
    assert.equal(isReadOnlyMcpTool('create_issue'), false);
    assert.equal(isReadOnlyMcpTool('delete_file'), false);

    const srv: McpServerConfig = {
      id: 'srv_notion',
      name: 'Notion Workspace',
      url: 'https://mcp.notion.com/mcp',
      transport: 'streamable-http',
      enabled: true,
      tools: [],
    };
    const qualified = mcpQualifiedToolName(srv, 'search-pages');
    assert.match(qualified, /^mcp_[a-z0-9_]+$/);
    assert.ok(qualified.length <= 64);

    const formatted = formatMcpCallResult({ content: [{ type: 'text', text: 'hello world' }] });
    assert.equal(formatted.ok, true);
    assert.equal(formatted.text, 'hello world');
  });
});

describe('Stage 2 · MCP Streamable HTTP & Legacy SSE 真实协议通信', () => {
  it('Streamable HTTP (JSON) 完成 initialize -> tools/list -> tools/call 与 Bearer 鉴权', async () => {
    let seenAuth = '';
    let seenSession = '';
    const { url } = await startHttpServer(async (req, res) => {
      seenAuth = req.headers.authorization ?? '';
      const body = await readJsonBody(req);
      const method = String(body.method ?? '');
      const id = body.id;
      if (method === 'initialize') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': 'sess-abc-123',
        });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-03-26',
              serverInfo: { name: 'MockNotion', version: '1.0' },
              capabilities: { tools: {} },
            },
          }),
        );
        return;
      }
      if (method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      seenSession = String(req.headers['mcp-session-id'] ?? '');
      if (method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [
                {
                  name: 'search_notes',
                  description: '搜索个人笔记',
                  inputSchema: {
                    type: 'object',
                    properties: { query: { type: 'string' } },
                    required: ['query'],
                  },
                },
                {
                  name: 'create_note',
                  description: '创建新笔记',
                  inputSchema: {
                    type: 'object',
                    properties: { title: { type: 'string' } },
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (method === 'tools/call') {
        const params = (body.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: `called:${params.name}:${JSON.stringify(params.arguments ?? {})}`,
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const server: McpServerConfig = {
      id: 'srv1',
      name: 'Notion',
      url: `${url}/mcp`,
      transport: 'streamable-http',
      token: 'secret-token-xyz',
      enabled: true,
      tools: [],
    };

    const tools = await mcpDiscoverTools(server);
    assert.equal(seenAuth, 'Bearer secret-token-xyz');
    assert.equal(seenSession, 'sess-abc-123');
    assert.equal(tools.length, 2);
    assert.equal(tools[0]?.name, 'search_notes');

    const callRes = await mcpCallTool(server, 'search_notes', { query: 'OKR' });
    assert.equal(callRes.ok, true);
    assert.equal(callRes.text, 'called:search_notes:{"query":"OKR"}');
  });

  it('Streamable HTTP 返回 text/event-stream 时也能正确解析 JSON-RPC 结果', async () => {
    const { url } = await startHttpServer(async (req, res) => {
      const body = await readJsonBody(req);
      const method = String(body.method ?? '');
      const id = body.id;
      if (method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (method === 'initialize') {
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { serverInfo: { name: 'SseStreamable' } },
          })}\n\n`,
        );
        return;
      }
      if (method === 'tools/list') {
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [{ name: 'get_weather', description: '查询天气', inputSchema: { type: 'object' } }],
            },
          })}\n\n`,
        );
        return;
      }
      res.end(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: '晴 24°C' }] },
        })}\n\n`,
      );
    });

    const server: McpServerConfig = {
      id: 'srv_sse_resp',
      name: 'Weather',
      url: `${url}/mcp`,
      transport: 'streamable-http',
      enabled: true,
      tools: [],
    };
    const tools = await mcpDiscoverTools(server);
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, 'get_weather');

    const callRes = await mcpCallTool(server, 'get_weather', { city: 'Beijing' });
    assert.equal(callRes.ok, true);
    assert.equal(callRes.text, '晴 24°C');
  });

  it('Legacy HTTP+SSE (event: endpoint) 完成发现与工具调用', async () => {
    let activeStream: ServerResponse | null = null;
    const { url } = await startHttpServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        activeStream = res;
        res.write('event: endpoint\ndata: /messages\n\n');
        req.on('close', () => {
          if (activeStream === res) activeStream = null;
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/messages') {
        const body = await readJsonBody(req);
        const method = String(body.method ?? '');
        const id = body.id;
        res.writeHead(202);
        res.end();

        if (!activeStream || id === undefined) return;
        if (method === 'initialize') {
          activeStream.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: { serverInfo: { name: 'LegacySseMock' } },
            })}\n\n`,
          );
        } else if (method === 'tools/list') {
          activeStream.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [{ name: 'list_lights', description: '列出智能灯光', inputSchema: { type: 'object' } }],
              },
            })}\n\n`,
          );
        } else if (method === 'tools/call') {
          activeStream.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: { content: [{ type: 'text', text: 'living_room: on' }] },
            })}\n\n`,
          );
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const server: McpServerConfig = {
      id: 'srv_legacy',
      name: 'HomeAssistant',
      url: `${url}/sse`,
      transport: 'sse',
      enabled: true,
      tools: [],
    };

    const tools = await mcpDiscoverTools(server);
    assert.equal(tools.map((t) => t.name).join(','), 'list_lights');

    const callRes = await mcpCallTool(server, 'list_lights', {});
    assert.equal(callRes.ok, true);
    assert.equal(callRes.text, 'living_room: on');
  });
});

describe('Stage 2 · LightHost 动态挂载 MCP 工具与审批流端到端测试', () => {
  it('只读 MCP 工具自动执行，写操作 MCP 工具走审批后执行', async () => {
    const executedCalls: string[] = [];
    const { url } = await startHttpServer(async (req, res) => {
      const body = await readJsonBody(req);
      const method = String(body.method ?? '');
      const id = body.id;
      if (method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { serverInfo: { name: 'FeishuMock' } } }));
        return;
      }
      if (method === 'tools/call') {
        const params = (body.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        executedCalls.push(String(params.name));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `ok:${params.name}` }] },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const server: McpServerConfig = {
      id: 'srv_feishu',
      name: 'Feishu',
      url: `${url}/mcp`,
      transport: 'streamable-http',
      enabled: true,
      tools: [
        {
          name: 'search_docs',
          description: '搜索飞书文档',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        },
        {
          name: 'create_task',
          description: '创建飞书待办',
          inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
        },
      ],
    };

    const mcpTools = buildMcpAgentTools([server]);
    assert.equal(mcpTools.length, 2);
    const readTool = mcpTools.find((t) => t.name.endsWith('search_docs'))!;
    const writeTool = mcpTools.find((t) => t.name.endsWith('create_task'))!;
    assert.equal(readTool.needsApproval, false);
    assert.equal(writeTool.needsApproval, true);
    assert.equal(writeTool.describeApproval?.({ title: '周报' }).risk, 'medium');

    const root = await mkdtemp(join(tmpdir(), 'dsh-palm-mcp-host-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const dataDir = join(root, 'data');
    const workspaceDir = join(root, 'workspace');
    const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workspaceDir }) });
    const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));
    const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });

    let step = 0;
    const seenToolNames: string[][] = [];
    const fakeStream = async (
      _config: LightModelConfig,
      options: StreamOptions,
      handlers?: StreamHandlers,
    ): Promise<StreamResult> => {
      seenToolNames.push((options.tools ?? []).map((t) => t.name));
      step += 1;
      if (step === 1) {
        const tc: ToolCall = {
          id: 'call_read_1',
          type: 'function',
          function: { name: readTool.name, arguments: JSON.stringify({ q: '架构' }) },
        };
        return { text: '', thinking: '', toolCalls: [tc] };
      }
      if (step === 2) {
        const tc: ToolCall = {
          id: 'call_write_1',
          type: 'function',
          function: { name: writeTool.name, arguments: JSON.stringify({ title: '发版复盘' }) },
        };
        return { text: '', thinking: '', toolCalls: [tc] };
      }
      const reply = '已搜索文档并创建飞书待办。';
      handlers?.onText?.(reply);
      return { text: reply, thinking: '', toolCalls: [] };
    };

    const host = new LightHost({
      workspace: mount.workspace,
      shell,
      dataFs,
      model: {
        baseURL: 'https://api.deepseek.com',
        apiKey: 'test-key',
        model: 'deepseek-chat',
      },
      maxSteps: 6,
      approvalTimeoutMs: 5_000,
      questionTimeoutMs: 5_000,
      stream: fakeStream,
      getExtraTools: () => buildMcpAgentTools([server]),
    });

    const events: EngineEvent[] = [];
    let approvalCount = 0;
    host.onEvent((ev) => {
      events.push(ev);
      if (ev.event === 'approval.requested') {
        approvalCount += 1;
        const data = ev.data as { approval: { id: string } };
        void client.request('approvals.resolve', {
          approvalId: data.approval.id,
          decision: 'approve',
        });
      }
    });

    const client = new LocalEngineClient(host);
    await client.connect();

    const { session } = await client.request('sessions.create', {
      presetId: 'light',
      title: 'MCP 测试',
    });

    const donePromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待 run.finished 超时')), 10_000);
      host.onEvent((ev) => {
        if (ev.event === 'run.finished') {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    await client.request('sessions.send', {
      sessionId: session.id,
      text: '帮我查一下架构文档并建个待办',
    });
    await donePromise;

    assert.ok(seenToolNames[0]?.includes(readTool.name));
    assert.ok(seenToolNames[0]?.includes(writeTool.name));
    assert.equal(approvalCount, 1);
    assert.deepEqual(executedCalls, ['search_docs', 'create_task']);
    assert.ok(events.some((ev) => ev.event === 'run.finished'));
  });
});

describe('Metro .native.ts 零循环导入保护（Stage 2）', () => {
  it('mcpStorage.native.ts 不包含运行时同名自导入', async () => {
    const mcpNative = await readFile(join(ROOT, 'app/src/lib/mcpStorage.native.ts'), 'utf8');
    assert.doesNotMatch(mcpNative, /import\s+(?!type\s).*['"]\.\/mcpStorage['"]/);
  });
});
