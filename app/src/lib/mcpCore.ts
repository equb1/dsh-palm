/**
 * 移动端 MCP Client（Model Context Protocol · Streamable HTTP + Legacy HTTP/SSE）
 * 纯 TypeScript 核心（Node 可测，零 React Native / Expo 依赖）。
 *
 * 支持：
 * 1. Streamable HTTP（MCP 2025-03-26）：`POST <url>` + `Mcp-Session-Id` + JSON / SSE 双响应解析；
 * 2. Legacy HTTP+SSE：`GET <url>` 监听 `event: endpoint` 并双向路由 JSON-RPC 2.0；
 * 3. 动态发现远程工具（`tools/list`）并适配为 Crabstack `AgentTool[]`（读操作免弹窗，写操作走权限审批）。
 */
import type { AgentTool, ToolContext } from '../engine/light/types';

export type McpTransport = 'streamable-http' | 'sse';

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  enabled: boolean;
  /** 非敏感附加请求头 */
  headers?: Record<string, string>;
  /** 运行时鉴权 Bearer Token（落盘 JSON 前剥离，真机加密存入 SecureStore） */
  token?: string;
  hasToken?: boolean;
  /** 最近一次同步发现的远程工具列表 */
  tools: McpToolDef[];
  lastStatus?: 'idle' | 'ok' | 'error';
  lastError?: string;
  lastSyncedAt?: number;
}

export interface McpCallResult {
  ok: boolean;
  text: string;
  isError?: boolean;
  raw?: unknown;
}

export interface McpPresetTemplate {
  id: string;
  name: string;
  description: string;
  urlPlaceholder: string;
  transport: McpTransport;
  tokenHint: string;
}

export const MCP_PRESET_TEMPLATES: readonly McpPresetTemplate[] = [
  {
    id: 'feishu',
    name: '飞书 / Lark MCP',
    description: '读写飞书云文档、多维表格、日程与消息',
    urlPlaceholder: 'https://your-mcp-host.example.com/feishu/mcp',
    transport: 'streamable-http',
    tokenHint: 'Bearer Token / User Access Token',
  },
  {
    id: 'notion',
    name: 'Notion MCP',
    description: '检索与更新 Notion 页面与数据库',
    urlPlaceholder: 'https://mcp.notion.com/mcp',
    transport: 'streamable-http',
    tokenHint: 'Notion Integration Token (ntn_...)',
  },
  {
    id: 'github',
    name: 'GitHub MCP',
    description: '查看仓库、Issue、PR 与提交记录',
    urlPlaceholder: 'https://api.githubcopilot.com/mcp/',
    transport: 'streamable-http',
    tokenHint: 'GitHub Personal Access Token (ghp_...)',
  },
  {
    id: 'home-assistant',
    name: 'Home Assistant',
    description: '查询传感器状态并控制智能家居设备',
    urlPlaceholder: 'http://homeassistant.local:8123/mcp_server/sse',
    transport: 'sse',
    tokenHint: 'Home Assistant 长期访问令牌',
  },
  {
    id: 'custom',
    name: '自定义 MCP 服务',
    description: '连接任意私有 API、NAS 或团队内部 MCP Server',
    urlPlaceholder: 'https://api.example.com/mcp',
    transport: 'streamable-http',
    tokenHint: '可选 Bearer Token',
  },
];

const MCP_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 45_000;
const MAX_TOOL_OUTPUT_CHARS = 16_000;

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function sanitizeIdentifier(raw: string, fallback: string, maxLen: number): string {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

export function mcpServerSlug(server: Pick<McpServerConfig, 'id' | 'name'>): string {
  return sanitizeIdentifier(server.name, sanitizeIdentifier(server.id, 'mcp', 16), 18);
}

export function mcpQualifiedToolName(
  server: Pick<McpServerConfig, 'id' | 'name'>,
  toolName: string,
): string {
  const s = mcpServerSlug(server);
  const t = sanitizeIdentifier(toolName, 'tool', 36);
  return `mcp__${s}__${t}`.slice(0, 64);
}

const READ_ONLY_TOOL_RE =
  /^(?:get|list|search|find|query|read|fetch|describe|inspect|show|view|check|status|lookup|count|resolve)(?:[_-]|$)/i;

/** 推断远程 MCP 工具是否属于只读查询（只读工具免弹窗审批，写操作走审批保护） */
export function isReadOnlyMcpTool(toolName: string): boolean {
  return READ_ONLY_TOOL_RE.test(toolName.trim());
}

/** 校验 MCP 服务地址，仅允许 http(s) */
export function validateMcpUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 解析 SSE 文本块中的所有 JSON-RPC 事件负载 */
export function parseSseJsonRpcMessages(sseText: string): Array<{ event: string; data: string }> {
  const out: Array<{ event: string; data: string }> = [];
  const blocks = sseText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      out.push({ event, data: dataLines.join('\n') });
    }
  }
  return out;
}

function buildAuthHeaders(
  server: McpServerConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(server.headers ?? {}),
    ...extra,
  };
  if (server.token?.trim() && !Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) {
    const t = server.token.trim();
    headers.Authorization = /^bearer\s+/i.test(t) ? t : `Bearer ${t}`;
  }
  return headers;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal as unknown as RequestInit['signal'],
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

async function postStreamableJsonRpc(
  fetchImpl: typeof fetch,
  server: McpServerConfig,
  payload: Record<string, unknown>,
  options: {
    sessionId?: string | null;
    timeoutMs: number;
    signal?: AbortSignal;
    expectResponse?: boolean;
  },
): Promise<{ response: JsonRpcResponse | null; sessionId: string | null }> {
  const headers = buildAuthHeaders(server, {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(options.sessionId ? { 'Mcp-Session-Id': options.sessionId } : {}),
  });
  const res = await fetchWithTimeout(
    fetchImpl,
    server.url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    options.timeoutMs,
    options.signal,
  );

  const nextSessionId = res.headers.get('mcp-session-id') ?? options.sessionId ?? null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`);
  }
  if (options.expectResponse === false || res.status === 202 || res.status === 204) {
    return { response: null, sessionId: nextSessionId };
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const bodyText = await res.text();
  if (!bodyText.trim()) {
    return { response: null, sessionId: nextSessionId };
  }

  if (contentType.includes('text/event-stream')) {
    const events = parseSseJsonRpcMessages(bodyText);
    const targetId = payload.id;
    let fallbackMsg: JsonRpcResponse | null = null;
    for (const ev of events) {
      try {
        const parsed = JSON.parse(ev.data) as JsonRpcResponse;
        if (targetId !== undefined && parsed.id === targetId) {
          return { response: parsed, sessionId: nextSessionId };
        }
        if (parsed.result !== undefined || parsed.error !== undefined) {
          fallbackMsg = parsed;
        }
      } catch {
        // ignore non-json SSE data
      }
    }
    if (fallbackMsg) return { response: fallbackMsg, sessionId: nextSessionId };
    throw new Error('MCP SSE 响应中未包含有效的 JSON-RPC 结果');
  }

  const parsed = JSON.parse(bodyText) as JsonRpcResponse | JsonRpcResponse[];
  const item = Array.isArray(parsed)
    ? parsed.find((x) => x.id === payload.id) ?? parsed[0] ?? null
    : parsed;
  return { response: item, sessionId: nextSessionId };
}

/**
 * Legacy HTTP+SSE 传输通道：
 * 先 `GET <url>` 拿到 `event: endpoint`，随后通过该 endpoint 发送 JSON-RPC 并从 SSE 流匹配回包。
 */
async function runLegacySseRpc<T>(
  fetchImpl: typeof fetch,
  server: McpServerConfig,
  operation: (sendRpc: (method: string, params?: Record<string, unknown>, isNotification?: boolean) => Promise<unknown>) => Promise<T>,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<T> {
  const streamController = new AbortController();
  const onExternalAbort = () => streamController.abort();
  if (options.signal) {
    if (options.signal.aborted) streamController.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const overallTimer = setTimeout(() => streamController.abort(), options.timeoutMs);

  let endpointUrl: string | null = null;
  const endpointWaiter: {
    resolve: (u: string) => void;
    reject: (e: Error) => void;
  } = {
    resolve: () => {},
    reject: () => {},
  };
  const endpointPromise = new Promise<string>((resolve, reject) => {
    endpointWaiter.resolve = resolve;
    endpointWaiter.reject = reject;
  });

  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let rpcSeq = 1;

  try {
    const sseRes = await fetchImpl(server.url, {
      method: 'GET',
      headers: buildAuthHeaders(server, { Accept: 'text/event-stream' }),
      signal: streamController.signal as unknown as RequestInit['signal'],
    });
    if (!sseRes.ok) {
      const errText = await sseRes.text().catch(() => '');
      throw new Error(`SSE 连接失败 HTTP ${sseRes.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`);
    }
    const reader = sseRes.body?.getReader();
    if (!reader) {
      throw new Error('当前运行环境不支持流式 SSE 读取，建议改用 Streamable HTTP 端点');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    const pump = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sepIdx = buffer.search(/\r?\n\r?\n/);
          while (sepIdx >= 0) {
            const rawBlock = buffer.slice(0, sepIdx);
            const sepMatch = /\r?\n\r?\n/.exec(buffer.slice(sepIdx));
            buffer = buffer.slice(sepIdx + (sepMatch?.[0].length ?? 2));
            for (const ev of parseSseJsonRpcMessages(rawBlock)) {
              if (ev.event === 'endpoint' && !endpointUrl) {
                const resolved = new URL(ev.data.trim(), server.url).toString();
                endpointUrl = resolved;
                endpointWaiter.resolve(resolved);
              } else {
                try {
                  const msg = JSON.parse(ev.data) as JsonRpcResponse;
                  if (typeof msg.id === 'number' && pending.has(msg.id)) {
                    const waiter = pending.get(msg.id)!;
                    pending.delete(msg.id);
                    if (msg.error) {
                      waiter.reject(new Error(msg.error.message || `MCP Error ${msg.error.code ?? ''}`));
                    } else {
                      waiter.resolve(msg.result);
                    }
                  }
                } catch {
                  // ignore non-json events
                }
              }
            }
            sepIdx = buffer.search(/\r?\n\r?\n/);
          }
        }
      } catch (err) {
        if (!endpointUrl) endpointWaiter.reject(err instanceof Error ? err : new Error(String(err)));
        for (const [, waiter] of pending) {
          waiter.reject(err instanceof Error ? err : new Error(String(err)));
        }
        pending.clear();
      }
    })();

    const postTarget = await endpointPromise;

    const sendRpc = async (
      method: string,
      params?: Record<string, unknown>,
      isNotification = false,
    ): Promise<unknown> => {
      const id = isNotification ? undefined : rpcSeq++;
      const payload = isNotification
        ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
        : { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };

      const waitPromise =
        id !== undefined
          ? new Promise<unknown>((resolve, reject) => {
              pending.set(id, { resolve, reject });
            })
          : Promise.resolve(null);

      const postRes = await fetchWithTimeout(
        fetchImpl,
        postTarget,
        {
          method: 'POST',
          headers: buildAuthHeaders(server, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload),
        },
        options.timeoutMs,
        streamController.signal,
      );
      if (!postRes.ok) {
        if (id !== undefined) pending.delete(id);
        const txt = await postRes.text().catch(() => '');
        throw new Error(`HTTP ${postRes.status}${txt ? `: ${txt.slice(0, 160)}` : ''}`);
      }
      if (isNotification) return null;
      // 某些混合实现直接把 JSON-RPC 响应写在 POST body 里
      const postText = await postRes.text().catch(() => '');
      if (postText.trim()) {
        try {
          const direct = JSON.parse(postText) as JsonRpcResponse;
          if (direct.result !== undefined || direct.error !== undefined) {
            if (id !== undefined) pending.delete(id);
            if (direct.error) {
              throw new Error(direct.error.message || `MCP Error ${direct.error.code ?? ''}`);
            }
            return direct.result;
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && parseErr.message.startsWith('MCP Error')) throw parseErr;
        }
      }
      return waitPromise;
    };

    const result = await operation(sendRpc);
    streamController.abort();
    await pump.catch(() => undefined);
    return result;
  } finally {
    clearTimeout(overallTimer);
    streamController.abort();
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
  }
}

async function runMcpSession<T>(
  server: McpServerConfig,
  operation: (sendRpc: (method: string, params?: Record<string, unknown>, isNotification?: boolean) => Promise<unknown>) => Promise<T>,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const validUrl = validateMcpUrl(server.url);
  if (!validUrl) throw new Error('MCP 服务地址无效：请输入 http:// 或 https:// 开头的完整 URL');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 fetch 实现');
  const normalizedServer: McpServerConfig = { ...server, url: validUrl };
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

  if (normalizedServer.transport === 'sse') {
    return runLegacySseRpc(
      fetchImpl,
      normalizedServer,
      async (sendRpc) => {
        await sendRpc('initialize', {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'crabstack-mobile', version: '1.0.0' },
        });
        await sendRpc('notifications/initialized', undefined, true).catch(() => undefined);
        return operation(sendRpc);
      },
      { timeoutMs, ...(options.signal ? { signal: options.signal } : {}) },
    );
  }

  // Streamable HTTP
  let sessionId: string | null = null;
  let seq = 1;
  const sendRpc = async (
    method: string,
    params?: Record<string, unknown>,
    isNotification = false,
  ): Promise<unknown> => {
    const id = isNotification ? undefined : seq++;
    const payload: Record<string, unknown> = isNotification
      ? { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
      : { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
    const { response, sessionId: nextSid } = await postStreamableJsonRpc(
      fetchImpl,
      normalizedServer,
      payload,
      {
        sessionId,
        timeoutMs,
        ...(options.signal ? { signal: options.signal } : {}),
        expectResponse: !isNotification,
      },
    );
    if (nextSid) sessionId = nextSid;
    if (isNotification) return null;
    if (!response) throw new Error(`MCP 响应为空（${method}）`);
    if (response.error) {
      throw new Error(response.error.message || `MCP Error ${response.error.code ?? ''}`);
    }
    return response.result;
  };

  await sendRpc('initialize', {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'crabstack-mobile', version: '1.0.0' },
  });
  await sendRpc('notifications/initialized', undefined, true).catch(() => undefined);
  return operation(sendRpc);
}

/** 连接远程 MCP Server 并拉取工具清单（`tools/list`） */
export async function mcpDiscoverTools(
  server: McpServerConfig,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<McpToolDef[]> {
  return runMcpSession(
    server,
    async (sendRpc) => {
      const res = (await sendRpc('tools/list', {})) as { tools?: unknown[] } | null;
      const rawTools = Array.isArray(res?.tools) ? res.tools : [];
      const out: McpToolDef[] = [];
      for (const item of rawTools) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as { name?: unknown; description?: unknown; inputSchema?: unknown };
        if (typeof obj.name !== 'string' || !obj.name.trim()) continue;
        out.push({
          name: obj.name.trim(),
          ...(typeof obj.description === 'string' && obj.description.trim()
            ? { description: obj.description.trim() }
            : {}),
          ...(obj.inputSchema && typeof obj.inputSchema === 'object'
            ? { inputSchema: obj.inputSchema as Record<string, unknown> }
            : {}),
        });
      }
      return out;
    },
    { timeoutMs: options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, ...options },
  );
}

/** 将 MCP `tools/call` 的 content 数组整理为模型与用户可读文本 */
export function formatMcpCallResult(result: unknown): McpCallResult {
  if (!result || typeof result !== 'object') {
    return { ok: true, text: String(result ?? '（空返回）'), raw: result };
  }
  const obj = result as { content?: unknown[]; isError?: boolean; structuredContent?: unknown };
  const isError = obj.isError === true;
  const parts: string[] = [];
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as {
        type?: string;
        text?: string;
        mimeType?: string;
        resource?: { uri?: string; text?: string };
      };
      if (b.type === 'text' && typeof b.text === 'string') {
        parts.push(b.text);
      } else if (b.type === 'resource' && b.resource) {
        parts.push(
          b.resource.text
            ? `[资源 ${b.resource.uri ?? ''}]\n${b.resource.text}`
            : `[资源 ${b.resource.uri ?? ''}]`,
        );
      } else if (b.type === 'image') {
        parts.push(`[图片内容 ${b.mimeType ?? 'image'}]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  }
  if (parts.length === 0 && obj.structuredContent !== undefined) {
    parts.push(JSON.stringify(obj.structuredContent, null, 2));
  }
  const rawText = parts.join('\n').trim() || JSON.stringify(result);
  const text =
    rawText.length > MAX_TOOL_OUTPUT_CHARS
      ? `${rawText.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（MCP 返回已截断）`
      : rawText;
  return { ok: !isError, isError, text, raw: result };
}

/** 调用远程 MCP 工具（`tools/call`） */
export async function mcpCallTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown> = {},
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<McpCallResult> {
  try {
    const result = await runMcpSession(
      server,
      async (sendRpc) =>
        sendRpc('tools/call', {
          name: toolName,
          arguments: args,
        }),
      { timeoutMs: options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, ...options },
    );
    return formatMcpCallResult(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, isError: true, text: `MCP 调用失败（${server.name}/${toolName}）：${msg}` };
  }
}

/**
 * 将已启用的 MCP Server 工具清单适配为 Crabstack `AgentTool[]`：
 * - 工具名：`mcp__<server>__<tool>`，保证 OpenAI/DeepSeek function calling 命名合法且不撞内置工具；
 * - 读操作自动免打扰，写操作在 `workspace-write` 模式下触发用户审批卡。
 */
export function buildMcpAgentTools(
  servers: McpServerConfig[],
  options: { fetchImpl?: typeof fetch } = {},
): AgentTool[] {
  const tools: AgentTool[] = [];
  const usedNames = new Set<string>();

  for (const server of servers) {
    if (!server.enabled || !server.tools || server.tools.length === 0) continue;
    for (const def of server.tools) {
      let qualified = mcpQualifiedToolName(server, def.name);
      if (usedNames.has(qualified)) {
        qualified = `${qualified.slice(0, 58)}_${usedNames.size}`;
      }
      usedNames.add(qualified);

      const readOnly = isReadOnlyMcpTool(def.name);
      const schema: Record<string, unknown> =
        def.inputSchema && typeof def.inputSchema === 'object' && def.inputSchema.type === 'object'
          ? def.inputSchema
          : {
              type: 'object',
              properties:
                (def.inputSchema as { properties?: Record<string, unknown> } | undefined)
                  ?.properties ?? {},
            };

      tools.push({
        name: qualified,
        description: `[MCP·${server.name}] ${def.description || def.name}`,
        parameters: schema,
        needsApproval: !readOnly,
        describeApproval: (rawArgs: Record<string, unknown>) => {
          const argsPreview = JSON.stringify(rawArgs ?? {}).slice(0, 240);
          return {
            title: `调用外部 MCP：${server.name} · ${def.name}`,
            summary: `将向远程 MCP 服务「${server.name}」发起工具调用 ${def.name}${argsPreview && argsPreview !== '{}' ? ` · 参数：${argsPreview}` : ''}`,
            command: `${server.url} → ${def.name}`,
            risk: 'medium' as const,
          };
        },
        execute: async (rawArgs: Record<string, unknown>, ctx: ToolContext) => {
          const callRes = await mcpCallTool(server, def.name, rawArgs ?? {}, {
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            signal: ctx.signal,
          });
          if (!callRes.ok) {
            throw new Error(callRes.text || `MCP 工具 ${def.name} 调用失败`);
          }
          return callRes.text;
        },
      });
    }
  }

  return tools;
}
