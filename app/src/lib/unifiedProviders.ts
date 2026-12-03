import {
  deriveLightProviderRows,
  EMPTY_UNIFIED_PROVIDERS,
  entryToProviderRow,
  mergeHostProvidersIntoRegistry,
  normalizeUnifiedProviderRegistry,
  removeUnifiedProvider,
  upsertUnifiedProvider,
  type UnifiedProviderEntry,
  type UnifiedProviderRegistry,
} from './unifiedProvidersCore';

export {
  deriveLightProviderRows,
  EMPTY_UNIFIED_PROVIDERS,
  entryToProviderRow,
  mergeHostProvidersIntoRegistry,
  normalizeUnifiedProviderRegistry,
  removeUnifiedProvider,
  upsertUnifiedProvider,
  type UnifiedProviderEntry,
  type UnifiedProviderRegistry,
};

const STORAGE_KEY = 'dsh-palm.unified.providers.v1';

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
