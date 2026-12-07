/**
 * 移动端 MCP Server 配置真机持久化：
 * - 服务列表与缓存的工具 schema 存 `<document>/.dsh-light/mcp_servers.json`；
 * - 鉴权 Token 按服务 ID 单独加密存 `expo-secure-store`（绝不写入明文 JSON）。
 * 严格避免对 `./mcpStorage` 做 runtime 值导入（防 Metro `.native.ts` 循环白屏）。
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

import type { McpServerConfig } from './mcpCore';

export type { McpServerConfig };

const MCP_TOKEN_PREFIX = 'dsh-palm.mcp.token.';

function mcpConfigFile(): File {
  const dir = new Directory(Paths.document, '.dsh-light');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return new File(dir, 'mcp_servers.json');
}

function tokenKey(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  return `${MCP_TOKEN_PREFIX}${safe}`;
}

async function loadToken(id: string): Promise<string | undefined> {
  try {
    const val = await SecureStore.getItemAsync(tokenKey(id));
    return val?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function saveToken(id: string, token: string | undefined): Promise<void> {
  try {
    const k = tokenKey(id);
    if (token?.trim()) {
      await SecureStore.setItemAsync(k, token.trim());
    } else {
      await SecureStore.deleteItemAsync(k);
    }
  } catch {
    // ignore
  }
}

export async function loadMcpServers(): Promise<McpServerConfig[]> {
  try {
    const file = mcpConfigFile();
    if (!file.exists) return [];
    const raw = await file.text();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: McpServerConfig[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Partial<McpServerConfig>;
      if (!s.id || !s.name || !s.url) continue;
      const token = await loadToken(s.id);
      out.push({
        id: s.id,
        name: s.name,
        url: s.url,
        transport: s.transport === 'sse' ? 'sse' : 'streamable-http',
        enabled: s.enabled !== false,
        ...(s.headers && typeof s.headers === 'object' ? { headers: s.headers } : {}),
        ...(token ? { token, hasToken: true } : { hasToken: false }),
        tools: Array.isArray(s.tools) ? s.tools : [],
        ...(s.lastStatus ? { lastStatus: s.lastStatus } : {}),
        ...(s.lastError ? { lastError: s.lastError } : {}),
        ...(typeof s.lastSyncedAt === 'number' ? { lastSyncedAt: s.lastSyncedAt } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function saveMcpServers(next: McpServerConfig[]): Promise<McpServerConfig[]> {
  const sanitizedForDisk: Array<Omit<McpServerConfig, 'token'>> = [];
  for (const s of next) {
    if (s.token !== undefined) {
      await saveToken(s.id, s.token);
    }
    const { token: _secret, ...rest } = s;
    sanitizedForDisk.push({
      ...rest,
      hasToken: Boolean(s.token?.trim() || s.hasToken),
    });
  }
  try {
    const file = mcpConfigFile();
    file.write(JSON.stringify(sanitizedForDisk, null, 2));
  } catch {
    // ignore
  }
  return loadMcpServers();
}

export async function removeMcpServer(id: string): Promise<McpServerConfig[]> {
  const current = await loadMcpServers();
  await saveToken(id, undefined);
  const filtered = current.filter((s) => s.id !== id);
  return saveMcpServers(filtered);
}
