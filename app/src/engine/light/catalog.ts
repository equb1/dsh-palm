/**
 * 轻引擎的模型目录（M2.5）。
 *
 * 两种鉴权都支持：
 *  - 账号模式：复用 dsh 账号 token 调 `GET {baseURL}/models`（`x-dsh-auth-token`）；
 *  - 普通 API Key 渠道：`Authorization: Bearer <key>`（OpenAI 兼容 /models）。
 *
 * 失败不抛给 UI：调用方拿到空数组就回退到「当前模型」或给出人话错误。
 */
import { formatDeepSeekModelDisplayName, isDeepSeekEndpoint } from './deepseekCaps';

export interface CatalogEffort {
  id: string;
  name: string;
  description?: string;
}

export interface CatalogModel {
  id: string;
  name?: string;
  /** 服务商给了 context_length/context_window 就带上，模型面板显示 K 数 */
  contextWindow?: number;
  /** 服务端下发的推理档位（与完整模式对齐） */
  efforts?: CatalogEffort[];
  defaultEffort?: string;
}

/** 发现模型只需要地址和一种鉴权；两者都给时优先 API Key */
export interface CatalogSource {
  baseURL: string;
  apiKey?: string;
  authToken?: string;
}

export function modelsUrl(baseURL: string): string {
  const trimmed = baseURL.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/models')) return trimmed;
  return `${trimmed}/models`;
}

interface ModelsResponse {
  data?: Array<{
    id?: unknown;
    name?: unknown;
    context_length?: unknown;
    context_window?: unknown;
    efforts?: unknown;
    supported_reasoning_efforts?: unknown;
    default_effort?: unknown;
    defaultEffort?: unknown;
    reasoning?: {
      efforts?: unknown;
      defaultEffort?: unknown;
      default_effort?: unknown;
    };
  }>;
}

const EFFORT_LABELS: Record<string, string> = {
  off: 'Off',
  none: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

function parseServerEfforts(raw: unknown): CatalogEffort[] {
  if (!Array.isArray(raw)) return [];
  const out: CatalogEffort[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = item.trim().toLowerCase();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: EFFORT_LABELS[id] ?? item.trim() });
      continue;
    }
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name =
        typeof rec.name === 'string' && rec.name.trim()
          ? rec.name.trim()
          : (EFFORT_LABELS[id.toLowerCase()] ?? id);
      const description =
        typeof rec.description === 'string' && rec.description.trim()
          ? rec.description.trim()
          : undefined;
      out.push({ id, name, ...(description ? { description } : {}) });
    }
  }
  return out;
}

function resolvePreferredDefaultEffort(
  efforts: readonly CatalogEffort[],
  preferred?: string,
): string | undefined {
  if (efforts.length === 0) return undefined;
  const ids = efforts.map((e) => e.id);
  // 与完整模式 directDshTransport.ts 保持一致：支持 low 时默认优先落到 low，兼顾思考深度与响应速度
  if (ids.includes('low')) return 'low';
  if (preferred && ids.includes(preferred)) return preferred;
  return ids[0];
}

/**
 * 为轻核模型解析推理强度档位（完全对齐完整模式 `session/modelCatalog`）：
 * - 服务端显式下发 `reasoning.efforts` / `efforts` 时优先透传；
 * - 否则针对 DeepSeek 官方模型（V4.1-Flash / V4-Pro / Reasoner / Chat）自动补齐与完整模式一致的推理档位，
 *   非 DeepSeek 第三方未知模型不臆造档位。
 */
export function resolveLightModelReasoning(params: {
  modelId: string;
  modelName?: string;
  baseURL?: string;
  serverEfforts?: CatalogEffort[];
  serverDefaultEffort?: string;
}): { efforts?: CatalogEffort[]; defaultEffort?: string } {
  const serverEfforts = params.serverEfforts ?? [];
  if (serverEfforts.length > 0) {
    const defaultEffort = resolvePreferredDefaultEffort(serverEfforts, params.serverDefaultEffort);
    return {
      efforts: serverEfforts,
      ...(defaultEffort ? { defaultEffort } : {}),
    };
  }

  const id = params.modelId.trim();
  const name = (params.modelName ?? '').trim();
  const combined = `${id} ${name}`;
  const deepSeekHost = Boolean(params.baseURL && isDeepSeekEndpoint(params.baseURL));
  const looksDeepSeek = deepSeekHost || /deepseek|v4(?:\.?1)?[-_ ]?(?:flash|pro)/i.test(combined);

  if (!looksDeepSeek) return {};

  if (/flash/i.test(combined)) {
    return {
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
        { id: 'max', name: 'Max' },
      ],
      defaultEffort: 'low',
    };
  }
  if (/v4(?:[-_ ]?pro)?\b/i.test(combined) || /pro/i.test(combined)) {
    return {
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'high',
    };
  }
  if (/reasoner|\br1\b/i.test(combined)) {
    return {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
        { id: 'max', name: 'Max' },
      ],
      defaultEffort: 'high',
    };
  }
  if (/^deepseek[-_]?chat$/i.test(id)) {
    return {
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'off',
    };
  }
  if (deepSeekHost) {
    return {
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
        { id: 'max', name: 'Max' },
      ],
      defaultEffort: 'low',
    };
  }
  return {};
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return undefined;
}

export async function listProviderModels(
  config: CatalogSource,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<CatalogModel[]> {
  const apiKey = config.apiKey?.trim();
  const token = config.authToken?.trim();
  if (!apiKey && !token) return [];
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  else headers['x-dsh-auth-token'] = token as string;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`模型目录超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    const response = await Promise.race([
      fetchImpl(modelsUrl(config.baseURL), { method: 'GET', headers }),
      timeout,
    ]);
    if (!response.ok) return [];
    const payload = (await response.json()) as ModelsResponse;
    const rows = Array.isArray(payload.data) ? payload.data : [];
    const seen = new Set<string>();
    const models: CatalogModel[] = [];
    for (const row of rows) {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const rawName = typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id;
      const name = formatDeepSeekModelDisplayName(id, rawName, config.baseURL);
      const contextWindow = positiveInt(row.context_window ?? row.context_length);
      const efforts = parseServerEfforts(
        row?.reasoning?.efforts ?? row?.efforts ?? row?.supported_reasoning_efforts,
      );
      const rawDefaultEffort =
        row?.reasoning?.defaultEffort ??
        row?.reasoning?.default_effort ??
        row?.defaultEffort ??
        row?.default_effort;
      const defaultEffort =
        typeof rawDefaultEffort === 'string' && rawDefaultEffort.trim()
          ? rawDefaultEffort.trim()
          : undefined;
      models.push({
        id,
        name,
        ...(contextWindow ? { contextWindow } : {}),
        ...(efforts.length > 0 ? { efforts } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
      });
      if (models.length >= 50) break;
    }
    return models;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
