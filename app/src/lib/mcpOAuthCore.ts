/**
 * 远程 MCP 统一 OAuth 2.1 客户端 + 腾讯文档微信自动轮询适配器
 * 纯 TypeScript 核心（Node 可单测，零 React Native 运行时依赖）。
 *
 * 覆盖协议：
 *  1. RFC 9728 Protected Resource Metadata（`WWW-Authenticate: Bearer resource_metadata=...` 及 `/.well-known/oauth-protected-resource`）
 *  2. RFC 8414 Authorization Server Metadata（`/.well-known/oauth-authorization-server`）
 *  3. RFC 7591 Dynamic Client Registration（公开客户端 `token_endpoint_auth_method: "none"`）
 *  4. RFC 7636 PKCE S256 授权码流程 + `refresh_token` 无感续期
 *  5. 腾讯文档开放授权轮询（`authType=1&code=<hex>` → `GET /oauth/v2/mcp/token/get?code=<hex>`），
 *     支持跳转微信授权后切回 App 自动拉取 Token，彻底免手动复制粘贴。
 */

type CryptoModule = typeof import('expo-crypto');
let cachedExpoCrypto: CryptoModule | null = null;

async function getExpoCrypto(): Promise<CryptoModule> {
  if (!cachedExpoCrypto) {
    cachedExpoCrypto = await import('expo-crypto');
  }
  return cachedExpoCrypto;
}

/** 仅用于 WebView 拦截，无需监听本地端口 */
export const MCP_OAUTH_REDIRECT_URI = 'http://127.0.0.1:43891/mcp-oauth/callback';

export const TENCENT_DOCS_AUTH_BASE = 'https://docs.qq.com/scenario/open-claw.html';
export const TENCENT_DOCS_POLL_BASE = 'https://docs.qq.com/oauth/v2/mcp/token/get';

const DEFAULT_TIMEOUT_MS = 15_000;

const B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64_URL[b0 >> 2];
    out += B64_URL[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 === undefined) break;
    out += B64_URL[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 === undefined) break;
    out += B64_URL[b2 & 63];
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export interface McpOAuthCryptoProvider {
  randomBytes: (length: number) => Promise<Uint8Array> | Uint8Array;
  sha256Hex: (input: string) => Promise<string>;
}

async function defaultCryptoProvider(): Promise<McpOAuthCryptoProvider> {
  const Crypto = await getExpoCrypto();
  return {
    randomBytes: (len: number) => Crypto.getRandomBytes(len),
    sha256Hex: (input: string) =>
      Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input),
  };
}

export interface McpOAuthDiscovery {
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  deviceAuthorizationEndpoint?: string;
  scopesSupported: string[];
  grantTypesSupported: string[];
  codeChallengeMethodsSupported: string[];
}

export interface McpOAuthClientRegistration {
  clientId: string;
  clientSecret?: string;
}

export interface McpOAuthTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
}

export interface McpOAuthPkcePair {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export interface TencentDocsPollSession {
  code: string;
  authUrl: string;
  pollUrl: string;
}

export type TencentDocsPollResult =
  | { status: 'ready'; token: string }
  | { status: 'pending' }
  | { status: 'expired'; message: string }
  | { status: 'vip_required'; message: string }
  | { status: 'error'; message: string };

const EXTERNAL_AUTH_SCHEMES = [
  'weixin://',
  'wechat://',
  'mqqapi://',
  'mqq://',
  'mqqwpa://',
  'wtloginmqq://',
  'tim://',
  'lark://',
  'feishu://',
  'alipays://',
];

/** 判断 WebView 跳转地址是否应交由系统拉起第三方 App（如微信、QQ 授权） */
export function shouldOpenExternalAuthScheme(url: string): boolean {
  const lower = String(url ?? '').trim().toLowerCase();
  if (!lower) return false;
  return EXTERNAL_AUTH_SCHEMES.some((prefix) => lower.startsWith(prefix));
}

/** 判断 MCP 服务地址是否为腾讯文档官方 MCP 端点 */
export function isTencentDocsMcpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname.toLowerCase() === 'docs.qq.com' && parsed.pathname.includes('/mcp');
  } catch {
    return false;
  }
}

/** 解析 RFC 9728 `WWW-Authenticate` 头里的 `resource_metadata="..."` */
export function parseWwwAuthenticateResourceMetadata(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = header.match(/resource_metadata\s*=\s*(?:"([^"]+)"|'([^']+)'|([^,\s]+))/i);
  const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  return raw;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal as unknown as RequestInit['signal'],
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonSafe(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      },
      timeoutMs,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function buildProtectedResourceCandidateUrls(serverUrl: string, hintedUrl: string | null): string[] {
  const out: string[] = [];
  const push = (u: string | null | undefined) => {
    if (u && /^https?:\/\//i.test(u) && !out.includes(u)) out.push(u);
  };
  push(hintedUrl);
  try {
    const parsed = new URL(serverUrl);
    const origin = parsed.origin;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath && cleanPath !== '/') {
      push(`${origin}/.well-known/oauth-protected-resource${cleanPath}`);
      push(`${origin}${cleanPath}/.well-known/oauth-protected-resource`);
    }
    push(`${origin}/.well-known/oauth-protected-resource`);
  } catch {
    // ignore invalid URL
  }
  return out;
}

function buildAuthServerMetadataCandidateUrls(authServerUrl: string): string[] {
  const out: string[] = [];
  const push = (u: string) => {
    if (!out.includes(u)) out.push(u);
  };
  try {
    const parsed = new URL(authServerUrl);
    const origin = parsed.origin;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath && cleanPath !== '/') {
      push(`${origin}/.well-known/oauth-authorization-server${cleanPath}`);
      push(`${origin}${cleanPath}/.well-known/oauth-authorization-server`);
      push(`${origin}/.well-known/openid-configuration${cleanPath}`);
    }
    push(`${origin}/.well-known/oauth-authorization-server`);
    push(`${origin}/.well-known/openid-configuration`);
  } catch {
    // ignore
  }
  return out;
}

/**
 * 自动探测任意远程 MCP 服务是否支持标准 MCP OAuth 2.1（RFC 9728 + RFC 8414）。
 * 支持时返回授权/令牌/动态注册端点，不支持时返回 `null`。
 */
export async function discoverMcpOAuthMetadata(
  serverUrl: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<McpOAuthDiscovery | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const trimmed = serverUrl.trim();
  let parsedServer: URL;
  try {
    parsedServer = new URL(trimmed);
  } catch {
    return null;
  }

  // Step 1: 轻量探测 MCP 端点是否通过 401 WWW-Authenticate 指明 resource_metadata
  let hintedMetadataUrl: string | null = null;
  try {
    const probeRes = await fetchWithTimeout(
      fetchImpl,
      trimmed,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'crabstack-probe', version: '0.2.34' },
          },
        }),
      },
      Math.min(timeoutMs, 8_000),
    );
    if (probeRes.status === 401 || probeRes.status === 403) {
      hintedMetadataUrl = parseWwwAuthenticateResourceMetadata(
        probeRes.headers.get('www-authenticate'),
      );
    }
  } catch {
    // 某些服务不支持未鉴权 POST 或超时，继续尝试标准 well-known 路径
  }

  // Step 2: 拉取 Protected Resource Metadata（RFC 9728）
  let resource = trimmed;
  let authServerCandidates: string[] = [];
  let resourceScopes: string[] = [];

  for (const cand of buildProtectedResourceCandidateUrls(trimmed, hintedMetadataUrl)) {
    const meta = await fetchJsonSafe(fetchImpl, cand, Math.min(timeoutMs, 8_000));
    if (!meta) continue;
    if (typeof meta.resource === 'string' && meta.resource.trim()) {
      resource = meta.resource.trim();
    }
    if (Array.isArray(meta.authorization_servers)) {
      const servers = meta.authorization_servers.filter(
        (s): s is string => typeof s === 'string' && /^https?:\/\//i.test(s.trim()),
      );
      if (servers.length > 0) authServerCandidates = servers;
    }
    if (Array.isArray(meta.scopes_supported)) {
      resourceScopes = meta.scopes_supported.filter((s): s is string => typeof s === 'string');
    }
    if (authServerCandidates.length > 0) break;
  }

  if (authServerCandidates.length === 0) {
    authServerCandidates = [parsedServer.origin];
  }

  // Step 3: 拉取 Authorization Server Metadata（RFC 8414）
  for (const authServer of authServerCandidates) {
    for (const metaUrl of buildAuthServerMetadataCandidateUrls(authServer)) {
      const asMeta = await fetchJsonSafe(fetchImpl, metaUrl, Math.min(timeoutMs, 8_000));
      if (!asMeta) continue;
      const authorizationEndpoint =
        typeof asMeta.authorization_endpoint === 'string' ? asMeta.authorization_endpoint.trim() : '';
      const tokenEndpoint =
        typeof asMeta.token_endpoint === 'string' ? asMeta.token_endpoint.trim() : '';
      if (!authorizationEndpoint || !tokenEndpoint) continue;

      const issuer =
        typeof asMeta.issuer === 'string' && asMeta.issuer.trim()
          ? asMeta.issuer.trim()
          : authServer;
      const registrationEndpoint =
        typeof asMeta.registration_endpoint === 'string' && asMeta.registration_endpoint.trim()
          ? asMeta.registration_endpoint.trim()
          : undefined;
      const deviceAuthorizationEndpoint =
        typeof asMeta.device_authorization_endpoint === 'string' &&
        asMeta.device_authorization_endpoint.trim()
          ? asMeta.device_authorization_endpoint.trim()
          : undefined;
      const asScopes = Array.isArray(asMeta.scopes_supported)
        ? asMeta.scopes_supported.filter((s): s is string => typeof s === 'string')
        : [];
      const grantTypesSupported = Array.isArray(asMeta.grant_types_supported)
        ? asMeta.grant_types_supported.filter((s): s is string => typeof s === 'string')
        : ['authorization_code'];
      const codeChallengeMethodsSupported = Array.isArray(asMeta.code_challenge_methods_supported)
        ? asMeta.code_challenge_methods_supported.filter((s): s is string => typeof s === 'string')
        : ['S256'];

      return {
        resource,
        issuer,
        authorizationEndpoint,
        tokenEndpoint,
        ...(registrationEndpoint ? { registrationEndpoint } : {}),
        ...(deviceAuthorizationEndpoint ? { deviceAuthorizationEndpoint } : {}),
        scopesSupported: resourceScopes.length > 0 ? resourceScopes : asScopes,
        grantTypesSupported,
        codeChallengeMethodsSupported,
      };
    }
  }

  return null;
}

/** RFC 7591 动态客户端注册 */
export async function registerMcpOAuthClient(
  registrationEndpoint: string,
  options: {
    clientName?: string;
    redirectUri?: string;
    scope?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<McpOAuthClientRegistration> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const redirectUri = options.redirectUri ?? MCP_OAUTH_REDIRECT_URI;
  const body: Record<string, unknown> = {
    client_name: options.clientName ?? 'Crabstack',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    ...(options.scope ? { scope: options.scope } : {}),
  };

  const res = await fetchWithTimeout(
    fetchImpl,
    registrationEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    },
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OAuth 客户端注册失败（HTTP ${res.status}）${text ? `：${text.slice(0, 120)}` : ''}`);
  }
  const json = (await res.json()) as Record<string, unknown>;
  const clientId = typeof json.client_id === 'string' ? json.client_id.trim() : '';
  if (!clientId) {
    throw new Error('OAuth 注册响应缺少 client_id');
  }
  const clientSecret =
    typeof json.client_secret === 'string' && json.client_secret.trim()
      ? json.client_secret.trim()
      : undefined;
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

/** 生成 PKCE S256 参数与随机 state */
export async function createMcpOAuthPkce(
  cryptoOverride?: McpOAuthCryptoProvider,
): Promise<McpOAuthPkcePair> {
  const crypto = cryptoOverride ?? (await defaultCryptoProvider());
  const codeVerifier = base64UrlEncode(await crypto.randomBytes(32));
  const state = base64UrlEncode(await crypto.randomBytes(24));
  const digestHex = await crypto.sha256Hex(codeVerifier);
  const codeChallenge = base64UrlEncode(hexToBytes(digestHex));
  return { codeVerifier, codeChallenge, state };
}

/** 构造带 PKCE 参数的授权跳转链接（完整保留 authorization_endpoint 原有 query 参数，如 authType=2） */
export function buildMcpOAuthAuthorizeUrl(params: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri?: string;
  codeChallenge: string;
  state: string;
  scope?: string;
  resource?: string;
}): string {
  const url = new URL(params.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri ?? MCP_OAUTH_REDIRECT_URI);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  if (params.scope?.trim()) {
    url.searchParams.set('scope', params.scope.trim());
  }
  if (params.resource?.trim()) {
    url.searchParams.set('resource', params.resource.trim());
  }
  return url.toString();
}

/** 解析并校验 WebView 拦截到的 OAuth 回调地址 */
export function parseMcpOAuthCallback(
  callbackUrl: string,
  expectedRedirectUri: string,
  expectedState: string,
): { ok: true; code: string } | { ok: false; error: string } {
  if (!callbackUrl.startsWith(expectedRedirectUri)) {
    return { ok: false, error: '回调地址不匹配' };
  }
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return { ok: false, error: '回调地址格式无效' };
  }
  const err = parsed.searchParams.get('error');
  if (err) {
    const desc = parsed.searchParams.get('error_description');
    return { ok: false, error: desc ? `${err}: ${desc}` : err };
  }
  const returnedState = parsed.searchParams.get('state') ?? '';
  if (expectedState && returnedState !== expectedState) {
    return { ok: false, error: '安全校验失败（state 不一致），请重新发起授权' };
  }
  const code = parsed.searchParams.get('code')?.trim() ?? '';
  if (!code) {
    return { ok: false, error: '授权回调缺少 code 参数' };
  }
  return { ok: true, code };
}

function parseTokenPayload(json: Record<string, unknown>, now = Date.now()): McpOAuthTokenResponse {
  const accessToken =
    typeof json.access_token === 'string' && json.access_token.trim()
      ? json.access_token.trim()
      : '';
  if (!accessToken) {
    const err =
      (typeof json.error_description === 'string' && json.error_description) ||
      (typeof json.error === 'string' && json.error) ||
      '令牌响应缺少 access_token';
    throw new Error(err);
  }
  const refreshToken =
    typeof json.refresh_token === 'string' && json.refresh_token.trim()
      ? json.refresh_token.trim()
      : undefined;
  const expiresIn =
    typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 0
      ? json.expires_in
      : undefined;
  const tokenType =
    typeof json.token_type === 'string' && json.token_type.trim()
      ? json.token_type.trim()
      : undefined;
  const scope =
    typeof json.scope === 'string' && json.scope.trim() ? json.scope.trim() : undefined;

  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresIn ? { expiresAt: now + expiresIn * 1000 } : {}),
    ...(tokenType ? { tokenType } : {}),
    ...(scope ? { scope } : {}),
  };
}

/** 用授权码 + PKCE code_verifier 换取 access_token */
export async function exchangeMcpOAuthCode(params: {
  tokenEndpoint: string;
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri?: string;
  resource?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<McpOAuthTokenResponse> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', params.code);
  form.set('redirect_uri', params.redirectUri ?? MCP_OAUTH_REDIRECT_URI);
  form.set('client_id', params.clientId);
  form.set('code_verifier', params.codeVerifier);
  if (params.clientSecret) form.set('client_secret', params.clientSecret);
  if (params.resource) form.set('resource', params.resource);

  const res = await fetchWithTimeout(
    fetchImpl,
    params.tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    params.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const text = await res.text().catch(() => '');
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // non-json error body
  }
  if (!res.ok) {
    const msg =
      (typeof json.error_description === 'string' && json.error_description) ||
      (typeof json.error === 'string' && json.error) ||
      `换取 Token 失败（HTTP ${res.status}）`;
    throw new Error(msg);
  }
  return parseTokenPayload(json);
}

/** 使用 refresh_token 无感刷新过期令牌 */
export async function refreshMcpOAuthToken(params: {
  tokenEndpoint: string;
  refreshToken: string;
  clientId: string;
  clientSecret?: string;
  scope?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<McpOAuthTokenResponse> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const form = new URLSearchParams();
  form.set('grant_type', 'refresh_token');
  form.set('refresh_token', params.refreshToken);
  form.set('client_id', params.clientId);
  if (params.clientSecret) form.set('client_secret', params.clientSecret);
  if (params.scope) form.set('scope', params.scope);

  const res = await fetchWithTimeout(
    fetchImpl,
    params.tokenEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    params.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const text = await res.text().catch(() => '');
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // ignore
  }
  if (!res.ok) {
    const msg =
      (typeof json.error_description === 'string' && json.error_description) ||
      (typeof json.error === 'string' && json.error) ||
      `刷新授权令牌失败（HTTP ${res.status}）`;
    throw new Error(msg);
  }
  return parseTokenPayload(json);
}

/** 创建腾讯文档跨 App 微信/浏览器授权自动轮询会话（零复制粘贴 Token） */
export async function createTencentDocsPollSession(
  cryptoOverride?: McpOAuthCryptoProvider,
): Promise<TencentDocsPollSession> {
  let code: string;
  if (cryptoOverride) {
    code = bytesToHex(await cryptoOverride.randomBytes(8));
  } else {
    try {
      const Crypto = await getExpoCrypto();
      code = bytesToHex(Crypto.getRandomBytes(8));
    } catch {
      // 极少数降级环境回退伪随机 16 位 hex
      code = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    }
  }
  const authUrl = `${TENCENT_DOCS_AUTH_BASE}?nlc=1&authType=1&code=${encodeURIComponent(code)}&mcp_source=desktop`;
  const pollUrl = `${TENCENT_DOCS_POLL_BASE}?code=${encodeURIComponent(code)}`;
  return { code, authUrl, pollUrl };
}

/** 轮询腾讯文档官方 MCP Token 下发接口 */
export async function pollTencentDocsToken(
  code: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<TencentDocsPollResult> {
  const cleanCode = code.trim();
  if (!cleanCode) {
    return { status: 'error', message: '授权码为空，请重新发起授权' };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${TENCENT_DOCS_POLL_BASE}?code=${encodeURIComponent(cleanCode)}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      options.timeoutMs ?? 10_000,
    );
    if (!res.ok) {
      return { status: 'error', message: `授权状态查询失败（HTTP ${res.status}）` };
    }
    const json = (await res.json()) as {
      ret?: number;
      msg?: string;
      data?: { token?: string; expired?: boolean };
    };
    const token = typeof json.data?.token === 'string' ? json.data.token.trim() : '';
    if (token && token !== 'null') {
      return { status: 'ready', token };
    }
    if (json.ret === 11510) {
      return { status: 'pending' };
    }
    if (json.ret === 400007) {
      return { status: 'vip_required', message: '当前账号需要腾讯文档 VIP 权限才能使用 MCP 能力' };
    }
    if (json.data?.expired === true || json.ret === 400006) {
      return { status: 'expired', message: '本次授权会话已过期，请重新发起授权' };
    }
    return {
      status: 'error',
      message: json.msg?.trim() || `授权暂未完成（错误码 ${json.ret ?? '未知'}）`,
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : '网络请求失败，请检查网络后重试',
    };
  }
}
