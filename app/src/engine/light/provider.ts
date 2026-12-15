/**
 * OpenAI 兼容的流式客户端（chat/completions + SSE）。
 *
 * 选它是因为手机端不需要 SDK：DeepSeek 官方、OpenRouter、Ollama、vLLM
 * 都是这个形状。流式解析自己做，原因见 `transport.*.ts`（RN 的 fetch 不流）。
 *
 * 支持：
 *  - `content` 增量 → onText
 *  - `reasoning_content` / `reasoning` 增量（DeepSeek reasoner、OpenRouter）→ onThinking
 *  - `tool_calls` 按 index 拼装（OpenAI 的流式工具调用是分片的）
 *  - usage（stream_options.include_usage）
 */
import type { AgentTool, ChatMessage, LightModelConfig, ToolCall } from './types';
import { postSse } from './transport';
import { LIGHT_ERROR_HINTS, LightRequestError, classifyStatus } from '../../lib/errors';
import {
  backgroundSafeSleep,
  isAppBackgrounded,
  isBackgroundDaemonMode,
  waitForForeground,
  wasBackgroundedSince,
} from '../../lib/backgroundRecovery';
import type { TokenUsage } from '../../protocol';
import { normalizeOpenAiUsage } from '../../lib/usageMetrics';
import {
  supportsDeepSeekBuiltinWebTools,
  supportsDeepSeekTitle,
} from './deepseekCaps';

export interface DeepSeekUrlCitation {
  url: string;
  title?: string;
  startIndex?: number;
  endIndex?: number;
}

export interface DeepSeekServerToolCall {
  id: string;
  type: string;
  kind?: string;
  status?: string;
  action?: {
    type?: string;
    queries?: string[];
    url?: string;
  };
  sources?: Array<{ url?: string; title?: string; site_name?: string; snippet?: string }>;
  page?: { url?: string; title?: string };
}

export interface DeepSeekServerToolGroup {
  index: number;
  reasoningContent?: string;
  calls: DeepSeekServerToolCall[];
}

export interface StreamHandlers {
  onText?(delta: string): void;
  onThinking?(delta: string): void;
  /** 收到第一个非空工具调用分片时回调（TTFT 用；不参与拼装） */
  onToolCallDelta?(): void;
  /** DeepSeek 原生会话标题生成结果 */
  onTitle?(title: string): void;
  /** DeepSeek 原生服务端联网工具状态与来源 */
  onServerToolCalls?(groups: DeepSeekServerToolGroup[]): void;
  /** DeepSeek 原生 URL 引用注解 */
  onAnnotations?(citations: DeepSeekUrlCitation[]): void;
}

export interface StreamOptions {
  messages: ChatMessage[];
  tools?: AgentTool[];
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  /** 是否要 stream_options.include_usage，默认要 */
  includeUsage?: boolean;
  /** 空闲超时毫秒；默认 45s */
  idleTimeoutMs?: number;
  /** DeepSeek 首轮自动生成标题（仅 DeepSeek 端点生效） */
  generateTitle?: boolean;
  /** 启用 DeepSeek 内置联网搜索与链接阅读（deepseek_web_search / deepseek_read_url） */
  useDeepSeekWebTools?: boolean;
}

export interface StreamResult {
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
  finishReason?: string;
  usage?: TokenUsage;
  title?: string;
  annotations?: DeepSeekUrlCitation[];
  serverToolGroups?: DeepSeekServerToolGroup[];
}

export function completionsUrl(baseURL: string): string {
  const trimmed = baseURL.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function toolSchemas(tools: AgentTool[]): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** 从错误响应里取一句人话：优先 JSON 的 error.message / message，非 JSON 原样截断 */
function errorBodyDetail(body?: string): string {
  const raw = (body ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const nested =
      parsed.error && typeof parsed.error === 'object' ? parsed.error.message : undefined;
    const message =
      typeof nested === 'string'
        ? nested
        : typeof parsed.message === 'string'
          ? parsed.message
          : typeof parsed.error === 'string'
            ? parsed.error
            : '';
    if (message.trim()) return message.trim().replace(/\s+/g, ' ').slice(0, 300);
  } catch {
    // 不是 JSON：按纯文本处理
  }
  return raw.replace(/\s+/g, ' ').slice(0, 300);
}

export function describeHttpError(status: number, statusText: string, body?: string): string {
  const detail = errorBodyDetail(body);
  const suffix = detail ? `：${detail}` : '';
  switch (status) {
    case 401:
    case 403:
      return `登录或 API Key 无效/已过期（${status}）${suffix}`;
    case 404:
      return `接口或模型不存在（404）。检查 Base URL 是否要带 /v1，模型名是否写错${suffix}`;
    case 429:
      return `请求太频繁或额度不足（429）${suffix}`;
    default:
      if (status >= 500) return `模型服务异常（${status} ${statusText}）${suffix}`;
      if (status === 0) return `连不上模型服务（网络或 Base URL 不对）${suffix}`;
      return `模型调用失败（${status} ${statusText}）${suffix}`;
  }
}

interface PartialToolCall {
  id: string;
  name: string;
  args: string;
}

/** ChatMessage 是内部历史形状；带图片或 DeepSeek Files API file_id 时转成 content parts */
function wireMessage(message: ChatMessage): Record<string, unknown> {
  const { images, imageFiles: _imageFiles, remoteFiles, ...rest } = message;
  const hasImages = Boolean(images && images.length > 0);
  const hasRemoteFiles = Boolean(remoteFiles && remoteFiles.length > 0);
  if (!hasImages && !hasRemoteFiles) {
    return rest;
  }
  const content: Array<Record<string, unknown>> = [];
  if (hasRemoteFiles && remoteFiles) {
    for (const file of remoteFiles) {
      content.push({ type: 'file', file_id: file.fileId });
    }
  }
  if (message.content?.trim()) content.push({ type: 'text', text: message.content });
  if (hasImages && images) {
    for (const url of images) content.push({ type: 'image_url', image_url: { url } });
  }
  return { ...rest, content };
}

function parseAnnotations(raw: unknown): DeepSeekUrlCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: DeepSeekUrlCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as { type?: unknown; url_citation?: { url?: unknown; title?: unknown; start_index?: unknown; end_index?: unknown } };
    if (obj.type !== 'url_citation' || !obj.url_citation) continue;
    const url = typeof obj.url_citation.url === 'string' ? obj.url_citation.url.trim() : '';
    if (!url) continue;
    out.push({
      url,
      ...(typeof obj.url_citation.title === 'string' && obj.url_citation.title.trim()
        ? { title: obj.url_citation.title.trim() }
        : {}),
      ...(typeof obj.url_citation.start_index === 'number' ? { startIndex: obj.url_citation.start_index } : {}),
      ...(typeof obj.url_citation.end_index === 'number' ? { endIndex: obj.url_citation.end_index } : {}),
    });
  }
  return out;
}

function parseServerToolGroups(raw: unknown): DeepSeekServerToolGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: DeepSeekServerToolGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as {
      index?: unknown;
      reasoning_content?: unknown;
      calls?: unknown[];
    };
    const calls: DeepSeekServerToolCall[] = [];
    if (Array.isArray(row.calls)) {
      for (const c of row.calls) {
        if (!c || typeof c !== 'object') continue;
        const call = c as {
          id?: unknown;
          type?: unknown;
          kind?: unknown;
          status?: unknown;
          action?: { type?: unknown; queries?: unknown; url?: unknown };
          sources?: unknown[];
          page?: { url?: unknown; title?: unknown };
        };
        const id = typeof call.id === 'string' ? call.id : '';
        const type = typeof call.type === 'string' ? call.type : '';
        if (!id || !type) continue;
        calls.push({
          id,
          type,
          ...(typeof call.kind === 'string' ? { kind: call.kind } : {}),
          ...(typeof call.status === 'string' ? { status: call.status } : {}),
          ...(call.action && typeof call.action === 'object'
            ? {
                action: {
                  ...(typeof call.action.type === 'string' ? { type: call.action.type } : {}),
                  ...(Array.isArray(call.action.queries)
                    ? { queries: call.action.queries.filter((q): q is string => typeof q === 'string') }
                    : {}),
                  ...(typeof call.action.url === 'string' ? { url: call.action.url } : {}),
                },
              }
            : {}),
          ...(Array.isArray(call.sources)
            ? {
                sources: call.sources
                  .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
                  .map((s) => ({
                    ...(typeof s.url === 'string' ? { url: s.url } : {}),
                    ...(typeof s.title === 'string' ? { title: s.title } : {}),
                    ...(typeof s.site_name === 'string' ? { site_name: s.site_name } : {}),
                    ...(typeof s.snippet === 'string' ? { snippet: s.snippet } : {}),
                  })),
              }
            : {}),
          ...(call.page && typeof call.page === 'object'
            ? {
                page: {
                  ...(typeof call.page.url === 'string' ? { url: call.page.url } : {}),
                  ...(typeof call.page.title === 'string' ? { title: call.page.title } : {}),
                },
              }
            : {}),
        });
      }
    }
    groups.push({
      index: typeof row.index === 'number' ? row.index : groups.length,
      ...(typeof row.reasoning_content === 'string' ? { reasoningContent: row.reasoning_content } : {}),
      calls,
    });
  }
  return groups;
}

export async function streamChat(
  config: LightModelConfig,
  options: StreamOptions,
  handlers: StreamHandlers = {},
): Promise<StreamResult> {
  if (!config.baseURL.trim()) throw new Error('没有配置 Base URL');
  if (!config.model.trim()) throw new Error('没有配置模型名');

  const body: Record<string, unknown> = {
    model: config.model,
    messages: options.messages.map(wireMessage),
    stream: true,
  };
  const wiredTools: Array<Record<string, unknown>> = [];
  if (options.useDeepSeekWebTools && supportsDeepSeekBuiltinWebTools(config)) {
    wiredTools.push(
      { type: 'deepseek_web_search', name: 'deepseek_web_search' },
      { type: 'deepseek_read_url', name: 'deepseek_read_url' },
    );
  }
  if (options.tools && options.tools.length > 0) {
    wiredTools.push(...toolSchemas(options.tools));
  }
  if (wiredTools.length > 0) {
    body.tools = wiredTools;
    body.tool_choice = 'auto';
  }
  if (options.generateTitle && supportsDeepSeekTitle(config)) {
    body.title = { enabled: true };
  }
  if (typeof options.temperature === 'number') body.temperature = options.temperature;
  if (typeof options.maxTokens === 'number') body.max_tokens = options.maxTokens;
  // 只有用户在轻引擎里明确选过有效思考档位才发，避免把 'off'/'none' 或未知字段发给 DeepSeek/第三方渠道触发 400
  const effort = config.reasoningEffort?.trim().toLowerCase();
  if (effort && effort !== 'off' && effort !== 'none') {
    body.reasoning_effort = config.reasoningEffort;
  }
  if (options.includeUsage !== false) body.stream_options = { include_usage: true };

  let text = '';
  let thinking = '';
  let finishReason: string | undefined;
  let usage: StreamResult['usage'];
  let title: string | undefined;
  let annotations: DeepSeekUrlCitation[] = [];
  let serverToolGroups: DeepSeekServerToolGroup[] = [];
  const partials = new Map<number, PartialToolCall>();
  let toolCallSeen = false;

  let buffer = '';

  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') return;
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }

    if (json.usage && typeof json.usage === 'object') {
      const normalized = normalizeOpenAiUsage(json.usage);
      if (normalized) usage = normalized;
    }

    const choices = Array.isArray(json.choices) ? json.choices : [];
    const choice = choices[0] as
      | {
          delta?: Record<string, unknown>;
          finish_reason?: string;
        }
      | undefined;
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta ?? {};
    const content = delta.content;
    if (typeof content === 'string' && content.length > 0) {
      text += content;
      handlers.onText?.(content);
    }
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      thinking += reasoning;
      handlers.onThinking?.(reasoning);
    }

    if (typeof delta.title === 'string' && delta.title.trim()) {
      title = delta.title.trim();
      handlers.onTitle?.(title);
    }

    if (delta.server_tool_calls) {
      const groups = parseServerToolGroups(delta.server_tool_calls);
      if (groups.length > 0) {
        serverToolGroups = groups;
        if (!toolCallSeen) {
          toolCallSeen = true;
          handlers.onToolCallDelta?.();
        }
        handlers.onServerToolCalls?.(groups);
      }
    }

    if (delta.annotations) {
      const parsedCitations = parseAnnotations(delta.annotations);
      if (parsedCitations.length > 0) {
        annotations = parsedCitations;
        handlers.onAnnotations?.(parsedCitations);
      }
    }

    const toolCalls = delta.tool_calls;
    if (Array.isArray(toolCalls)) {
      for (const raw of toolCalls as Array<Record<string, unknown>>) {
        const index = typeof raw.index === 'number' ? raw.index : 0;
        const current = partials.get(index) ?? { id: '', name: '', args: '' };
        if (typeof raw.id === 'string' && raw.id) current.id = raw.id;
        const fn = raw.function as { name?: unknown; arguments?: unknown } | undefined;
        if (fn) {
          if (typeof fn.name === 'string' && fn.name) current.name = fn.name;
          if (typeof fn.arguments === 'string' && fn.arguments) current.args += fn.arguments;
        }
        partials.set(index, current);
        // 第一个非空工具分片也算首包，ttft 不能只统计正文
        const nonEmpty =
          (typeof raw.id === 'string' && raw.id.length > 0) ||
          (typeof fn?.name === 'string' && fn.name.length > 0) ||
          (typeof fn?.arguments === 'string' && fn.arguments.length > 0);
        if (nonEmpty && !toolCallSeen) {
          toolCallSeen = true;
          handlers.onToolCallDelta?.();
        }
      }
    }
  };

  const onData = (chunk: string): void => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      handleLine(line);
      newline = buffer.indexOf('\n');
    }
  };

  const runSse = () =>
    postSse({
      url: completionsUrl(config.baseURL),
      headers: {
        'Content-Type': 'application/json',
        ...(config.authToken
          ? { 'x-dsh-auth-token': config.authToken }
          : config.apiKey
            ? { Authorization: `Bearer ${config.apiKey}` }
            : {}),
      },
      body: JSON.stringify(body),
      onData,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.idleTimeoutMs ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
    });

  const requestStartedAt = Date.now();
  let http: Awaited<ReturnType<typeof runSse>> | undefined;
  try {
    http = await runSse();
  } catch (error) {
    if (
      error instanceof LightRequestError &&
      (error.kind === 'offline' || error.kind === 'timeout') &&
      !text &&
      !thinking &&
      partials.size === 0 &&
      !options.signal?.aborted &&
      (isBackgroundDaemonMode() || isAppBackgrounded() || wasBackgroundedSince(requestStartedAt))
    ) {
      // 优先在后台多次退避重连（独立 Node 守护进程或前台保活服务下直接在后台跑完），仅进程内 RN 模式持续无网才等回前台
      if (isBackgroundDaemonMode() || isAppBackgrounded()) {
        const bgDelays = [1200, 2500, 5000];
        for (const delayMs of bgDelays) {
          if (text || thinking || partials.size > 0) throw error;
          if ((!isBackgroundDaemonMode() && !isAppBackgrounded()) || options.signal?.aborted) break;
          const slept = await backgroundSafeSleep(delayMs, options.signal);
          if (!slept || options.signal?.aborted) throw error;
          try {
            buffer = '';
            http = await runSse();
            break;
          } catch (retryErr) {
            if (options.signal?.aborted || text || thinking || partials.size > 0) throw retryErr;
          }
        }
        if (!http) {
          if (isBackgroundDaemonMode() || text || thinking || partials.size > 0) throw error;
          const resumed = await waitForForeground(options.signal);
          if (!resumed || options.signal?.aborted) throw error;
          await backgroundSafeSleep(500, options.signal);
          if (options.signal?.aborted || text || thinking || partials.size > 0) throw error;
          buffer = '';
          http = await runSse();
        }
      } else {
        const resumed = await waitForForeground(options.signal);
        if (resumed && !options.signal?.aborted) {
          await backgroundSafeSleep(300, options.signal);
          if (options.signal?.aborted) throw error;
          buffer = '';
          http = await runSse();
        } else {
          throw error;
        }
      }
    } else {
      throw error;
    }
  }

  // 兼容不支持 reasoning_effort 参数的第三方 OpenAI 兼容网关：若返回 400 且明确提及该字段则自动剥离重试一次
  if (
    http.status === 400 &&
    body.reasoning_effort !== undefined &&
    /reasoning_effort/i.test(http.errorText ?? '') &&
    !options.signal?.aborted
  ) {
    delete body.reasoning_effort;
    buffer = '';
    http = await runSse();
  }

  if (http.status < 200 || http.status >= 300) {
    if (http.status === 0 && options.signal?.aborted) {
      throw new LightRequestError('canceled', LIGHT_ERROR_HINTS.canceled);
    }
    const kind = classifyStatus(http.status);
    if (kind) {
      throw new LightRequestError(kind, describeHttpError(http.status, http.statusText, http.errorText), http.status);
    }
    throw new LightRequestError('offline', LIGHT_ERROR_HINTS.offline);
  }

  // 收尾：最后一行可能没有换行
  if (buffer.trim().length > 0) handleLine(buffer);
  if (options.signal?.aborted) throw new LightRequestError('canceled', LIGHT_ERROR_HINTS.canceled);
  if (!text && !thinking && partials.size === 0 && serverToolGroups.length === 0) {
    // 常见于 Base URL 指错（返回了 200 但内容是 HTML/空）、或服务端没实现 stream
    throw new LightRequestError('empty', LIGHT_ERROR_HINTS.empty);
  }

  const toolCalls: ToolCall[] = [...partials.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, partial], i) => ({
      id: partial.id || `call_${index}_${i}`,
      type: 'function' as const,
      function: { name: partial.name, arguments: partial.args || '{}' },
    }))
    .filter((call) => call.function.name.length > 0);

  return {
    text,
    thinking,
    toolCalls,
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage } : {}),
    ...(title ? { title } : {}),
    ...(annotations.length > 0 ? { annotations } : {}),
    ...(serverToolGroups.length > 0 ? { serverToolGroups } : {}),
  };
}
