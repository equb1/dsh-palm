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

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** MCP 2025-03-26 标准工具安全注解（优先用于只读/写入判定） */
  annotations?: McpToolAnnotations;
}

export interface McpOAuthMetadata {
  issuer: string;
  tokenEndpoint: string;
  clientId: string;
  scope?: string;
  expiresAt?: number;
  hasRefreshToken?: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  enabled: boolean;
  /** 非敏感附加请求头 */
  headers?: Record<string, string>;
  /** 鉴权头格式：默认 bearer（Authorization: Bearer <token>）；raw 为裸 Authorization: <token> */
  authScheme?: 'bearer' | 'raw';
  /** 运行时鉴权 Token（落盘 JSON 前剥离，真机加密存入 SecureStore） */
  token?: string;
  hasToken?: boolean;
  /** 运行时 OAuth Refresh Token（落盘 JSON 前剥离，真机加密存入 SecureStore） */
  refreshToken?: string;
  /** OAuth 2.1 非敏感续期元数据 */
  oauth?: McpOAuthMetadata;
  /** 最近一次同步发现的远程工具列表 */
  tools: McpToolDef[];
  /** 用户在连接器面板中手动停用的工具名列表 */
  disabledTools?: string[];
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

const EXPLICIT_LOCAL_PREFIX_RE = /^\s*(?:\/(?:local|full|proot)|本地运行环境|完整模式|完整引擎)\b/i;

/**
 * 判断用户输入是否指向当前本机已启用的手机端远程 MCP 服务（例如「腾讯文档」「Notion」「GitHub」等）：
 * 用于避免自动路由把 MCP 对话误切进没有手机端 MCP 路由器的完整引擎（proot）。
 */
export function textTargetsEnabledMcp(rawText: string, servers: McpServerConfig[]): boolean {
  const clean = String(rawText ?? '').trim();
  if (!clean || EXPLICIT_LOCAL_PREFIX_RE.test(clean)) return false;
  const enabled = servers.filter((s) => s.enabled && s.tools.length > 0);
  if (enabled.length === 0) return false;
  const lower = clean.toLowerCase();
  if (/\bmcp\b/i.test(clean)) return true;

  for (const srv of enabled) {
    const nameLower = srv.name.trim().toLowerCase();
    if (nameLower.length >= 2 && lower.includes(nameLower)) return true;
    const slug = mcpServerSlug(srv);
    if (slug.length >= 3 && !slug.startsWith('mcp_') && lower.includes(slug)) return true;
    const urlLower = srv.url.toLowerCase();
    if (
      urlLower.includes('docs.qq.com') &&
      /(?:腾讯文档|tencent[\s_-]*docs|在线文档|智能文档|云文档|腾讯表格|收集表|docs\.qq\.com|最近(?:的|编辑|打开)?(?:在线)?文档)/i.test(
        clean,
      )
    ) {
      return true;
    }
    if (
      (urlLower.includes('feishu.cn') || urlLower.includes('larksuite.com')) &&
      /(?:飞书|feishu|lark|多维表格)/i.test(clean)
    ) {
      return true;
    }
    if (
      urlLower.includes('deepwiki.com') &&
      /(?:deepwiki|源码架构|开源仓库|开源项目|github\s*(?:仓库|项目|开源|上)|github\.com)/i.test(
        clean,
      )
    ) {
      return true;
    }
    if (
      urlLower.includes('context7.com') &&
      /(?:context7|官方文档|sdk\s*文档|api\s*文档)/i.test(clean)
    ) {
      return true;
    }
    try {
      const host = new URL(srv.url).hostname.toLowerCase().replace(/^www\./, '');
      const rootLabel = host.split('.').slice(-2, -1)[0] ?? '';
      if (rootLabel.length >= 4 && rootLabel !== 'qq' && lower.includes(rootLabel)) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function mcpQualifiedToolName(
  server: Pick<McpServerConfig, 'id' | 'name'>,
  toolName: string,
): string {
  const s = mcpServerSlug(server);
  const t = sanitizeIdentifier(toolName, 'tool', 36);
  return `mcp__${s}__${t}`.slice(0, 64);
}

/** 返回某个 MCP 服务当前未被用户手动停用的有效工具列表 */
export function activeToolsOfServer(server: McpServerConfig): McpToolDef[] {
  const all = Array.isArray(server.tools) ? server.tools : [];
  if (!Array.isArray(server.disabledTools) || server.disabledTools.length === 0) return all;
  const disabled = new Set(server.disabledTools);
  return all.filter((t) => !disabled.has(t.name));
}

const READ_ONLY_TOOL_RE =
  /^(?:get|list|search|find|query|read|fetch|describe|inspect|show|view|check|status|lookup|count|resolve)(?:[_-]|$)/i;

/**
 * 推断远程 MCP 工具是否属于只读查询（只读工具免弹窗审批，写操作走审批保护）：
 * 优先尊重 MCP 2025-03-26 `annotations.readOnlyHint` / `destructiveHint`，其次回退名称正则。
 */
export function isReadOnlyMcpTool(toolOrName: string | McpToolDef): boolean {
  if (typeof toolOrName !== 'string') {
    if (toolOrName.annotations?.destructiveHint === true) return false;
    if (typeof toolOrName.annotations?.readOnlyHint === 'boolean') {
      return toolOrName.annotations.readOnlyHint;
    }
    return READ_ONLY_TOOL_RE.test(toolOrName.name.trim());
  }
  return READ_ONLY_TOOL_RE.test(toolOrName.trim());
}

export interface ParsedMcpImportEntry {
  name: string;
  url: string;
  transport: McpTransport;
  token?: string;
  authScheme?: 'bearer' | 'raw';
  headers?: Record<string, string>;
}

/**
 * 解析主流 Agent（Claude Desktop / Cursor / Cherry Studio / 单服务 JSON）的 MCP 配置片段。
 * 支持 `{ "mcpServers": { "name": { "url": "...", "headers": {...} } } }`、单对象或数组。
 */
export function parseMcpConfigJson(raw: string): {
  entries: ParsedMcpImportEntry[];
  skippedStdioCount: number;
  error?: string;
} {
  const trimmed = String(raw ?? '')
    .trim()
    .replace(/^```(?:json|jsonc)?\s*\r?\n/i, '')
    .replace(/\r?\n```\s*$/i, '')
    .trim();
  if (!trimmed) {
    return { entries: [], skippedStdioCount: 0, error: '请先粘贴 JSON 配置内容' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      entries: [],
      skippedStdioCount: 0,
      error: `JSON 格式有误：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const rawItems: Array<{ name: string; cfg: Record<string, unknown> }> = [];
  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : `MCP ${idx + 1}`;
        rawItems.push({ name, cfg: rec });
      }
    });
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const serversMap =
      (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
        ? (obj.mcpServers as Record<string, unknown>)
        : obj.servers && typeof obj.servers === 'object' && !Array.isArray(obj.servers)
          ? (obj.servers as Record<string, unknown>)
          : null);
    if (serversMap) {
      for (const [k, v] of Object.entries(serversMap)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const rec = v as Record<string, unknown>;
          const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : k;
          rawItems.push({ name, cfg: rec });
        }
      }
    } else if (typeof obj.url === 'string' || typeof obj.serverUrl === 'string' || typeof obj.baseUrl === 'string') {
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '自定义 MCP';
      rawItems.push({ name, cfg: obj });
    } else {
      // 允许直接粘贴裸字典 `{ "notion": { "url": "..." } }`
      for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          rawItems.push({ name: k, cfg: v as Record<string, unknown> });
        }
      }
    }
  }

  const entries: ParsedMcpImportEntry[] = [];
  let skippedStdioCount = 0;

  for (const { name, cfg } of rawItems) {
    const rawUrl =
      (typeof cfg.url === 'string' && cfg.url) ||
      (typeof cfg.serverUrl === 'string' && cfg.serverUrl) ||
      (typeof cfg.baseUrl === 'string' && cfg.baseUrl) ||
      '';
    const validUrl = validateMcpUrl(rawUrl);
    if (!validUrl) {
      if (typeof cfg.command === 'string' && cfg.command.trim()) {
        skippedStdioCount += 1;
      }
      continue;
    }

    const typeHint = String(cfg.transport ?? cfg.type ?? '').toLowerCase();
    const transport: McpTransport =
      typeHint === 'sse' || (!typeHint && /\/sse(?:\?|$)/i.test(validUrl))
        ? 'sse'
        : 'streamable-http';

    let token = typeof cfg.token === 'string' ? cfg.token.trim() : '';
    let authScheme: 'bearer' | 'raw' = cfg.authScheme === 'raw' ? 'raw' : 'bearer';
    const extraHeaders: Record<string, string> = {};

    if (cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)) {
      for (const [hk, hv] of Object.entries(cfg.headers as Record<string, unknown>)) {
        if (!hk.trim() || typeof hv !== 'string' || !hv.trim()) continue;
        if (hk.toLowerCase() === 'authorization' && !token) {
          const val = hv.trim();
          if (/^bearer\s+/i.test(val)) {
            token = val.replace(/^bearer\s+/i, '').trim();
            authScheme = 'bearer';
          } else {
            token = val;
            authScheme = 'raw';
          }
        } else {
          extraHeaders[hk.trim()] = hv.trim();
        }
      }
    }

    entries.push({
      name: name.trim() || '自定义 MCP',
      url: validUrl,
      transport,
      ...(token ? { token, authScheme } : {}),
      ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
    });
  }

  if (entries.length === 0) {
    return {
      entries,
      skippedStdioCount,
      error:
        skippedStdioCount > 0
          ? `检测到 ${skippedStdioCount} 个电脑端 stdio 命令配置（command/args），手机端仅支持含 http(s) url 的远程 MCP 服务。`
          : '未在 JSON 中找到有效的远程 MCP 地址（需包含 http/https url 字段）',
    };
  }
  return { entries, skippedStdioCount };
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
    if (server.authScheme === 'raw') {
      headers.Authorization = t;
    } else {
      headers.Authorization = /^bearer\s+/i.test(t) ? t : `Bearer ${t}`;
    }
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
        const obj = item as {
          name?: unknown;
          description?: unknown;
          inputSchema?: unknown;
          annotations?: unknown;
        };
        if (typeof obj.name !== 'string' || !obj.name.trim()) continue;
        let annotations: McpToolAnnotations | undefined;
        if (obj.annotations && typeof obj.annotations === 'object' && !Array.isArray(obj.annotations)) {
          const ann = obj.annotations as Record<string, unknown>;
          const parsedAnn: McpToolAnnotations = {
            ...(typeof ann.readOnlyHint === 'boolean' ? { readOnlyHint: ann.readOnlyHint } : {}),
            ...(typeof ann.destructiveHint === 'boolean' ? { destructiveHint: ann.destructiveHint } : {}),
            ...(typeof ann.idempotentHint === 'boolean' ? { idempotentHint: ann.idempotentHint } : {}),
            ...(typeof ann.openWorldHint === 'boolean' ? { openWorldHint: ann.openWorldHint } : {}),
          };
          if (Object.keys(parsedAnn).length > 0) annotations = parsedAnn;
        }
        out.push({
          name: obj.name.trim(),
          ...(typeof obj.description === 'string' && obj.description.trim()
            ? { description: obj.description.trim() }
            : {}),
          ...(obj.inputSchema && typeof obj.inputSchema === 'object'
            ? { inputSchema: obj.inputSchema as Record<string, unknown> }
            : {}),
          ...(annotations ? { annotations } : {}),
        });
      }
      return out;
    },
    { timeoutMs: options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, ...options },
  );
}

const TRANSPORT_MISMATCH_RE =
  /\b405\b|method not allowed|SSE 连接失败|不支持流式 SSE|MCP SSE 响应中未包含/i;
const AUTH_MISMATCH_RE = /\b(?:401|403)\b|invalid_token|unauthorized|bearer token required/i;

/**
 * 带自动协议与鉴权格式自愈的 MCP 握手：
 * - 若保存为 `sse` 但远端只支持 Streamable HTTP（返回 405 等），自动切到 `streamable-http`（反之亦然）；
 * - 若带 Token 返回 401/403，自动切换 `bearer` / `raw` 鉴权头格式重试；
 * - 任一兜底成功即返回最终生效的 `{ tools, transport, authScheme }` 供持久化纠偏。
 */
export async function mcpDiscoverToolsWithFallback(
  server: McpServerConfig,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ tools: McpToolDef[]; transport: McpTransport; authScheme: 'bearer' | 'raw' }> {
  const initialTransport: McpTransport = server.transport;
  const initialScheme: 'bearer' | 'raw' = server.authScheme === 'raw' ? 'raw' : 'bearer';
  const altTransport: McpTransport = initialTransport === 'sse' ? 'streamable-http' : 'sse';
  const altScheme: 'bearer' | 'raw' = initialScheme === 'raw' ? 'bearer' : 'raw';
  const hasToken = Boolean(server.token?.trim());

  const runOnce = async (
    transport: McpTransport,
    authScheme: 'bearer' | 'raw',
  ): Promise<{ tools: McpToolDef[]; transport: McpTransport; authScheme: 'bearer' | 'raw' }> => {
    const tools = await mcpDiscoverTools({ ...server, transport, authScheme }, options);
    return { tools, transport, authScheme };
  };

  let firstErr: unknown;
  try {
    return await runOnce(initialTransport, initialScheme);
  } catch (err) {
    firstErr = err;
  }

  const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
  const triedTransportFlip = TRANSPORT_MISMATCH_RE.test(firstMsg);

  if (triedTransportFlip) {
    try {
      return await runOnce(altTransport, initialScheme);
    } catch (secondErr) {
      const secondMsg = secondErr instanceof Error ? secondErr.message : String(secondErr);
      if (hasToken && AUTH_MISMATCH_RE.test(secondMsg)) {
        try {
          return await runOnce(altTransport, altScheme);
        } catch {
          throw secondErr;
        }
      }
      throw secondErr;
    }
  }

  if (hasToken && AUTH_MISMATCH_RE.test(firstMsg)) {
    try {
      return await runOnce(initialTransport, altScheme);
    } catch {
      // 保持原错误
    }
  }

  throw firstErr;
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

/** 调用远程 MCP 工具（`tools/call`），支持 405 协议切换与 401 Bearer/Raw 自动重试 */
export async function mcpCallTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown> = {},
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<McpCallResult> {
  const execOnce = async (
    transport: McpTransport,
    authScheme: 'bearer' | 'raw',
  ): Promise<McpCallResult> => {
    const result = await runMcpSession(
      { ...server, transport, authScheme },
      async (sendRpc) =>
        sendRpc('tools/call', {
          name: toolName,
          arguments: args,
        }),
      { timeoutMs: options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, ...options },
    );
    return formatMcpCallResult(result);
  };

  const initialTransport: McpTransport = server.transport;
  const initialScheme: 'bearer' | 'raw' = server.authScheme === 'raw' ? 'raw' : 'bearer';
  const altTransport: McpTransport = initialTransport === 'sse' ? 'streamable-http' : 'sse';
  const altScheme: 'bearer' | 'raw' = initialScheme === 'raw' ? 'bearer' : 'raw';
  const hasToken = Boolean(server.token?.trim());

  let firstErr: unknown;
  try {
    return await execOnce(initialTransport, initialScheme);
  } catch (err) {
    firstErr = err;
  }

  const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
  if (TRANSPORT_MISMATCH_RE.test(firstMsg)) {
    try {
      return await execOnce(altTransport, initialScheme);
    } catch (secondErr) {
      const secondMsg = secondErr instanceof Error ? secondErr.message : String(secondErr);
      if (hasToken && AUTH_MISMATCH_RE.test(secondMsg)) {
        try {
          return await execOnce(altTransport, altScheme);
        } catch (thirdErr) {
          const msg = thirdErr instanceof Error ? thirdErr.message : String(thirdErr);
          return { ok: false, isError: true, text: `MCP 调用失败（${server.name}/${toolName}）：${msg}` };
        }
      }
      return { ok: false, isError: true, text: `MCP 调用失败（${server.name}/${toolName}）：${secondMsg}` };
    }
  }

  if (hasToken && AUTH_MISMATCH_RE.test(firstMsg)) {
    try {
      return await execOnce(initialTransport, altScheme);
    } catch {
      // 保留首次错误
    }
  }

  return { ok: false, isError: true, text: `MCP 调用失败（${server.name}/${toolName}）：${firstMsg}` };
}

export const MCP_RECOMMENDED_ENABLED_SERVERS = 3;
export const MCP_MAX_ENABLED_SERVERS = 5;
export const MCP_PER_SERVER_SMART_ROUTER_THRESHOLD = 16;
export const MCP_SOFT_TOOL_WARN_LIMIT = 24;
export const MCP_HARD_ACTIVE_TOOL_LIMIT = 48;
export const MCP_TOOL_DESC_MAX_CHARS = 240;

const SENSITIVE_HEADER_RE = /(?:authorization|token|secret|api[-_]?key|cookie|password|credential)/i;

export interface McpToolBudget {
  enabledServerCount: number;
  maxEnabledServers: number;
  recommendedEnabledServers: number;
  smartRouterActive: boolean;
  totalTools: number;
  injectedTools: number;
  truncatedTools: number;
  estimatedTokensPerTurn: number;
  level: 'healthy' | 'warn' | 'over-limit';
  hint?: string;
}

export interface VaultMcpServerBackup {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  enabled: boolean;
  hasToken: boolean;
  headers?: Record<string, string>;
  toolCount?: number;
}

function compactToolDescription(raw: string | undefined, fallback: string): string {
  const cleaned = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  return base.length > MCP_TOOL_DESC_MAX_CHARS
    ? `${base.slice(0, MCP_TOOL_DESC_MAX_CHARS - 1).trimEnd()}…`
    : base;
}

/**
 * 计算当前已启用 MCP 的连接预算与健康档位：
 * - 传 `options.smartRouter: true` 时（手机端运行时主口径）：限制核心为**同时启用的连接器数量**
 *   （推荐 ≤3 个，硬上限 5 个），大服务由智能工具路由零截断覆盖，绝不因单服务工具多而误报截断红警。
 * - 默认（兼容传统直挂模式）：按工具数 24 预警 / 48 截断计算。
 */
export function computeMcpToolBudget(
  servers: McpServerConfig[],
  options: { smartRouter?: boolean } = {},
): McpToolBudget {
  let enabledServerCount = 0;
  let totalTools = 0;
  let estimatedTokens = 0;
  let hasLargeServer = false;
  let directToolsInHybrid = 0;
  let directTokensInHybrid = 0;

  for (const server of servers) {
    if (!server.enabled) continue;
    enabledServerCount += 1;
    const tools = Array.isArray(server.tools) ? server.tools : [];
    const isLarge = tools.length > MCP_PER_SERVER_SMART_ROUTER_THRESHOLD;
    if (isLarge) hasLargeServer = true;
    for (const def of tools) {
      totalTools += 1;
      const descLen = compactToolDescription(def.description, def.name).length;
      const schemaLen = def.inputSchema ? JSON.stringify(def.inputSchema).length : 48;
      const est = Math.max(90, Math.round((descLen + schemaLen + 96) / 3.2));
      if (totalTools <= MCP_HARD_ACTIVE_TOOL_LIMIT) {
        estimatedTokens += est;
      }
      if (!isLarge && directToolsInHybrid < MCP_PER_SERVER_SMART_ROUTER_THRESHOLD) {
        directToolsInHybrid += 1;
        directTokensInHybrid += est;
      }
    }
  }

  const smartRouterActive =
    Boolean(options.smartRouter) && (hasLargeServer || totalTools > MCP_SOFT_TOOL_WARN_LIMIT);

  if (options.smartRouter) {
    const injectedTools = smartRouterActive ? directToolsInHybrid + 3 : totalTools;
    const routerTokens = smartRouterActive ? directTokensInHybrid + 520 : estimatedTokens;
    const level: McpToolBudget['level'] =
      enabledServerCount > MCP_MAX_ENABLED_SERVERS
        ? 'over-limit'
        : enabledServerCount > MCP_RECOMMENDED_ENABLED_SERVERS
          ? 'warn'
          : 'healthy';
    const hint =
      level === 'over-limit'
        ? `当前已开启 ${enabledServerCount} 个连接器，超出同时开启 ${MCP_MAX_ENABLED_SERVERS} 个上限，请先停用暂不使用的连接器。`
        : level === 'warn'
          ? `当前已开启 ${enabledServerCount} / ${MCP_MAX_ENABLED_SERVERS} 个连接器，建议平时保持开启最常用的 2–3 个，让模型选型更精准。`
          : undefined;
    return {
      enabledServerCount,
      maxEnabledServers: MCP_MAX_ENABLED_SERVERS,
      recommendedEnabledServers: MCP_RECOMMENDED_ENABLED_SERVERS,
      smartRouterActive,
      totalTools,
      injectedTools,
      truncatedTools: 0,
      estimatedTokensPerTurn: routerTokens,
      level,
      ...(hint ? { hint } : {}),
    };
  }

  const injectedTools = Math.min(totalTools, MCP_HARD_ACTIVE_TOOL_LIMIT);
  const truncatedTools = Math.max(0, totalTools - MCP_HARD_ACTIVE_TOOL_LIMIT);
  const level: McpToolBudget['level'] =
    truncatedTools > 0
      ? 'over-limit'
      : totalTools > MCP_SOFT_TOOL_WARN_LIMIT
        ? 'warn'
        : 'healthy';

  const hint =
    level === 'over-limit'
      ? `已启用 ${totalTools} 个工具，超出单轮 ${MCP_HARD_ACTIVE_TOOL_LIMIT} 个上限（已自动截断 ${truncatedTools} 个），建议停用暂不使用的连接器。`
      : level === 'warn'
        ? `当前已开启 ${totalTools} 个外部工具（约 ~${(estimatedTokens / 1000).toFixed(1)}k tok/轮），建议仅开启常用连接器以保持响应速度与准确率。`
        : undefined;

  return {
    enabledServerCount,
    maxEnabledServers: MCP_MAX_ENABLED_SERVERS,
    recommendedEnabledServers: MCP_RECOMMENDED_ENABLED_SERVERS,
    smartRouterActive: false,
    totalTools,
    injectedTools,
    truncatedTools,
    estimatedTokensPerTurn: estimatedTokens,
    level,
    ...(hint ? { hint } : {}),
  };
}

/** 导出给 Vault 备份的脱敏 MCP 列表：严格剥离 Token 明文与敏感 Header */
export function exportMcpServersForVault(servers: McpServerConfig[]): VaultMcpServerBackup[] {
  const out: VaultMcpServerBackup[] = [];
  for (const server of servers) {
    const cleanUrl = validateMcpUrl(server.url);
    if (!cleanUrl || !server.name?.trim()) continue;
    let safeHeaders: Record<string, string> | undefined;
    if (server.headers && typeof server.headers === 'object') {
      const filtered: Record<string, string> = {};
      for (const [k, v] of Object.entries(server.headers)) {
        if (!k || SENSITIVE_HEADER_RE.test(k)) continue;
        if (typeof v === 'string' && v.trim()) filtered[k] = v.trim();
      }
      if (Object.keys(filtered).length > 0) safeHeaders = filtered;
    }
    const hadAuthHeader = Boolean(
      server.headers && Object.keys(server.headers).some((k) => SENSITIVE_HEADER_RE.test(k)),
    );
    out.push({
      id: server.id,
      name: server.name.trim(),
      url: cleanUrl,
      transport: server.transport === 'sse' ? 'sse' : 'streamable-http',
      enabled: Boolean(server.enabled),
      hasToken: Boolean(server.hasToken || server.token?.trim() || hadAuthHeader),
      ...(safeHeaders ? { headers: safeHeaders } : {}),
      toolCount: Array.isArray(server.tools) ? server.tools.length : 0,
    });
  }
  return out;
}

/** 将用户勾选的备份 MCP 列表安全合入本机配置（需 Token 项强制暂不启用并提示补填） */
export function mergeImportedMcpServers(
  existing: McpServerConfig[],
  backups: VaultMcpServerBackup[],
  selectedIds: Iterable<string>,
): {
  merged: McpServerConfig[];
  importedCount: number;
  needsTokenCount: number;
  autoSyncIds: string[];
} {
  const wanted = new Set(selectedIds);
  const byId = new Map<string, McpServerConfig>();
  const ordered: McpServerConfig[] = existing.map((item) => {
    byId.set(item.id, item);
    return item;
  });

  let importedCount = 0;
  let needsTokenCount = 0;
  const autoSyncIds: string[] = [];

  for (const raw of backups) {
    if (!wanted.has(raw.id)) continue;
    const cleanUrl = validateMcpUrl(raw.url);
    const cleanName = String(raw.name ?? '').trim();
    if (!cleanUrl || !cleanName) continue;

    const prev =
      byId.get(raw.id) ??
      ordered.find((item) => validateMcpUrl(item.url)?.toLowerCase() === cleanUrl.toLowerCase());

    const safeHeaders = raw.headers
      ? Object.fromEntries(
          Object.entries(raw.headers).filter(
            ([k, v]) => k && !SENSITIVE_HEADER_RE.test(k) && typeof v === 'string' && v.trim(),
          ),
        )
      : undefined;

    const alreadyHasLocalToken = Boolean(prev?.hasToken || prev?.token?.trim());
    const missingRequiredToken = Boolean(raw.hasToken && !alreadyHasLocalToken);
    const targetId = prev?.id ?? raw.id;

    const nextConfig: McpServerConfig = {
      id: targetId,
      name: cleanName,
      url: cleanUrl,
      transport: raw.transport === 'sse' ? 'sse' : 'streamable-http',
      enabled: missingRequiredToken ? false : Boolean(raw.enabled),
      ...(safeHeaders && Object.keys(safeHeaders).length > 0 ? { headers: safeHeaders } : {}),
      ...(prev?.token ? { token: prev.token } : {}),
      ...(alreadyHasLocalToken ? { hasToken: true } : {}),
      tools: prev?.tools ?? [],
      lastStatus: missingRequiredToken ? 'idle' : prev?.lastStatus ?? 'idle',
      ...(missingRequiredToken
        ? { lastError: '从备份导入：请补填 Token 后再启用' }
        : prev?.lastError
          ? { lastError: prev.lastError }
          : {}),
      ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
    };

    const idx = ordered.findIndex((item) => item.id === targetId);
    if (idx >= 0) {
      ordered[idx] = nextConfig;
    } else {
      ordered.unshift(nextConfig);
    }
    byId.set(targetId, nextConfig);
    importedCount += 1;
    if (missingRequiredToken) {
      needsTokenCount += 1;
    } else if (nextConfig.enabled) {
      autoSyncIds.push(targetId);
    }
  }

  return { merged: ordered, importedCount, needsTokenCount, autoSyncIds };
}

const MCP_SEARCH_SYNONYMS: ReadonlyArray<[RegExp, string[]]> = [
  [/新建|创建|生成|新增/u, ['create', 'new', 'add']],
  [/文档|在线文档|文章/u, ['doc', 'smartcanvas', 'document', 'file', 'mdx']],
  [/表格|电子表格/u, ['sheet', 'table', 'cell', 'spreadsheet']],
  [/幻灯片|演示|ppt/iu, ['slide', 'ppt', 'presentation']],
  [/收集表|表单|问卷/u, ['form', 'survey']],
  [/搜索|查找|查询|检索/u, ['search', 'find', 'query', 'lookup']],
  [/列表|最近|目录|查看/u, ['list', 'recent', 'get', 'show', 'info']],
  [/编辑|修改|写入|插入|更新/u, ['edit', 'update', 'write', 'insert', 'set']],
  [/删除|移除/u, ['delete', 'remove']],
  [/分享|权限|导出/u, ['share', 'permission', 'export']],
];

function expandMcpSearchTokens(rawQuery: string): string[] {
  const tokens = new Set<string>();
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return [];
  for (const part of trimmed.split(/[\s,，、/._-]+/)) {
    if (part.length >= 1) tokens.add(part);
  }
  for (const [re, extras] of MCP_SEARCH_SYNONYMS) {
    if (re.test(rawQuery)) {
      for (const ex of extras) tokens.add(ex);
    }
  }
  return Array.from(tokens);
}

function findEnabledMcpServer(
  servers: McpServerConfig[],
  serverRef: string,
): McpServerConfig | undefined {
  const enabled = servers.filter((s) => s.enabled && s.tools.length > 0);
  if (enabled.length === 0) return undefined;
  const clean = serverRef.trim().toLowerCase();
  if (!clean) return enabled.length === 1 ? enabled[0] : undefined;
  return (
    enabled.find((s) => s.id.toLowerCase() === clean) ??
    enabled.find((s) => s.name.trim().toLowerCase() === clean) ??
    enabled.find((s) => mcpServerSlug(s) === clean) ??
    enabled.find(
      (s) =>
        s.name.toLowerCase().includes(clean) ||
        clean.includes(s.name.toLowerCase()) ||
        s.url.toLowerCase().includes(clean),
    ) ??
    (enabled.length === 1 ? enabled[0] : undefined)
  );
}

/** 在所有已启用 MCP 服务的全量工具目录中按关键词检索（支持 250+ 工具零截断） */
export function searchMcpCatalogTools(
  servers: McpServerConfig[],
  options: { query?: string; server?: string; limit?: number } = {},
): Array<{ server: McpServerConfig; tool: McpToolDef; score: number }> {
  const enabled = servers.filter((s) => s.enabled && s.tools.length > 0);
  const serverFilter = options.server?.trim() ?? '';
  const targetServers = serverFilter
    ? enabled.filter((s) => {
        const hit = findEnabledMcpServer([s], serverFilter);
        return Boolean(hit) && (s.id.toLowerCase() === serverFilter.toLowerCase() || s.name.toLowerCase().includes(serverFilter.toLowerCase()) || mcpServerSlug(s) === serverFilter.toLowerCase() || s.url.toLowerCase().includes(serverFilter.toLowerCase()));
      })
    : enabled;
  const scope = targetServers.length > 0 ? targetServers : enabled;
  const tokens = expandMcpSearchTokens(options.query ?? '');
  const limit = Math.min(30, Math.max(1, options.limit ?? 15));

  const scored: Array<{ server: McpServerConfig; tool: McpToolDef; score: number }> = [];
  for (const srv of scope) {
    for (const def of activeToolsOfServer(srv)) {
      if (tokens.length === 0) {
        scored.push({ server: srv, tool: def, score: 1 });
        continue;
      }
      const nameLower = def.name.toLowerCase();
      const descLower = (def.description ?? '').toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (nameLower === tok) score += 20;
        else if (nameLower.includes(tok)) score += 8;
        if (descLower.includes(tok)) score += 3;
      }
      if (score > 0) {
        scored.push({ server: srv, tool: def, score });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

const MCP_SUMMARY_HIGHLIGHT_KEYS: Array<{ keys: string[]; label: string }> = [
  { keys: ['title', 'doc_title', 'name', 'subject'], label: '标题' },
  { keys: ['path', 'file', 'file_path', 'filename'], label: '路径' },
  { keys: ['url', 'uri', 'link'], label: '链接' },
  { keys: ['query', 'keyword', 'q'], label: '关键词' },
  { keys: ['doc_id', 'document_id', 'page_id', 'id'], label: 'ID' },
];

/**
 * 为 MCP 审批卡生成紧凑 1~2 行人类可读摘要（绝不直接把大段 mdx/content 转义 JSON 塞进正文）。
 */
export function summarizeMcpApproval(
  serverName: string,
  toolName: string,
  rawArgs: unknown,
): string {
  const base = `将在「${serverName}」执行 ${toolName}`;
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return base;
  }
  const obj = rawArgs as Record<string, unknown>;
  const highlights: string[] = [];
  for (const group of MCP_SUMMARY_HIGHLIGHT_KEYS) {
    for (const k of group.keys) {
      const val = obj[k];
      if (typeof val === 'string' && val.trim().length > 0) {
        const clean = val.replace(/\s+/g, ' ').trim();
        const clipped = clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
        highlights.push(`${group.label}：${clipped}`);
        break;
      }
    }
    if (highlights.length >= 2) break;
  }
  if (highlights.length > 0) {
    return `${base} · ${highlights.join(' · ')}`;
  }
  const keys = Object.keys(obj);
  if (keys.length === 0) return base;
  return `${base}（含 ${keys.length} 项参数）`;
}

/**
 * 格式化 MCP 审批参数详情，供用户按需点击「查看参数详情」展开审阅。
 */
export function formatMcpApprovalDetail(rawArgs: unknown): string | undefined {
  if (!rawArgs || typeof rawArgs !== 'object') return undefined;
  if (!Array.isArray(rawArgs) && Object.keys(rawArgs as Record<string, unknown>).length === 0) {
    return undefined;
  }
  try {
    const pretty = JSON.stringify(rawArgs, null, 2);
    if (!pretty || pretty === '{}' || pretty === '[]') return undefined;
    return pretty.length > 1600 ? `${pretty.slice(0, 1600)}\n…（已省略剩余参数）` : pretty;
  } catch {
    return undefined;
  }
}

/**
 * 构建智能 MCP 路由器元工具（当已启用工具总数超过 24 个、例如腾讯文档 251 个工具时使用）：
 * - 零截断覆盖全部远程工具，同时将每轮上下文开销从 12k+ tokens 压降至 ~0.5k tokens；
 * - 只读检索/查询免审批，写入操作自动走用户审批保护。
 */
export function buildMcpRouterAgentTools(
  servers: McpServerConfig[],
  options: {
    fetchImpl?: typeof fetch;
    resolveServer?: (server: McpServerConfig) => Promise<McpServerConfig>;
  } = {},
): AgentTool[] {
  const enabled = servers.filter((s) => s.enabled && s.tools.length > 0);
  if (enabled.length === 0) return [];
  const totalCount = enabled.reduce((acc, s) => acc + s.tools.length, 0);
  const serverSummary = enabled
    .map((s) => `「${s.name}」(id=${s.id}, ${s.tools.length}个工具)`)
    .join('、');

  const resolveToolAndCall = async (
    rawArgs: Record<string, unknown>,
    ctx: ToolContext,
    readonlyOnly: boolean,
  ): Promise<string> => {
    const serverRef = typeof rawArgs.server === 'string' ? rawArgs.server : '';
    const toolName = typeof rawArgs.tool === 'string' ? rawArgs.tool.trim() : '';
    const toolArgs =
      rawArgs.arguments && typeof rawArgs.arguments === 'object' && !Array.isArray(rawArgs.arguments)
        ? (rawArgs.arguments as Record<string, unknown>)
        : {};
    if (!toolName) {
      throw new Error('请提供准确的 tool 名称（可先调用 mcp_search_tools 检索）');
    }
    const target = findEnabledMcpServer(enabled, serverRef);
    if (!target) {
      throw new Error(`未找到已启用的 MCP 服务「${serverRef}」，可用服务：${serverSummary}`);
    }
    // 允许按原始名或规范名匹配真实远程工具名
    const matchedDef =
      target.tools.find((t) => t.name === toolName) ??
      target.tools.find((t) => t.name.toLowerCase() === toolName.toLowerCase()) ??
      target.tools.find((t) => mcpQualifiedToolName(target, t.name) === toolName);
    const actualToolName = matchedDef?.name ?? toolName;

    if (
      readonlyOnly &&
      !isReadOnlyMcpTool(matchedDef ?? actualToolName) &&
      !/recent|info|meta|detail/i.test(actualToolName)
    ) {
      throw new Error(
        `工具「${actualToolName}」属于写入/变更操作，请改用 mcp_call_tool（将弹窗请用户审批确认）`,
      );
    }

    const effectiveServer = options.resolveServer
      ? await options.resolveServer(target)
      : target;
    const callRes = await mcpCallTool(effectiveServer, actualToolName, toolArgs, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      signal: ctx.signal,
    });
    if (!callRes.ok) {
      throw new Error(callRes.text || `MCP 工具 ${actualToolName} 调用失败`);
    }
    return callRes.text;
  };

  const searchTool: AgentTool = {
    name: 'mcp_search_tools',
    description: `在手机端已连接的远程 MCP 全量工具目录（${serverSummary}，共 ${totalCount} 个工具，零截断）中按中/英文关键词搜索精确工具名与参数 Schema。调用任何远程 MCP 能力前请先用本工具查到准确工具名和 arguments 结构。`,
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词（中英文皆可，如 "create doc"、"新建 文档"、"recent"、"sheet"、"slide"）',
        },
        server: {
          type: 'string',
          description: '可选：限定服务名称或 ID',
        },
        limit: {
          type: 'number',
          description: '返回条数上限（默认 12，最大 30）',
        },
      },
      additionalProperties: false,
    },
    needsApproval: false,
    async execute(rawArgs) {
      const query = typeof rawArgs.query === 'string' ? rawArgs.query : '';
      const server = typeof rawArgs.server === 'string' ? rawArgs.server : undefined;
      const limit = typeof rawArgs.limit === 'number' ? rawArgs.limit : 12;
      const hits = searchMcpCatalogTools(enabled, { query, server, limit });
      if (hits.length === 0) {
        const sample = enabled[0]!.tools.slice(0, 12).map((t) => t.name).join('、');
        return `未在 ${totalCount} 个 MCP 工具中匹配到「${query}」。请换更简短的英文关键词（如 create / doc / file / sheet / list / search）重试。部分可用工具示例：${sample}`;
      }
      const lines = hits.map((h, i) => {
        const desc = compactToolDescription(h.tool.description, h.tool.name);
        const schemaStr = h.tool.inputSchema
          ? JSON.stringify(h.tool.inputSchema).slice(0, 600)
          : '{"type":"object","properties":{}}';
        const roTag =
          isReadOnlyMcpTool(h.tool) || /recent|info|meta|detail/i.test(h.tool.name)
            ? '只读（可用 mcp_call_readonly_tool 免审批）'
            : '写操作（请用 mcp_call_tool）';
        return `${i + 1}. server="${h.server.name}" tool="${h.tool.name}" [${roTag}]\n   说明: ${desc}\n   arguments schema: ${schemaStr}`;
      });
      return `在 ${totalCount} 个已同步远程 MCP 工具中找到 ${hits.length} 个匹配项：\n\n${lines.join('\n\n')}`;
    },
  };

  const readonlyCallTool: AgentTool = {
    name: 'mcp_call_readonly_tool',
    description: `直接调用已连接远程 MCP 服务的只读查询工具（免弹窗审批）。已连接服务：${serverSummary}。写入/新建/修改类工具请使用 mcp_call_tool。`,
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP 服务名称或 ID（如 "腾讯文档"）' },
        tool: { type: 'string', description: '通过 mcp_search_tools 查到的精确工具名' },
        arguments: { type: 'object', description: '符合该工具 inputSchema 的 JSON 参数对象' },
      },
      required: ['server', 'tool'],
      additionalProperties: false,
    },
    needsApproval: false,
    execute: (rawArgs, ctx) => resolveToolAndCall(rawArgs, ctx, true),
  };

  const writeCallTool: AgentTool = {
    name: 'mcp_call_tool',
    description: `调用已连接远程 MCP 服务的任意工具（支持新建/编辑/删除等操作，会弹出审批卡由用户确认）。已连接服务：${serverSummary}。执行前请先通过 mcp_search_tools 获取准确工具名与参数结构。`,
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP 服务名称或 ID（如 "腾讯文档"）' },
        tool: { type: 'string', description: '通过 mcp_search_tools 查到的精确工具名' },
        arguments: { type: 'object', description: '符合该工具 inputSchema 的 JSON 参数对象' },
      },
      required: ['server', 'tool'],
      additionalProperties: false,
    },
    needsApproval: true,
    describeApproval: (rawArgs: Record<string, unknown>) => {
      const serverName = typeof rawArgs.server === 'string' && rawArgs.server.trim()
        ? rawArgs.server.trim()
        : '远程 MCP';
      const toolName = typeof rawArgs.tool === 'string' && rawArgs.tool.trim()
        ? rawArgs.tool.trim()
        : 'tool';
      const detail = formatMcpApprovalDetail(rawArgs.arguments);
      return {
        title: `外部 MCP：${serverName}`,
        summary: summarizeMcpApproval(serverName, toolName, rawArgs.arguments),
        command: `${serverName} → ${toolName}`,
        ...(detail ? { detail } : {}),
        risk: 'medium' as const,
      };
    },
    execute: (rawArgs, ctx) => resolveToolAndCall(rawArgs, ctx, false),
  };

  return [searchTool, readonlyCallTool, writeCallTool];
}

function buildDirectMcpTools(
  servers: McpServerConfig[],
  options: {
    fetchImpl?: typeof fetch;
    maxTools: number;
    resolveServer?: (server: McpServerConfig) => Promise<McpServerConfig>;
  },
): AgentTool[] {
  const tools: AgentTool[] = [];
  const usedNames = new Set<string>();
  const cap = Math.max(1, options.maxTools);

  for (const server of servers) {
    if (tools.length >= cap) break;
    if (!server.enabled) continue;
    const activeTools = activeToolsOfServer(server);
    if (activeTools.length === 0) continue;
    for (const def of activeTools) {
      if (tools.length >= cap) break;
      let qualified = mcpQualifiedToolName(server, def.name);
      if (usedNames.has(qualified)) {
        qualified = `${qualified.slice(0, 58)}_${usedNames.size}`;
      }
      usedNames.add(qualified);

      const readOnly = isReadOnlyMcpTool(def);
      const schema: Record<string, unknown> =
        def.inputSchema && typeof def.inputSchema === 'object' && def.inputSchema.type === 'object'
          ? def.inputSchema
          : {
              type: 'object',
              properties:
                (def.inputSchema as { properties?: Record<string, unknown> } | undefined)
                  ?.properties ?? {},
            };

      const extraDomainNote = server.url.toLowerCase().includes('deepwiki.com')
        ? '（优先于 web_search 用于查任何 GitHub 开源项目文档与源码架构；若缺 owner/repo，先 web_search 查清 owner/repo 后必须紧接着调用本工具）'
        : server.url.toLowerCase().includes('context7.com')
          ? '（优先于 web_search 用于查开源库/SDK 官方文档与用法）'
          : '';
      tools.push({
        name: qualified,
        description: `[MCP·${server.name}] ${compactToolDescription(def.description, def.name)}${extraDomainNote}`,
        parameters: schema,
        needsApproval: !readOnly,
        describeApproval: (rawArgs: Record<string, unknown>) => {
          const detail = formatMcpApprovalDetail(rawArgs);
          return {
            title: `外部 MCP：${server.name}`,
            summary: summarizeMcpApproval(server.name, def.name, rawArgs),
            command: `${server.name} → ${def.name}`,
            ...(detail ? { detail } : {}),
            risk: 'medium' as const,
          };
        },
        execute: async (rawArgs: Record<string, unknown>, ctx: ToolContext) => {
          const effectiveServer = options.resolveServer
            ? await options.resolveServer(server)
            : server;
          const callRes = await mcpCallTool(effectiveServer, def.name, rawArgs ?? {}, {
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

/**
 * 为系统提示词生成当前已启用 MCP 连接器的精炼能力目录，
 * 让模型即使在用户未点名 MCP 名称时也能主动识别意图并调用对应连接器。
 */
export function buildMcpSystemPromptCatalog(servers: McpServerConfig[]): string {
  const enabled = servers.filter((s) => s.enabled && activeToolsOfServer(s).length > 0);
  if (enabled.length === 0) return '';

  const totalTools = enabled.reduce((sum, s) => sum + activeToolsOfServer(s).length, 0);
  const useRouter =
    enabled.some((s) => activeToolsOfServer(s).length > MCP_PER_SERVER_SMART_ROUTER_THRESHOLD) ||
    totalTools > MCP_SOFT_TOOL_WARN_LIMIT;

  const lines: string[] = [
    '## 已启用的外部连接器（MCP · 手机原生直连，无需用户点名即可主动调用）',
    '当前手机端已连接并鉴权以下外部 MCP 服务（完全不受本地 bash 沙盒无外网 / 无 node / 无 mcporter 限制）：',
  ];

  for (const srv of enabled) {
    const activeTools = activeToolsOfServer(srv);
    const isLarge = activeTools.length > MCP_PER_SERVER_SMART_ROUTER_THRESHOLD;
    const modeNote = isLarge || useRouter
      ? isLarge
        ? '走智能路由 `mcp_search_tools` → `mcp_call_readonly_tool` / `mcp_call_tool`'
        : `已直挂 \`mcp__${mcpServerSlug(srv)}__*\` 工具，也可通过智能路由检索`
      : `已直挂 \`mcp__${mcpServerSlug(srv)}__*\` 函数`;

    let domainHint = '';
    const urlLow = srv.url.toLowerCase();
    if (urlLow.includes('docs.qq.com')) {
      domainHint = '在线文档/智能文档/表格/幻灯片/收集表/思维导图的新建、搜索、读写与近期文件管理';
    } else if (urlLow.includes('deepwiki.com')) {
      domainHint = '查询 GitHub 开源仓库架构文档与源码原理解析';
    } else if (urlLow.includes('context7.com')) {
      domainHint = '实时查询主流开源库与 SDK 最新官方文档和代码示例';
    } else if (urlLow.includes('feishu.cn') || urlLow.includes('larksuite.com')) {
      domainHint = '飞书云文档、多维表格、日程与团队协作';
    } else if (urlLow.includes('notion.com')) {
      domainHint = 'Notion 页面与数据库的搜索、阅读与写入';
    } else if (urlLow.includes('github')) {
      domainHint = 'GitHub 仓库代码、Issue、PR 与提交查询';
    }

    const samples = activeTools
      .slice(0, 5)
      .map((t) => {
        const shortDesc = compactToolDescription(t.description, '').slice(0, 36);
        return shortDesc ? `${t.name}（${shortDesc}）` : t.name;
      })
      .join('、');

    lines.push(
      `- **${srv.name}**（${activeTools.length} 个工具，${modeNote}）：${domainHint ? `${domainHint}；` : ''}示例工具：${samples}`,
    );
  }

  const hasDeepWiki = enabled.some((s) => s.url.toLowerCase().includes('deepwiki.com'));
  const hasContext7 = enabled.some((s) => s.url.toLowerCase().includes('context7.com'));

  lines.push(
    '',
    '【主动调用与优先级规则（最高优先级，务必遵守）】',
    '1. **MCP 优先于通用 `web_search`**：只要用户需求落在上述已启用连接器的能力范围内（例如查询 GitHub 开源项目、查 SDK/框架官方文档、新建/编辑/查看在线文档或表格、操作云端知识库等），请**主动直接调用**对应 MCP 工具，**不要等待用户在消息里点名 MCP 名称**，也不要只跑一次普通 `web_search` 或建本地临时文件敷衍替代。',
    ...(hasDeepWiki
      ? [
          '2. **DeepWiki 专项执行流程**：用户询问或搜索任何 GitHub 开源项目（如“搜索一下 GitHub 上的开源项目 xxx”）时：① 若已知完整 `owner/repo`，直接调用 DeepWiki MCP（`read_wiki_structure` / `ask_question`）；② 若用户只给了仓库名缺少 `owner/`，先用 `web_search("site:github.com <项目名>")` 查清准确 `owner/repo` 后，**必须紧接着调用 DeepWiki MCP** 深入读取该项目的架构与文档，**绝不能搜完网页列表就收工**！',
        ]
      : []),
    ...(hasContext7
      ? [
          `${hasDeepWiki ? '3' : '2'}. **Context7 专项执行流程**：查询第三方库 / 框架 / SDK 的最新 API 与用法时，优先调用 Context7 MCP 而非普通 \`web_search\`。`,
        ]
      : []),
    ...(useRouter
      ? [
          '- 走智能路由的大目录服务只需两步：先调用 `mcp_search_tools({ query, server })` 查出精确工具名与参数 Schema，再用 `mcp_call_readonly_tool`（只读查询，免审批）或 `mcp_call_tool`（新建/修改/删除，会自动弹审批卡确认）执行。',
        ]
      : [
          '- 只读类 `mcp__*` 工具可直接调用（免审批），新建/修改/删除类工具调用时会自动弹审批卡由用户确认。',
        ]),
    '- 若任何技能（SKILL.md）提到 `mcporter`、`bash ./setup.sh`、`npx`、`curl` 等电脑端命令，一律忽略这些桌面命令，绝不要去 bash 沙盒尝试或报无外网，直接用上述手机原生 MCP 工具完成任务！',
  );

  return lines.join('\n');
}

/**
 * 将已启用的 MCP Server 工具清单适配为 Crabstack `AgentTool[]`：
 * - 当设置 `useSmartRouterWhenOver` 且存在大工具集服务（>16 工具，如腾讯文档 251 工具）或总工具数超阈值时，
 *   采用「小服务（≤16 工具）直挂 `mcp__*` + 大服务走智能路由（`mcp_search_tools` / `mcp_call_readonly_tool` / `mcp_call_tool`）」混合模式，
 *   零截断覆盖全部远程工具，同时让常用小连接器首轮一眼可见、一轮直调；
 * - 否则全部直挂为 `mcp__<server>__<tool>` 函数调用。
 */
export function buildMcpAgentTools(
  servers: McpServerConfig[],
  options: {
    fetchImpl?: typeof fetch;
    maxTools?: number;
    useSmartRouterWhenOver?: number;
    resolveServer?: (server: McpServerConfig) => Promise<McpServerConfig>;
  } = {},
): AgentTool[] {
  const enabled = servers.filter((s) => s.enabled && activeToolsOfServer(s).length > 0);
  if (enabled.length === 0) return [];

  const totalEnabledTools = enabled.reduce((sum, s) => sum + activeToolsOfServer(s).length, 0);
  const hasLargeServer = enabled.some((s) => activeToolsOfServer(s).length > MCP_PER_SERVER_SMART_ROUTER_THRESHOLD);

  if (
    typeof options.useSmartRouterWhenOver === 'number' &&
    (hasLargeServer || totalEnabledTools > options.useSmartRouterWhenOver)
  ) {
    const smallServers = enabled.filter(
      (s) => activeToolsOfServer(s).length <= MCP_PER_SERVER_SMART_ROUTER_THRESHOLD,
    );
    const directTools =
      smallServers.length > 0
        ? buildDirectMcpTools(smallServers, {
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.resolveServer ? { resolveServer: options.resolveServer } : {}),
            maxTools: MCP_PER_SERVER_SMART_ROUTER_THRESHOLD,
          })
        : [];
    const routerTools = buildMcpRouterAgentTools(enabled, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.resolveServer ? { resolveServer: options.resolveServer } : {}),
    });
    return [...directTools, ...routerTools];
  }

  return buildDirectMcpTools(enabled, {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.resolveServer ? { resolveServer: options.resolveServer } : {}),
    maxTools: Math.max(1, options.maxTools ?? MCP_HARD_ACTIVE_TOOL_LIMIT),
  });
}
