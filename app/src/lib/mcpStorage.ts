import type { McpServerConfig } from './mcpCore';

export type { McpServerConfig };

let servers: McpServerConfig[] = [];

export async function loadMcpServers(): Promise<McpServerConfig[]> {
  return servers.map((s) => ({ ...s, tools: s.tools.slice() }));
}

export async function saveMcpServers(next: McpServerConfig[]): Promise<McpServerConfig[]> {
  servers = next.map((s) => ({
    ...s,
    hasToken: Boolean(s.token?.trim() || s.hasToken),
    ...(s.oauth
      ? {
          oauth: {
            ...s.oauth,
            hasRefreshToken: Boolean(s.refreshToken?.trim() || s.oauth.hasRefreshToken),
          },
        }
      : {}),
    tools: s.tools.slice(),
  }));
  return loadMcpServers();
}

export async function removeMcpServer(id: string): Promise<McpServerConfig[]> {
  servers = servers.filter((s) => s.id !== id);
  return loadMcpServers();
}
