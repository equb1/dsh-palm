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
const MCP_REFRESH_PREFIX = 'dsh-palm.mcp.refresh.';

function mcpConfigFile(): File {
  const dir = new Directory(Paths.document, '.dsh-light');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return new File(dir, 'mcp_servers.json');
}

function tokenKey(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  return `${MCP_TOKEN_PREFIX}${safe}`;
}

function refreshKey(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  return `${MCP_REFRESH_PREFIX}${safe}`;
}

const SECURE_CHUNK_SIZE = 1600;

async function loadSecret(key: string): Promise<string | undefined> {
  try {
    const countRaw = await SecureStore.getItemAsync(`${key}.chunks`);
    const count = countRaw ? Number.parseInt(countRaw, 10) : 0;
    if (Number.isFinite(count) && count > 0 && count <= 32) {
      const parts: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const piece = await SecureStore.getItemAsync(`${key}.p${i}`);
        if (piece === null) return undefined;
        parts.push(piece);
      }
      const joined = parts.join('').trim();
      if (joined) return joined;
    }
    const val = await SecureStore.getItemAsync(key);
    return val?.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function deleteSecretChunks(key: string): Promise<void> {
  try {
    const countRaw = await SecureStore.getItemAsync(`${key}.chunks`);
    const count = countRaw ? Number.parseInt(countRaw, 10) : 0;
    if (Number.isFinite(count) && count > 0 && count <= 32) {
      for (let i = 0; i < count; i += 1) {
        await SecureStore.deleteItemAsync(`${key}.p${i}`).catch(() => undefined);
      }
    }
    await SecureStore.deleteItemAsync(`${key}.chunks`).catch(() => undefined);
  } catch {
    // ignore
  }
}

async function saveSecret(key: string, value: string | undefined): Promise<void> {
  try {
    const trimmed = value?.trim() ?? '';
    await deleteSecretChunks(key);
    if (!trimmed) {
      await SecureStore.deleteItemAsync(key).catch(() => undefined);
      return;
    }
    if (trimmed.length <= SECURE_CHUNK_SIZE) {
      await SecureStore.setItemAsync(key, trimmed);
      return;
    }
    // Android expo-secure-store 单条值上限 2048 字节，超长 OAuth/JWT Token 自动分片加密存储
    await SecureStore.deleteItemAsync(key).catch(() => undefined);
    const chunkCount = Math.ceil(trimmed.length / SECURE_CHUNK_SIZE);
    for (let i = 0; i < chunkCount; i += 1) {
      const slice = trimmed.slice(i * SECURE_CHUNK_SIZE, (i + 1) * SECURE_CHUNK_SIZE);
      await SecureStore.setItemAsync(`${key}.p${i}`, slice);
    }
    await SecureStore.setItemAsync(`${key}.chunks`, String(chunkCount));
  } catch {
    // ignore
  }
}

async function loadToken(id: string): Promise<string | undefined> {
  return loadSecret(tokenKey(id));
}

async function saveToken(id: string, token: string | undefined): Promise<void> {
  return saveSecret(tokenKey(id), token);
}

async function loadRefreshToken(id: string): Promise<string | undefined> {
  return loadSecret(refreshKey(id));
}

async function saveRefreshToken(id: string, token: string | undefined): Promise<void> {
  return saveSecret(refreshKey(id), token);
}

let writeChain: Promise<void> = Promise.resolve();
let lastKnownServers: McpServerConfig[] = [];

export async function loadMcpServers(): Promise<McpServerConfig[]> {
  await writeChain.catch(() => undefined);
  try {
    const file = mcpConfigFile();
    if (!file.exists) {
      lastKnownServers = [];
      return [];
    }
    const raw = await file.text();
    if (!raw.trim()) {
      return lastKnownServers.length > 0 ? lastKnownServers.map((s) => ({ ...s, tools: s.tools.slice() })) : [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return lastKnownServers.length > 0 ? lastKnownServers.map((s) => ({ ...s, tools: s.tools.slice() })) : [];
    }
    const out: McpServerConfig[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Partial<McpServerConfig>;
      if (!s.id || !s.name || !s.url) continue;
      const token = await loadToken(s.id);
      const refreshToken = await loadRefreshToken(s.id);
      const oauth =
        s.oauth && typeof s.oauth === 'object'
          ? { ...s.oauth, hasRefreshToken: Boolean(refreshToken || s.oauth.hasRefreshToken) }
          : undefined;
      out.push({
        id: s.id,
        name: s.name,
        url: s.url,
        transport: s.transport === 'sse' ? 'sse' : 'streamable-http',
        enabled: s.enabled !== false,
        ...(s.headers && typeof s.headers === 'object' ? { headers: s.headers } : {}),
        ...(s.authScheme === 'raw' || s.authScheme === 'bearer' ? { authScheme: s.authScheme } : {}),
        ...(token ? { token, hasToken: true } : { hasToken: Boolean(s.hasToken) }),
        ...(refreshToken ? { refreshToken } : {}),
        ...(oauth ? { oauth } : {}),
        tools: Array.isArray(s.tools) ? s.tools : [],
        ...(s.lastStatus ? { lastStatus: s.lastStatus } : {}),
        ...(s.lastError ? { lastError: s.lastError } : {}),
        ...(typeof s.lastSyncedAt === 'number' ? { lastSyncedAt: s.lastSyncedAt } : {}),
      });
    }
    lastKnownServers = out.map((s) => ({ ...s, tools: s.tools.slice() }));
    return out;
  } catch {
    // 磁盘偶发读写竞争时绝不返回空数组清空内存中的已配置连接器
    return lastKnownServers.map((s) => ({ ...s, tools: s.tools.slice() }));
  }
}

export async function saveMcpServers(next: McpServerConfig[]): Promise<McpServerConfig[]> {
  const sanitizedForDisk: Array<Omit<McpServerConfig, 'token' | 'refreshToken'>> = [];
  const hydrated: McpServerConfig[] = [];

  for (const s of next) {
    let effectiveToken = s.token;
    if (s.token !== undefined) {
      await saveToken(s.id, s.token);
      effectiveToken = s.token.trim() || undefined;
    } else if (s.hasToken) {
      effectiveToken = await loadToken(s.id);
    }

    let effectiveRefresh = s.refreshToken;
    if (s.refreshToken !== undefined) {
      await saveRefreshToken(s.id, s.refreshToken);
      effectiveRefresh = s.refreshToken.trim() || undefined;
    } else if (s.oauth?.hasRefreshToken) {
      effectiveRefresh = await loadRefreshToken(s.id);
    }

    const { token: _secret, refreshToken: _refreshSecret, ...rest } = s;
    const hasToken = Boolean(effectiveToken || s.hasToken);
    const nextOauth = rest.oauth
      ? {
          ...rest.oauth,
          hasRefreshToken: Boolean(effectiveRefresh || rest.oauth.hasRefreshToken),
        }
      : undefined;

    sanitizedForDisk.push({
      ...rest,
      hasToken,
      ...(nextOauth ? { oauth: nextOauth } : {}),
    });

    hydrated.push({
      ...rest,
      hasToken,
      ...(effectiveToken ? { token: effectiveToken } : {}),
      ...(effectiveRefresh ? { refreshToken: effectiveRefresh } : {}),
      ...(nextOauth ? { oauth: nextOauth } : {}),
      tools: Array.isArray(s.tools) ? s.tools.slice() : [],
    });
  }

  // 立即更新内存快照，再串行异步落盘（使用紧凑 JSON 减小 250+ 工具写入体积并 await 落盘）
  lastKnownServers = hydrated.map((s) => ({ ...s, tools: s.tools.slice() }));
  const payload = JSON.stringify(sanitizedForDisk);
  writeChain = writeChain
    .catch(() => undefined)
    .then(async () => {
      try {
        const file = mcpConfigFile();
        await file.write(payload);
      } catch {
        // ignore disk write error; memory state remains intact
      }
    });
  await writeChain;
  return hydrated;
}

export async function removeMcpServer(id: string): Promise<McpServerConfig[]> {
  const current = await loadMcpServers();
  await saveToken(id, undefined);
  await saveRefreshToken(id, undefined);
  const filtered = current.filter((s) => s.id !== id);
  return saveMcpServers(filtered);
}
