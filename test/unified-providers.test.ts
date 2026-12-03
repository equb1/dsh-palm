import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  deriveLightProviderRows,
  EMPTY_UNIFIED_PROVIDERS,
  mergeHostProvidersIntoRegistry,
  removeUnifiedProvider,
  upsertUnifiedProvider,
} from '../app/src/lib/unifiedProviders';
import { Store } from '../app/src/state/store';
import type { ProviderRow } from '../app/src/protocol';

describe('快速模式与完整模式 · 模型提供商统一计数与双向同步', () => {
  it('默认 DeepSeek 账号或 API Key 渠道在快速模式下不重复计入模型提供商（与完整模式一致显示 0 个）', () => {
    const accountRows = deriveLightProviderRows(EMPTY_UNIFIED_PROVIDERS, {
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      providerName: 'DeepSeek 账号',
      authMode: 'account',
      authToken: 'dsh_tok',
    });
    assert.equal(accountRows.length, 0);

    const apiKeyRows = deriveLightProviderRows(EMPTY_UNIFIED_PROVIDERS, {
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds-123',
      model: 'deepseek-chat',
      providerName: 'DeepSeek',
    });
    assert.equal(apiKeyRows.length, 0);
  });

  it('兼容升级前在快速模式单独配置的第三方渠道，不丢失且与统一注册表去重', () => {
    const legacy = deriveLightProviderRows(EMPTY_UNIFIED_PROVIDERS, {
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-1',
      model: 'openai/gpt-4o',
      providerName: 'OpenRouter',
    });
    assert.equal(legacy.length, 1);
    assert.equal(legacy[0]?.displayName, 'OpenRouter');

    const withUnified = upsertUnifiedProvider(EMPTY_UNIFIED_PROVIDERS, {
      id: 'openrouter',
      mode: 'catalog',
      displayName: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      api: 'openai-completions',
      models: [{ id: 'openai/gpt-4o' }],
      apiKey: 'sk-or-1',
      configured: true,
    });
    const deduped = deriveLightProviderRows(withUnified, {
      baseURL: 'https://openrouter.ai/api/v1/',
      apiKey: 'sk-or-1',
      model: 'openai/gpt-4o',
      providerName: 'OpenRouter',
    });
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]?.id, 'openrouter');
  });

  it('完整模式宿主列表镜像进统一注册表后，切回快速模式列表与个数严格一致', () => {
    const hostRows: ProviderRow[] = [
      {
        id: 'siliconflow',
        displayName: 'SiliconFlow',
        api: 'openai-completions',
        baseURL: 'https://api.siliconflow.cn/v1',
        models: [{ id: 'Qwen/Qwen2.5-72B-Instruct' }],
        configured: true,
        source: 'catalog',
      },
    ];
    const merged = mergeHostProvidersIntoRegistry(EMPTY_UNIFIED_PROVIDERS, hostRows, 1000);
    assert.equal(merged.entries.length, 1);
    const lightRows = deriveLightProviderRows(merged, {
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds',
      model: 'deepseek-chat',
    });
    assert.equal(lightRows.length, 1);
    assert.equal(lightRows[0]?.id, 'siliconflow');
    assert.equal(lightRows[0]?.displayName, 'SiliconFlow');
  });

  it('在快速模式删除提供商后记入 pendingRemovals，不会在下次合并完整宿主旧数据时复活', () => {
    let reg = upsertUnifiedProvider(EMPTY_UNIFIED_PROVIDERS, {
      id: 'openrouter',
      mode: 'catalog',
      displayName: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      api: 'openai-completions',
      models: [],
      apiKey: 'sk-or',
      configured: true,
    });
    reg = removeUnifiedProvider(reg, 'openrouter', true);
    assert.equal(reg.entries.length, 0);
    assert.deepEqual(reg.pendingRemovals, ['openrouter']);

    const afterHostRead = mergeHostProvidersIntoRegistry(reg, [
      {
        id: 'openrouter',
        displayName: 'OpenRouter',
        api: 'openai-completions',
        baseURL: 'https://openrouter.ai/api/v1',
        models: [],
        configured: true,
        source: 'catalog',
      },
    ]);
    assert.equal(afterHostRead.entries.length, 0);
  });

  it('Store 在完整模式保存提供商后，切回快速模式刷新仍显示相同个数与内容', async () => {
    const savedOnHost: ProviderRow[] = [];
    const fakeProotClient = {
      request: async (method: string, params: Record<string, unknown>) => {
        if (method === 'providers.save') {
          const row: ProviderRow = {
            id: String(params.id),
            displayName: String(params.displayName || params.id),
            api: String(params.api || 'openai-completions'),
            baseURL: String(params.baseURL || 'https://api.openai.com/v1'),
            models: Array.isArray(params.models) ? (params.models as ProviderRow['models']) : [],
            configured: true,
            source: params.mode === 'catalog' ? 'catalog' : 'custom',
          };
          const idx = savedOnHost.findIndex((p) => p.id === row.id);
          if (idx >= 0) savedOnHost[idx] = row;
          else savedOnHost.push(row);
          return { providers: [...savedOnHost] };
        }
        if (method === 'providers.list') return { providers: [...savedOnHost] };
        if (method === 'models.list') return { models: [] };
        return {};
      },
    };

    const store = new Store({ loadLightConfig: async () => null });
    const internal = store as unknown as {
      client: unknown;
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
      lightSetup: unknown;
    };
    internal.client = fakeProotClient;
    internal.patch({ engineKind: 'proot', conn: 'connected' });

    await store.saveProvider({
      mode: 'custom',
      id: 'my-relay',
      displayName: '自建中转',
      baseURL: 'https://relay.example.com/v1',
      api: 'openai-completions',
      models: [{ id: 'gpt-4o-mini' }],
      apiKey: 'sk-relay-999',
    });
    assert.equal(store.getSnapshot().providers.length, 1);
    assert.equal(store.getSnapshot().providers[0]?.id, 'my-relay');

    // 切回快速模式（主渠道仍是默认 DeepSeek）：模型提供商数量与条目必须与完整模式完全一致
    internal.lightSetup = {
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds-main',
      model: 'deepseek-chat',
      providerName: 'DeepSeek',
    };
    internal.patch({ engineKind: 'light' });
    await store.refreshProviders();
    assert.equal(store.getSnapshot().providers.length, 1);
    assert.equal(store.getSnapshot().providers[0]?.id, 'my-relay');
    assert.equal(store.getSnapshot().providers[0]?.displayName, '自建中转');
  });

  it('防白屏守卫：unifiedProviders.native.ts 不得自引用 ./unifiedProviders（防 Metro 循环依赖白屏）', () => {
    const file = path.resolve(process.cwd(), 'app/src/lib/unifiedProviders.native.ts');
    const src = fs.readFileSync(file, 'utf8');
    const selfImportRe =
      /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]\.\/unifiedProviders['"]/g;
    assert.equal(src.match(selfImportRe), null);
    assert.ok(src.includes("from './unifiedProvidersCore'"));
  });
});
