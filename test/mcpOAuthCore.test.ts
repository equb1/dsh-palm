import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import { mcpDiscoverToolsWithFallback, type McpServerConfig } from '../app/src/lib/mcpCore';
import {
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkce,
  createTencentDocsPollSession,
  discoverMcpOAuthMetadata,
  exchangeMcpOAuthCode,
  isTencentDocsMcpUrl,
  MCP_OAUTH_REDIRECT_URI,
  parseMcpOAuthCallback,
  parseWwwAuthenticateResourceMetadata,
  pollTencentDocsToken,
  refreshMcpOAuthToken,
  registerMcpOAuthClient,
  shouldOpenExternalAuthScheme,
  type McpOAuthCryptoProvider,
} from '../app/src/lib/mcpOAuthCore';

const nodeCryptoProvider: McpOAuthCryptoProvider = {
  randomBytes: (len) => new Uint8Array(crypto.randomBytes(len)),
  sha256Hex: async (input) => crypto.createHash('sha256').update(input).digest('hex'),
};

test('parseWwwAuthenticateResourceMetadata 解析标准 401 头中的 resource_metadata', () => {
  assert.equal(
    parseWwwAuthenticateResourceMetadata(
      'Bearer resource_metadata="https://docs.qq.com/openapi/mcp/.well-known/oauth-protected-resource"',
    ),
    'https://docs.qq.com/openapi/mcp/.well-known/oauth-protected-resource',
  );
  assert.equal(
    parseWwwAuthenticateResourceMetadata(
      'Bearer error="invalid_request", resource_metadata="https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp/"',
    ),
    'https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp/',
  );
  assert.equal(parseWwwAuthenticateResourceMetadata('Bearer realm="example"'), null);
  assert.equal(parseWwwAuthenticateResourceMetadata(null), null);
});

test('discoverMcpOAuthMetadata 通过 401 WWW-Authenticate 自动发现 RFC 9728 + RFC 8414', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://docs.qq.com/openapi/mcp') {
      return new Response('Unauthorized', {
        status: 401,
        headers: {
          'www-authenticate':
            'Bearer resource_metadata="https://docs.qq.com/openapi/mcp/.well-known/oauth-protected-resource"',
        },
      });
    }
    if (url === 'https://docs.qq.com/openapi/mcp/.well-known/oauth-protected-resource') {
      return new Response(
        JSON.stringify({
          resource: 'https://docs.qq.com/openapi/mcp',
          authorization_servers: ['https://docs.qq.com'],
          scopes_supported: ['docs:read', 'docs:write'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url === 'https://docs.qq.com/.well-known/oauth-authorization-server') {
      return new Response(
        JSON.stringify({
          issuer: 'https://docs.qq.com',
          authorization_endpoint: 'https://docs.qq.com/scenario/open-claw.html?authType=2',
          token_endpoint: 'https://docs.qq.com/openapi/mcp/oauth/token',
          registration_endpoint: 'https://docs.qq.com/openapi/mcp/oauth/register',
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const meta = await discoverMcpOAuthMetadata('https://docs.qq.com/openapi/mcp', {
    fetchImpl: fakeFetch,
  });
  assert.ok(meta);
  assert.equal(meta.issuer, 'https://docs.qq.com');
  assert.equal(meta.authorizationEndpoint, 'https://docs.qq.com/scenario/open-claw.html?authType=2');
  assert.equal(meta.tokenEndpoint, 'https://docs.qq.com/openapi/mcp/oauth/token');
  assert.equal(meta.registrationEndpoint, 'https://docs.qq.com/openapi/mcp/oauth/register');
  assert.deepEqual(meta.scopesSupported, ['docs:read', 'docs:write']);
});

test('PKCE 授权 URL 完整保留原有 query（如 authType=2）并安全校验回调 state', async () => {
  const pkce = await createMcpOAuthPkce(nodeCryptoProvider);
  assert.ok(pkce.codeVerifier.length >= 40);
  assert.ok(pkce.codeChallenge.length >= 40);
  assert.ok(pkce.state.length >= 24);

  const authUrl = buildMcpOAuthAuthorizeUrl({
    authorizationEndpoint: 'https://docs.qq.com/scenario/open-claw.html?authType=2',
    clientId: 'client_123',
    codeChallenge: pkce.codeChallenge,
    state: pkce.state,
    scope: 'docs:read docs:write',
    resource: 'https://docs.qq.com/openapi/mcp',
  });
  const parsed = new URL(authUrl);
  assert.equal(parsed.searchParams.get('authType'), '2');
  assert.equal(parsed.searchParams.get('client_id'), 'client_123');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('redirect_uri'), MCP_OAUTH_REDIRECT_URI);

  const okCb = parseMcpOAuthCallback(
    `${MCP_OAUTH_REDIRECT_URI}?code=abc999&state=${encodeURIComponent(pkce.state)}`,
    MCP_OAUTH_REDIRECT_URI,
    pkce.state,
  );
  assert.deepEqual(okCb, { ok: true, code: 'abc999' });

  const badState = parseMcpOAuthCallback(
    `${MCP_OAUTH_REDIRECT_URI}?code=abc999&state=tampered`,
    MCP_OAUTH_REDIRECT_URI,
    pkce.state,
  );
  assert.equal(badState.ok, false);
});

test('registerMcpOAuthClient / exchangeMcpOAuthCode / refreshMcpOAuthToken 全链路', async () => {
  const seenBodies: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    seenBodies.push(String(init?.body ?? ''));
    if (url.endsWith('/register')) {
      return new Response(JSON.stringify({ client_id: 'dyn_client_1' }), { status: 201 });
    }
    if (url.endsWith('/token')) {
      const body = String(init?.body ?? '');
      if (body.includes('grant_type=authorization_code')) {
        return new Response(
          JSON.stringify({
            access_token: 'acc_1',
            refresh_token: 'ref_1',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200 },
        );
      }
      if (body.includes('grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({
            access_token: 'acc_2',
            refresh_token: 'ref_2',
            expires_in: 7200,
          }),
          { status: 200 },
        );
      }
    }
    return new Response('bad request', { status: 400 });
  };

  const reg = await registerMcpOAuthClient('https://mcp.example.com/register', {
    fetchImpl: fakeFetch,
  });
  assert.equal(reg.clientId, 'dyn_client_1');

  const tok = await exchangeMcpOAuthCode({
    tokenEndpoint: 'https://mcp.example.com/token',
    code: 'code_ok',
    codeVerifier: 'ver_123',
    clientId: reg.clientId,
    fetchImpl: fakeFetch,
  });
  assert.equal(tok.accessToken, 'acc_1');
  assert.equal(tok.refreshToken, 'ref_1');
  assert.ok((tok.expiresAt ?? 0) > Date.now());

  const ref = await refreshMcpOAuthToken({
    tokenEndpoint: 'https://mcp.example.com/token',
    refreshToken: 'ref_1',
    clientId: reg.clientId,
    fetchImpl: fakeFetch,
  });
  assert.equal(ref.accessToken, 'acc_2');
  assert.equal(ref.refreshToken, 'ref_2');
  assert.equal(seenBodies.length, 3);
});

test('腾讯文档跨 App 授权自动轮询会话与全状态机解析', async () => {
  assert.equal(isTencentDocsMcpUrl('https://docs.qq.com/openapi/mcp'), true);
  assert.equal(isTencentDocsMcpUrl('https://mcp.notion.com/mcp'), false);

  const session = await createTencentDocsPollSession(nodeCryptoProvider);
  assert.match(session.code, /^[0-9a-f]{16}$/);
  assert.ok(session.authUrl.includes(`code=${session.code}`));
  assert.ok(session.authUrl.includes('authType=1'));

  const pollPending = await pollTencentDocsToken(session.code, {
    fetchImpl: async () => new Response(JSON.stringify({ ret: 11510, msg: '' }), { status: 200 }),
  });
  assert.deepEqual(pollPending, { status: 'pending' });

  const pollReady = await pollTencentDocsToken(session.code, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ ret: 0, data: { token: 'tdoc_tok_xyz' } }), { status: 200 }),
  });
  assert.deepEqual(pollReady, { status: 'ready', token: 'tdoc_tok_xyz' });

  const pollVip = await pollTencentDocsToken(session.code, {
    fetchImpl: async () => new Response(JSON.stringify({ ret: 400007 }), { status: 200 }),
  });
  assert.equal(pollVip.status, 'vip_required');

  const pollExpired = await pollTencentDocsToken(session.code, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ ret: 0, data: { expired: true } }), { status: 200 }),
  });
  assert.equal(pollExpired.status, 'expired');
});

test('shouldOpenExternalAuthScheme 识别微信/QQ/飞书授权 Scheme，放行常规 https', () => {
  assert.equal(shouldOpenExternalAuthScheme('weixin://dl/business/?t=abc'), true);
  assert.equal(shouldOpenExternalAuthScheme('mqqapi://forward/url'), true);
  assert.equal(shouldOpenExternalAuthScheme('feishu://open'), true);
  assert.equal(shouldOpenExternalAuthScheme('https://docs.qq.com/scenario/open-claw.html'), false);
  assert.equal(shouldOpenExternalAuthScheme('http://127.0.0.1:43891/mcp-oauth/callback'), false);
});

test('mcpDiscoverToolsWithFallback 遇 SSE 405 自动切 Streamable HTTP 并自愈 Bearer/Raw 鉴权头', async () => {
  const seenCalls: Array<{ method: string; auth: string }> = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? '';
    seenCalls.push({ method, auth });

    // 模拟腾讯文档：GET(SSE) 直接 405，POST(Streamable HTTP) 要求 Bearer Token
    if (method === 'GET') {
      return new Response('HTTP Status: 405 Service Error', { status: 405 });
    }
    if (!auth.startsWith('Bearer ')) {
      return new Response('{"error":"invalid_token","error_description":"Bearer token required"}', {
        status: 401,
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
    if (body.method === 'initialize') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (body.method === 'notifications/initialized') {
      return new Response('', { status: 202 });
    }
    if (body.method === 'tools/list') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'manage.recent_online_file', description: '获取最近在线文档' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('{}', { status: 200 });
  };

  const misconfigured: McpServerConfig = {
    id: 'tdoc-1',
    name: '腾讯文档',
    url: 'https://docs.qq.com/openapi/mcp',
    transport: 'sse',
    authScheme: 'raw',
    enabled: true,
    token: 'tok_abc123',
    hasToken: true,
    tools: [],
  };

  const res = await mcpDiscoverToolsWithFallback(misconfigured, { fetchImpl: fakeFetch });
  assert.equal(res.transport, 'streamable-http');
  assert.equal(res.authScheme, 'bearer');
  assert.equal(res.tools.length, 1);
  assert.equal(res.tools[0]?.name, 'manage.recent_online_file');
  assert.equal(seenCalls[0]?.method, 'GET');
  assert.equal(seenCalls[1]?.method, 'POST');
  assert.equal(seenCalls[1]?.auth, 'tok_abc123');
  assert.equal(seenCalls[2]?.auth, 'Bearer tok_abc123');
});
