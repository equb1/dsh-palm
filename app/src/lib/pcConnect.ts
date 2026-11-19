export type PcConnectTarget =
  | {
      kind: 'bridge';
      wsUrl: string;
      pairCode?: string;
      hostLabel?: string;
    }
  | {
      kind: 'dsh-web';
      baseUrl: string;
      token: string;
      hostLabel?: string;
    };

export function isLoopbackHost(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '').split(':')[0]?.toLowerCase() ?? '';
  return (
    clean === '127.0.0.1' ||
    clean === 'localhost' ||
    clean === '::1' ||
    clean.startsWith('127.')
  );
}

/**
 * 统一解析电脑端配对/连接输入：
 * - `dshpalm://pair?url=...&code=...` -> 桥接插件/启动器配对码链路
 * - `http(s)://.../?token=...` 或 JSON `{ url/baseUrl, token }` -> 原生电脑 DSH Web 免脚本直连
 * - `ws(s)://...` / `http(s)://...` / `IP:port` -> 桥接 WebSocket
 */
export function parsePcConnectInput(rawInput: string): PcConnectTarget | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as {
        url?: unknown;
        baseUrl?: unknown;
        token?: unknown;
        pairCode?: unknown;
        code?: unknown;
        name?: unknown;
      };
      const rawUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl : typeof obj.url === 'string' ? obj.url : '';
      const token = typeof obj.token === 'string' ? obj.token.trim() : '';
      if (rawUrl && token) {
        return parsePcConnectInput(
          `${rawUrl.replace(/\/$/, '')}/?token=${encodeURIComponent(token)}`,
        );
      }
      if (rawUrl) {
        const parsed = parsePcConnectInput(rawUrl);
        if (parsed?.kind === 'bridge') {
          const code =
            typeof obj.code === 'string'
              ? obj.code
              : typeof obj.pairCode === 'string'
                ? obj.pairCode
                : undefined;
          return {
            ...parsed,
            ...(code ? { pairCode: code } : {}),
            ...(typeof obj.name === 'string' && obj.name ? { hostLabel: obj.name } : {}),
          };
        }
      }
    } catch {
      /* ignore invalid JSON */
    }
  }

  if (trimmed.startsWith('dshpalm://pair')) {
    try {
      const query = trimmed.split('?')[1] ?? '';
      const params = new URLSearchParams(query);
      const httpUrl = params.get('url')?.trim();
      const code = params.get('code')?.trim() || params.get('pairCode')?.trim() || undefined;
      const name = params.get('name')?.trim() || undefined;
      if (httpUrl) {
        const u = new URL(httpUrl);
        const wsScheme = u.protocol === 'https:' ? 'wss:' : 'ws:';
        return {
          kind: 'bridge',
          wsUrl: `${wsScheme}//${u.hostname}:${u.port || '8787'}/ws`,
          ...(code ? { pairCode: code } : {}),
          ...(name ? { hostLabel: name } : {}),
        };
      }
    } catch {
      return null;
    }
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const token = u.searchParams.get('token')?.trim();
      if (token) {
        u.search = '';
        u.hash = '';
        const basePath = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
        return {
          kind: 'dsh-web',
          baseUrl: `${u.origin}${basePath}`,
          token,
          hostLabel: u.host,
        };
      }
      const wsScheme = u.protocol === 'https:' ? 'wss:' : 'ws:';
      const cleanPath = u.pathname.replace(/\/$/, '');
      const path = cleanPath.endsWith('/ws') ? cleanPath : `${cleanPath}/ws`;
      return {
        kind: 'bridge',
        wsUrl: `${wsScheme}//${u.host}${path}`,
        hostLabel: u.host,
      };
    } catch {
      return null;
    }
  }

  if (/^wss?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const cleanPath = u.pathname.replace(/\/$/, '');
      const path = cleanPath.endsWith('/ws') ? cleanPath : `${cleanPath}/ws`;
      const pairCode = u.searchParams.get('pair')?.trim() || undefined;
      return {
        kind: 'bridge',
        wsUrl: `${u.protocol}//${u.host}${path}`,
        ...(pairCode ? { pairCode } : {}),
        hostLabel: u.host,
      };
    } catch {
      const noTrail = trimmed.replace(/\/$/, '');
      return {
        kind: 'bridge',
        wsUrl: noTrail.endsWith('/ws') ? noTrail : `${noTrail}/ws`,
      };
    }
  }

  const noTrail = trimmed.replace(/\/$/, '');
  const hasPort = /:\d+(?:\/|$)/.test(noTrail);
  const withPort = hasPort ? noTrail : `${noTrail}:8787`;
  return {
    kind: 'bridge',
    wsUrl: withPort.endsWith('/ws') ? `ws://${withPort}` : `ws://${withPort}/ws`,
    hostLabel: noTrail,
  };
}
