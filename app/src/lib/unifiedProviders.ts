/**
 * 手机端「模型提供商」统一注册表（快速模式 / 本机完整模式共用单一真源）：
 *
 * 解决两个引擎下「模型提供商」数量与列表不一致的问题：
 *  - 内置默认 DeepSeek 渠道（账号登录 / 设置 → API Key）不重复计入第三方模型提供商，与完整模式口径严格一致；
 *  - 在快速模式或本机完整模式任意一侧添加/编辑/删除提供商，均写入统一加密注册表并在双引擎间自动同步；
 *  - 远程电脑宿主（engineKind === 'remote'）独立隔离，不混入手机端列表。
 */
import { isDeepSeekEndpoint } from '../engine/light/deepseekCaps';
import type { LightEngineSetup } from '../engine/light/config';
import type { ProviderModel, ProviderProtocol, ProviderRow } from '../protocol';

export interface UnifiedProviderEntry {
  id: string;
  mode: 'catalog' | 'custom';
  displayName: string;
  baseURL: string;
  api: ProviderProtocol;
  models: ProviderModel[];
  /** 手机侧保存时加密留存，供双向同步到完整模式或切换回快速模式 */
  apiKey?: string;
  configured: boolean;
  updatedAt: number;
}

export interface UnifiedProviderRegistry {
  entries: UnifiedProviderEntry[];
  /** 在快速模式下删除、待同步给完整模式宿主的提供商 id */
  pendingRemovals: string[];
}

export const EMPTY_UNIFIED_PROVIDERS: UnifiedProviderRegistry = {
  entries: [],
  pendingRemovals: [],
};

const STORAGE_KEY = 'dsh-palm.unified.providers.v1';

function normalizeBase(url: string | undefined): string {
  return (url ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

export function normalizeUnifiedProviderRegistry(raw: unknown): UnifiedProviderRegistry {
  if (!raw || typeof raw !== 'object') {
    return { entries: [], pendingRemovals: [] };
  }
  const obj = raw as { entries?: unknown; pendingRemovals?: unknown };
  const entries: UnifiedProviderEntry[] = [];
  const seen = new Set<string>();
  if (Array.isArray(obj.entries)) {
    for (const item of obj.entries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Partial<UnifiedProviderEntry>;
      const id = typeof e.id === 'string' ? e.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const api: ProviderProtocol =
        e.api === 'openai-responses' || e.api === 'anthropic-messages'
          ? e.api
          : 'openai-completions';
      const models: ProviderModel[] = Array.isArray(e.models)
        ? e.models
            .filter((m): m is ProviderModel => Boolean(m && typeof m.id === 'string' && m.id.trim()))
            .map((m) => ({
              id: m.id.trim(),
              ...(typeof m.name === 'string' && m.name.trim() ? { name: m.name.trim() } : {}),
              ...(typeof m.contextWindow === 'number' ? { contextWindow: m.contextWindow } : {}),
              ...(typeof m.maxTokens === 'number' ? { maxTokens: m.maxTokens } : {}),
            }))
        : [];
      entries.push({
        id,
        mode: e.mode === 'catalog' ? 'catalog' : 'custom',
        displayName:
          typeof e.displayName === 'string' && e.displayName.trim() ? e.displayName.trim() : id,
        baseURL: typeof e.baseURL === 'string' ? e.baseURL.trim().replace(/\/+$/, '') : '',
        api,
        models,
        ...(typeof e.apiKey === 'string' && e.apiKey.trim() ? { apiKey: e.apiKey.trim() } : {}),
        configured: Boolean(e.configured ?? (typeof e.apiKey === 'string' && e.apiKey.trim().length > 0)),
        updatedAt: typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) ? e.updatedAt : 0,
      });
    }
  }
  const pendingRemovals = Array.isArray(obj.pendingRemovals)
    ? Array.from(
        new Set(
          obj.pendingRemovals
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim()),
        ),
      )
    : [];
  return { entries, pendingRemovals };
}

export function entryToProviderRow(entry: UnifiedProviderEntry): ProviderRow {
  return {
    id: entry.id,
    displayName: entry.displayName || entry.id,
    api: entry.api,
    baseURL: entry.baseURL,
    models: entry.models,
    configured: entry.configured || Boolean(entry.apiKey?.trim()),
    source: entry.mode,
  };
}

export function upsertUnifiedProvider(
  reg: UnifiedProviderRegistry,
  next: Omit<UnifiedProviderEntry, 'updatedAt'> & { updatedAt?: number },
): UnifiedProviderRegistry {
  const id = next.id.trim();
  if (!id) return reg;
  const existing = reg.entries.find((e) => e.id === id);
  const apiKey = next.apiKey?.trim() || existing?.apiKey?.trim() || undefined;
  const merged: UnifiedProviderEntry = {
    id,
    mode: next.mode,
    displayName: next.displayName.trim() || existing?.displayName || id,
    baseURL: next.baseURL.trim().replace(/\/+$/, '') || existing?.baseURL || '',
    api: next.api,
    models: next.models.length > 0 ? next.models : (existing?.models ?? []),
    ...(apiKey ? { apiKey } : {}),
    configured: next.configured || Boolean(apiKey),
    updatedAt: next.updatedAt ?? Date.now(),
  };
  const entries = existing
    ? reg.entries.map((e) => (e.id === id ? merged : e))
    : [...reg.entries, merged];
  const pendingRemovals = reg.pendingRemovals.filter((removedId) => removedId !== id);
  return { entries, pendingRemovals };
}

export function removeUnifiedProvider(
  reg: UnifiedProviderRegistry,
  id: string,
  queueHostRemoval: boolean,
): UnifiedProviderRegistry {
  const target = id.trim();
  if (!target) return reg;
  const entries = reg.entries.filter((e) => e.id !== target);
  const pendingRemovals = queueHostRemoval
    ? Array.from(new Set([...reg.pendingRemovals, target]))
    : reg.pendingRemovals.filter((r) => r !== target);
  return { entries, pendingRemovals };
}

/**
 * 将本机完整模式宿主返回的 providers.list 合并进统一注册表：
 *  - 宿主上已有但手机本地尚无记录的提供商（例如升级前在完整模式下添加的）会自动镜像进来，
 *    保证切到快速模式后显示数量与列表完全一致；
 *  - 手机本地已保存但尚未推送到完整宿主的提供商保持保留，不丢失。
 */
export function mergeHostProvidersIntoRegistry(
  reg: UnifiedProviderRegistry,
  hostRows: readonly ProviderRow[],
  now = Date.now(),
): UnifiedProviderRegistry {
  const pendingSet = new Set(reg.pendingRemovals);
  const byId = new Map<string, UnifiedProviderEntry>();
  for (const entry of reg.entries) {
    byId.set(entry.id, entry);
  }
  const hostIds = new Set<string>();
  const ordered: UnifiedProviderEntry[] = [];

  for (const row of hostRows) {
    if (pendingSet.has(row.id)) continue;
    hostIds.add(row.id);
    const existing = byId.get(row.id);
    const api: ProviderProtocol =
      row.api === 'openai-responses' || row.api === 'anthropic-messages'
        ? row.api
        : 'openai-completions';
    ordered.push({
      id: row.id,
      mode: row.source === 'catalog' ? 'catalog' : 'custom',
      displayName: row.displayName || existing?.displayName || row.id,
      baseURL: row.baseURL || existing?.baseURL || '',
      api,
      models: row.models.length > 0 ? row.models : (existing?.models ?? []),
      ...(existing?.apiKey ? { apiKey: existing.apiKey } : {}),
      configured: row.configured,
      updatedAt: existing?.updatedAt ?? now,
    });
  }

  // 保留本地已有密钥、尚未同步至宿主的提供商
  for (const entry of reg.entries) {
    if (!hostIds.has(entry.id) && entry.apiKey) {
      ordered.push(entry);
    }
  }

  return {
    entries: ordered,
    pendingRemovals: reg.pendingRemovals,
  };
}

/**
 * 根据统一注册表 + 轻引擎当前配置派生快速模式下「模型提供商」的展示列表：
 *  - 与完整模式保持同一口径：内置默认 DeepSeek（账号 / 设置 → API Key）不重复算作“模型提供商”；
 *  - 若升级前用户在快速模式单独配过第三方渠道（非 DeepSeek），自动兼容补入，不丢失。
 */
export function deriveLightProviderRows(
  reg: UnifiedProviderRegistry,
  lightSetup: LightEngineSetup | null | undefined,
): ProviderRow[] {
  const rows = reg.entries.map(entryToProviderRow);
  if (!lightSetup) return rows;
  const setupBase = normalizeBase(lightSetup.baseURL);
  if (!setupBase || isDeepSeekEndpoint(setupBase)) {
    return rows;
  }
  const alreadyPresent = rows.some((r) => normalizeBase(r.baseURL) === setupBase);
  if (alreadyPresent) return rows;

  const fallbackId =
    (lightSetup.providerName ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'custom-light';
  return [
    ...rows,
    {
      id: fallbackId,
      displayName: lightSetup.providerName?.trim() || '自定义模型渠道',
      api: 'openai-completions',
      baseURL: lightSetup.baseURL.trim().replace(/\/+$/, ''),
      models: lightSetup.model ? [{ id: lightSetup.model, name: lightSetup.model }] : [],
      configured: Boolean(lightSetup.apiKey?.trim()),
      source: 'custom',
    },
  ];
}

export async function loadUnifiedProviders(): Promise<UnifiedProviderRegistry> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return { entries: [], pendingRemovals: [] };
    return normalizeUnifiedProviderRegistry(JSON.parse(raw));
  } catch {
    return { entries: [], pendingRemovals: [] };
  }
}

export async function saveUnifiedProviders(reg: UnifiedProviderRegistry): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(reg));
    }
  } catch {
    // ignore
  }
}
