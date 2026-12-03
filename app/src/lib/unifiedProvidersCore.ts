/**
 * 手机端「模型提供商」统一注册表纯逻辑（Web / Node / Android / iOS 共用，无平台后缀）。
 *
 * 注意：此模块与 `unifiedProviders.ts` / `unifiedProviders.native.ts` 分离，
 * 避免 Metro 在解析 `.native.ts` 中的 `'./unifiedProviders'` 时自引用成循环依赖导致启动白屏。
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
