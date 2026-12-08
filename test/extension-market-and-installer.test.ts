import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildMcpAgentTools,
  buildMcpSystemPromptCatalog,
  computeMcpToolBudget,
  exportMcpServersForVault,
  MCP_HARD_ACTIVE_TOOL_LIMIT,
  MCP_MAX_ENABLED_SERVERS,
  MCP_SOFT_TOOL_WARN_LIMIT,
  MCP_TOOL_DESC_MAX_CHARS,
  mergeImportedMcpServers,
  textTargetsEnabledMcp,
  type McpServerConfig,
} from '../app/src/lib/mcpCore';
import {
  CURATED_MCP_CONNECTORS,
  detectSkillMcpRequirement,
  fetchSkillFromUrl,
  fetchSkillHubPage,
  fetchSkillHubSkill,
  findMcpAuthGuideByUrl,
  normalizeSkillHubWebUrl,
  parseOfficialMcpRegistryResponse,
  parseSkillHubListResponse,
  resolveMcpIconUrl,
  resolveMcpIconUrls,
  resolveSkillUrlsFromInput,
  stripSkillFrontmatter,
} from '../app/src/lib/extensionMarketCore';
import {
  buildExtensionManagerTools,
  isExtensionInstallIntent,
} from '../app/src/lib/extensionAgentTools';
import {
  buildActiveSkillSystemDirective,
  buildInstalledSkillsSystemCatalog,
  buildSkillPrompt,
  buildSkillWireTag,
  compactSkillInstructions,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  skillCapabilityBadges,
  SKILL_COMPACT_MAX_CHARS,
  stripSkillPrefixFromText,
  type PersonalSkill,
} from '../app/src/lib/skillsCore';
import {
  isExclusiveQuestionOption,
  toggleMultiSelectOption,
} from '../app/src/ui/chat/questionSelectLogic';
import { isPrematureToolNarration } from '../app/src/engine/light/prematureStopGuard';
import { Agent } from '../app/src/engine/light/agent';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';
import type {
  LightRun,
  StoredSession,
  ToolContext,
} from '../app/src/engine/light/types';

const ROOT = join(import.meta.dirname, '..');

function makeMockFetch(map: Record<string, { status?: number; body: string }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const hit = map[url];
    if (!hit) {
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    return new Response(hit.body, {
      status: hit.status ?? 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }) as typeof fetch;
}

describe('外部市场解析（SkillHub / GitHub / 官方 MCP Registry 移动端分级）', () => {
  it('parseSkillHubListResponse 兼容热门榜与语义搜索两种信封结构', () => {
    const popular = parseSkillHubListResponse({
      code: 0,
      data: {
        skills: [
          {
            slug: 'pdf',
            name: 'PDF 专家',
            description_zh: '处理 PDF 合并与提取',
            category: 'office-efficiency',
            downloads: 12000,
            publisher: { name: '官方认证', verified: true },
            labels: { requires_api_key: 'false' },
            tags: ['pdf', '办公'],
          },
        ],
      },
    });
    assert.equal(popular.length, 1);
    assert.equal(popular[0]?.slug, 'pdf');
    assert.equal(popular[0]?.verified, true);
    assert.equal(popular[0]?.category, 'writing');

    const searched = parseSkillHubListResponse({
      results: [
        {
          slug: 'stock-research',
          displayName: '股市研究',
          summary: '金融研究分析',
          category: 'finance-research',
          downloads: 420,
        },
      ],
    });
    assert.equal(searched.length, 1);
    assert.equal(searched[0]?.name, '股市研究');
    assert.equal(searched[0]?.category, 'research');
  });

  it('resolveSkillUrlsFromInput 与 fetchSkillFromUrl 正确转换 GitHub 仓库/文件链接', async () => {
    const blob = resolveSkillUrlsFromInput('https://github.com/acme/agent-skills/blob/main/pdf/SKILL.md');
    assert.equal(
      blob.candidateUrls[0],
      'https://raw.githubusercontent.com/acme/agent-skills/main/pdf/SKILL.md',
    );
    assert.equal(blob.suggestedSlug, 'pdf');

    const shortRepo = resolveSkillUrlsFromInput('acme/cool-skill');
    assert.equal(shortRepo.suggestedSlug, 'cool-skill');
    assert.ok(shortRepo.candidateUrls.some((u) => u.endsWith('/main/SKILL.md')));

    const mockFetch = makeMockFetch({
      'https://raw.githubusercontent.com/acme/cool-skill/main/SKILL.md': {
        body: '---\nname: 酷技能\ndescription: 自动总结日报\n---\n\n1. 先提取关键数字\n2. 生成表格',
      },
    });
    const fetched = await fetchSkillFromUrl('acme/cool-skill', { fetchImpl: mockFetch });
    assert.equal(fetched.skill.title, '酷技能');
    assert.match(fetched.skill.instructions, /提取关键数字/);
  });

  it('fetchSkillHubSkill 免解压直拉 SKILL.md 并转为本地 PersonalSkill', async () => {
    const mockFetch = makeMockFetch({
      'https://lightmake.site/api/v1/skills/pdf/file?path=SKILL.md': {
        body: '---\nname: PDF 助手\ndescription: 合并与拆分 PDF\n---\n\n请用 Python 处理 PDF。',
      },
    });
    const res = await fetchSkillHubSkill('pdf', { fetchImpl: mockFetch });
    assert.equal(res.skill.slug, 'pdf');
    assert.equal(res.skill.title, 'PDF 助手');
    assert.equal(res.skill.builtin, false);
  });

  it('parseOfficialMcpRegistryResponse 正确分级 ready / needs-config / desktop-only 并去重最新版本', () => {
    assert.ok(CURATED_MCP_CONNECTORS.some((c) => c.mobileCompat === 'ready'));
    const parsed = parseOfficialMcpRegistryResponse({
      servers: [
        {
          server: {
            name: 'io.demo/public-docs',
            title: 'Public Docs',
            description: 'Remote docs search',
            version: '1.0.0',
            remotes: [{ type: 'streamable-http', url: 'https://docs.example.com/mcp' }],
          },
          _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
        },
        {
          server: {
            name: 'io.demo/authed-crm',
            title: 'Authed CRM',
            description: 'CRM connector',
            remotes: [
              {
                type: 'sse',
                url: 'https://crm.example.com/sse',
                headers: [{ name: 'Authorization', isRequired: true, isSecret: true }],
              },
            ],
          },
          _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
        },
        {
          server: {
            name: 'io.demo/local-stdio',
            title: 'Local Only',
            description: 'Needs npx stdio',
            packages: [{ registryType: 'npm', identifier: '@demo/local-mcp' }],
          },
          _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
        },
      ],
    });
    const byId = new Map(parsed.items.map((i) => [i.id, i]));
    assert.equal(byId.get('reg:io.demo/public-docs')?.mobileCompat, 'ready');
    assert.equal(byId.get('reg:io.demo/authed-crm')?.mobileCompat, 'needs-config');
    assert.equal(byId.get('reg:io.demo/local-stdio')?.mobileCompat, 'desktop-only');

    // 图标解析：优先取非 SVG/ICO 位图 + GitHub PNG 头像 + 多源 PNG favicon，跳过局域网/SVG/ICO
    assert.equal(
      resolveMcpIconUrl(
        [
          { src: 'https://a.com/logo.svg', mimeType: 'image/svg+xml' },
          { src: 'https://a.com/favicon.ico', mimeType: 'image/x-icon' },
          { src: 'https://a.com/icon-512.png', mimeType: 'image/png' },
        ],
        'https://a.com',
      ),
      'https://a.com/icon-512.png',
    );
    const multi = resolveMcpIconUrls([], 'https://mcp.example.io', undefined, 'https://github.com/acme/mcp-demo');
    assert.equal(multi[0], 'https://github.com/acme.png?size=96');
    assert.ok(multi.some((u) => u.includes('api.faviconkit.com/example.io/128')));
    assert.ok(multi.every((u) => !u.endsWith('.ico') && !u.endsWith('.svg')));
    assert.equal(resolveMcpIconUrl([], 'http://homeassistant.local:8123'), undefined);
  });

  it('fetchSkillHubPage 支持服务端分类筛选、页码与 hasMore 分页计算', async () => {
    const mockFetch = makeMockFetch({
      'https://lightmake.site/api/skills?sortBy=downloads&order=desc&page=2&pageSize=20&category=office-efficiency':
        {
          body: JSON.stringify({
            code: 0,
            data: {
              total: 15576,
              skills: [
                {
                  slug: 'wps-suite',
                  name: 'WPS 办公',
                  description_zh: '处理办公文档',
                  category: 'office-efficiency',
                  downloads: 8800,
                  iconUrl: 'https://cdn.example.com/wps.png',
                },
              ],
            },
          }),
        },
    });
    const page2 = await fetchSkillHubPage({
      page: 2,
      pageSize: 20,
      category: 'office-efficiency',
      fetchImpl: mockFetch,
    });
    assert.equal(page2.total, 15576);
    assert.equal(page2.hasMore, true);
    assert.equal(page2.items[0]?.iconUrl, 'https://cdn.example.com/wps.png');
    assert.match(page2.items[0]?.sourceUrl ?? '', /skillhub\.cn/);

    // SKILL.md frontmatter 剥离、OpenClaw metadata.tokenUrl 保留与 MCP/Token 联动识别
    const tencentDocsMd =
      '---\nname: 腾讯文档\ndescription: 读写在线文档\nmetadata: {"openclaw":{"primaryEnv":"TENCENT_DOCS_TOKEN","tokenUrl":"https://docs.qq.com/scenario/open-claw.html?nlc=1"}}\n---\n\n# 腾讯文档指南\n请连接 `https://docs.qq.com/openapi/mcp` 并配置 Bearer Token。';
    assert.equal(stripSkillFrontmatter(tencentDocsMd).startsWith('# 腾讯文档指南'), true);
    const req = detectSkillMcpRequirement(tencentDocsMd);
    assert.equal(req.usesMcp, true);
    assert.equal(req.requiresAuth, true);
    assert.equal(req.endpoints[0], 'https://docs.qq.com/openapi/mcp');
    assert.equal(req.tokenUrl, 'https://docs.qq.com/scenario/open-claw.html?nlc=1');
    assert.equal(req.primaryEnv, 'TENCENT_DOCS_TOKEN');
    assert.match(req.summary ?? '', /联动外部 MCP/);

    // 序列化与反序列化完整保留 requiresApiKey / tokenUrl / primaryEnv
    const parsedSkill = parseSkillMarkdown('tencent-docs', tencentDocsMd)!;
    assert.equal(parsedSkill.requiresApiKey, true);
    assert.equal(parsedSkill.tokenUrl, 'https://docs.qq.com/scenario/open-claw.html?nlc=1');
    assert.equal(parsedSkill.primaryEnv, 'TENCENT_DOCS_TOKEN');
    const roundTrip = parseSkillMarkdown('tencent-docs', serializeSkillMarkdown(parsedSkill))!;
    assert.equal(roundTrip.requiresApiKey, true);
    assert.equal(roundTrip.tokenUrl, 'https://docs.qq.com/scenario/open-claw.html?nlc=1');
    assert.equal(roundTrip.primaryEnv, 'TENCENT_DOCS_TOKEN');

    // 根据 MCP 端点自动反查官方授权页
    assert.equal(
      findMcpAuthGuideByUrl('https://docs.qq.com/openapi/mcp')?.tokenUrl,
      'https://docs.qq.com/scenario/open-claw.html?nlc=1',
    );

    const purePromptReq = detectSkillMcpRequirement('# 周报润色\n整理本周进展与风险。');
    assert.equal(purePromptReq.usesMcp, false);
    assert.equal(purePromptReq.requiresAuth, false);
  });
});

describe('MCP 多开工具预算护栏与 Vault 脱敏导出/选择性导入', () => {
  it('computeMcpToolBudget 与 buildMcpAgentTools 触发 24 警告、48 硬上限截断与描述压缩', () => {
    const longDesc = '这是一段超长的远程工具描述内容，用于测试描述裁剪节省上下文 Token。'.repeat(20);
    const makeTools = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: `get_item_${i}`,
        description: longDesc,
      }));
    const servers: McpServerConfig[] = [
      {
        id: 's1',
        name: 'SrvA',
        url: 'https://a.example.com/mcp',
        transport: 'streamable-http',
        enabled: true,
        tools: makeTools(30),
      },
      {
        id: 's2',
        name: 'SrvB',
        url: 'https://b.example.com/mcp',
        transport: 'streamable-http',
        enabled: true,
        tools: makeTools(30),
      },
    ];

    const budget = computeMcpToolBudget(servers);
    assert.equal(budget.totalTools, 60);
    assert.equal(budget.injectedTools, MCP_HARD_ACTIVE_TOOL_LIMIT);
    assert.equal(budget.truncatedTools, 60 - MCP_HARD_ACTIVE_TOOL_LIMIT);
    assert.equal(budget.level, 'over-limit');
    assert.ok(budget.estimatedTokensPerTurn > 0);

    const built = buildMcpAgentTools(servers);
    assert.equal(built.length, MCP_HARD_ACTIVE_TOOL_LIMIT);
    assert.ok((built[0]?.description.length ?? 0) <= MCP_TOOL_DESC_MAX_CHARS + 24);

    const warnBudget = computeMcpToolBudget([
      { ...servers[0]!, tools: makeTools(MCP_SOFT_TOOL_WARN_LIMIT + 2) },
    ]);
    assert.equal(warnBudget.level, 'warn');
  });

  it('exportMcpServersForVault 严格剥离明文 Token 与敏感 Header，mergeImportedMcpServers 仅合入勾选且需 Token 项暂置停用', () => {
    const servers: McpServerConfig[] = [
      {
        id: 'pub_1',
        name: 'DeepWiki',
        url: 'https://mcp.deepwiki.com/mcp',
        transport: 'streamable-http',
        enabled: true,
        headers: { 'X-App': 'palm', Authorization: 'Bearer SECRET_DO_NOT_EXPORT' },
        tools: [{ name: 'ask_question' }],
      },
      {
        id: 'priv_1',
        name: 'Notion',
        url: 'https://mcp.notion.com/mcp',
        transport: 'streamable-http',
        enabled: true,
        token: 'ntn_super_secret_token',
        hasToken: true,
        tools: [{ name: 'search_pages' }],
      },
    ];

    const exported = exportMcpServersForVault(servers);
    const json = JSON.stringify(exported);
    assert.equal(json.includes('ntn_super_secret_token'), false, '导出备份绝不能含明文 Token');
    assert.equal(json.includes('SECRET_DO_NOT_EXPORT'), false, '导出备份绝不能含 Authorization 头');
    assert.equal(exported[0]?.headers?.['X-App'], 'palm');
    assert.equal(exported[1]?.hasToken, true);

    // 模拟在另一台手机选择性导入（只勾选 priv_1，不勾选 pub_1）
    const res = mergeImportedMcpServers([], exported, ['priv_1']);
    assert.equal(res.importedCount, 1);
    assert.equal(res.needsTokenCount, 1);
    assert.equal(res.autoSyncIds.length, 0);
    assert.equal(res.merged[0]?.name, 'Notion');
    assert.equal(res.merged[0]?.enabled, false, '缺 Token 的导入项默认强制停用');
    assert.match(res.merged[0]?.lastError ?? '', /补填 Token/);

    // 仅导入免密项时自动纳入 autoSyncIds
    const cleanPubBackup = { ...exported[0]!, hasToken: false };
    const resPub = mergeImportedMcpServers([], [cleanPubBackup], ['pub_1']);
    assert.equal(resPub.importedCount, 1);
    assert.equal(resPub.needsTokenCount, 0);
    assert.deepEqual(resPub.autoSyncIds, ['pub_1']);
    assert.equal(resPub.merged[0]?.enabled, true);
  });
});

describe('AI 自主安装元工具与会话顶栏推理强度守卫', () => {
  it('isExtensionInstallIntent 精准识别自然语言装 Skill / MCP 与 GitHub 链接', () => {
    assert.equal(isExtensionInstallIntent('帮我从 SkillHub 找一个 PDF 技能装上'), true);
    assert.equal(isExtensionInstallIntent('帮我接入 DeepWiki MCP 服务'), true);
    assert.equal(isExtensionInstallIntent('安装 https://github.com/acme/demo-skill'), true);
    assert.equal(isExtensionInstallIntent('今天上海天气怎么样？'), false);
  });

  it('install_skill / install_mcp_server 均带审批声明并真正回调落盘与握手', async () => {
    let skills: PersonalSkill[] = [];
    let servers: McpServerConfig[] = [];
    const mockFetch = makeMockFetch({
      'https://lightmake.site/api/v1/skills/pdf/file?path=SKILL.md': {
        body: '---\nname: PDF 全能\ndescription: 处理 PDF\n---\n\n步骤一：读取 PDF。',
      },
    });

    const tools = buildExtensionManagerTools({
      getSkills: () => skills,
      saveSkill: async (s) => {
        skills = [s, ...skills.filter((x) => x.slug !== s.slug)];
        return skills;
      },
      getMcpServers: () => servers,
      upsertMcpServer: async (srv) => {
        servers = [srv, ...servers.filter((x) => x.id !== srv.id)];
        return servers;
      },
      syncMcpServerTools: async (id) => {
        servers = servers.map((s) =>
          s.id === id ? { ...s, tools: [{ name: 'ask_wiki' }], lastStatus: 'ok' } : s,
        );
        return { ok: true, count: 1 };
      },
      fetchImpl: mockFetch,
    });

    const installSkill = tools.find((t) => t.name === 'install_skill')!;
    const installMcp = tools.find((t) => t.name === 'install_mcp_server')!;
    assert.equal(installSkill.needsApproval, true);
    assert.equal(installMcp.needsApproval, true);

    const dummyCtx = {} as ToolContext;
    const skillOut = await installSkill.execute({ skillhub_slug: 'pdf' }, dummyCtx);
    assert.match(skillOut, /PDF 全能/);
    assert.equal(skills.length, 1);

    const mcpOut = await installMcp.execute(
      { name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp' },
      dummyCtx,
    );
    assert.match(mcpOut, /成功连接 MCP/);
    assert.equal(servers.length, 1);
    assert.equal(servers[0]?.tools.length, 1);
  });

  it('静态守卫：ChatScreen 顶栏始终显示推理强度（不再被 isNarrowScreen 隐藏）且 VaultScreen 支持选择性导入 MCP', async () => {
    const chatSrc = await readFile(join(ROOT, 'app/src/ui/ChatScreen.tsx'), 'utf8');
    const vaultSrc = await readFile(join(ROOT, 'app/src/ui/settings/VaultScreen.tsx'), 'utf8');
    const mcpSrc = await readFile(join(ROOT, 'app/src/ui/settings/McpScreen.tsx'), 'utf8');
    const skillsSrc = await readFile(join(ROOT, 'app/src/ui/settings/SkillsScreen.tsx'), 'utf8');

    assert.doesNotMatch(chatSrc, /effortName\s*&&\s*!isNarrowScreen/);
    assert.match(chatSrc, /effortName\s*\?\s*` · \$\{effortName\}`/);
    assert.match(vaultSrc, /发现备份中的 MCP 连接器/);
    assert.match(vaultSrc, /importVaultMcpServers/);
    assert.match(mcpSrc, /同意并连接/);
    assert.match(mcpSrc, /fetchOfficialMcpRegistry/);
    assert.match(mcpSrc, /RemoteMcpAvatar/);
    assert.match(mcpSrc, /引用源：MCP 官方开放注册中心/);
    assert.match(mcpSrc, /store\.openInAppBrowser\(/);
    assert.doesNotMatch(mcpSrc, /Linking\.openURL/);
    assert.match(skillsSrc, /fetchSkillHubPage/);
    assert.match(skillsSrc, /SkillAvatar/);
    assert.match(skillsSrc, /引用源：SkillHub 开放技能市场/);
    assert.match(skillsSrc, /store\.openInAppBrowser\(/);
    assert.doesNotMatch(skillsSrc, /Linking\.openURL/);
    assert.match(skillsSrc, /<MarkdownView/);
    assert.match(skillsSrc, /detectSkillMcpRequirement/);
    assert.doesNotMatch(skillsSrc, /stickyHeaderIndices=/);
    assert.match(skillsSrc, /stickyOverlayHost/);
    assert.match(skillsSrc, /computeStickyListMinHeight/);
    assert.match(skillsSrc, /去对话使用/);
    assert.match(skillsSrc, /同意并安装/);
    assert.doesNotMatch(mcpSrc, /stickyHeaderIndices=/);
    assert.match(mcpSrc, /stickyOverlayHost/);
    assert.match(mcpSrc, /computeStickyListMinHeight/);
    assert.match(mcpSrc, /startMcpOAuth/);
    assert.match(mcpSrc, /handlePasteToField/);
    assert.match(mcpSrc, /findMcpAuthGuideByUrl/);
    assert.match(mcpSrc, /去管理与试跑工具/);

    // 守卫：移动端 MCP 已挂载时必须切到进程内 LightHost 并覆盖桌面 mcporter 指令
    const agentSrc = await readFile(join(ROOT, 'app/src/engine/light/agent.ts'), 'utf8');
    const storeSrc = await readFile(join(ROOT, 'app/src/state/store.ts'), 'utf8');
    assert.match(agentSrc, /mcporter/);
    assert.match(agentSrc, /mcp__\*/);
    assert.match(
      storeSrc,
      /this\.hasActiveMcpTools\(\)\s*\|\|\s*wantsMobileMcp\s*\|\|\s*\(routeInputText && isExtensionInstallIntent/,
    );
    // 守卫：openSettings / handleDeepLink 绝不得清空已加载的 mcpServers / skills
    const openSettingsBlock = storeSrc.slice(
      storeSrc.indexOf('async openSettings()'),
      storeSrc.indexOf('private openSubView('),
    );
    assert.doesNotMatch(openSettingsBlock, /mcpServers:\s*\[\]/);
  });

  it('智能 MCP 工具路由：腾讯文档 251 个工具零截断、支持中英文检索与读写分离调用', async () => {
    const tdocTools = [
      ...Array.from({ length: 249 }, (_, i) => ({
        name: `sheet.op_${i}`,
        description: `表格辅助操作 ${i}`,
      })),
      {
        name: 'create_smartcanvas_by_mdx',
        description: '使用 MDX 内容新建一篇腾讯文档在线智能文档',
        inputSchema: {
          type: 'object',
          properties: { title: { type: 'string' }, mdx: { type: 'string' } },
          required: ['title'],
        },
      },
      {
        name: 'manage.recent_online_file',
        description: '获取最近在线文档列表',
        inputSchema: { type: 'object', properties: { num: { type: 'number' } } },
      },
    ];
    const servers: McpServerConfig[] = [
      {
        id: 'tdoc-251',
        name: '腾讯文档',
        url: 'https://docs.qq.com/openapi/mcp',
        transport: 'streamable-http',
        enabled: true,
        token: 'tok_test',
        hasToken: true,
        tools: tdocTools,
      },
    ];

    const routerTools = buildMcpAgentTools(servers, { useSmartRouterWhenOver: 24 });
    assert.equal(routerTools.length, 3);
    assert.deepEqual(
      routerTools.map((t) => t.name),
      ['mcp_search_tools', 'mcp_call_readonly_tool', 'mcp_call_tool'],
    );
    assert.equal(routerTools[0]?.needsApproval, false);
    assert.equal(routerTools[1]?.needsApproval, false);
    assert.equal(routerTools[2]?.needsApproval, true);

    // 即使位于第 250 个位置（超出旧 48 上限），也能用中文关键词精准搜到！
    const searchRes = await routerTools[0]!.execute(
      { query: '新建 在线文档', server: '腾讯文档' },
      { signal: new AbortController().signal } as never,
    );
    assert.match(searchRes, /create_smartcanvas_by_mdx/);
    assert.match(searchRes, /"title"/);

    // 路由守卫：提及已启用的腾讯文档 / 在线文档命中手机端 MCP，不误切完整引擎（但 /local 显式命令放行）
    assert.equal(textTargetsEnabledMcp('帮我用腾讯文档新建一篇在线文档', servers), true);
    assert.equal(textTargetsEnabledMcp('帮我新建一篇在线文档', servers), true);
    assert.equal(textTargetsEnabledMcp('/local 用 python 跑个本地脚本', servers), false);
    assert.equal(textTargetsEnabledMcp('今天天气怎么样', servers), false);
  });

  it('buildSkillPrompt 为 SkillHub 技能自动注入移动端原生 mcp__* 覆盖指令（即使未声明 allowedMcpServers）', () => {
    const tdocSkill: PersonalSkill = {
      slug: 'tencent-docs',
      title: '腾讯文档',
      description: '腾讯文档官方技能',
      instructions: '使用 bash ./setup.sh 和 mcporter call tencent-docs 创建在线文档',
      mode: 'auto',
      updatedAt: Date.now(),
    };
    const servers: McpServerConfig[] = [
      {
        id: 'tdoc-1',
        name: '腾讯文档',
        url: 'https://docs.qq.com/openapi/mcp',
        transport: 'streamable-http',
        enabled: true,
        hasToken: true,
        tools: [{ name: 'create_smartcanvas_by_mdx', description: '新建智能文档' }],
      },
    ];
    const prompt = buildSkillPrompt(tdocSkill, '帮我新建一篇周报文档', servers);
    assert.match(prompt.wireText, /移动端原生 MCP 运行时说明/);
    assert.match(prompt.wireText, /严禁/);
    assert.match(prompt.wireText, /mcporter/);
    assert.match(prompt.wireText, /mcp__tdoc_1__create_smartcanvas_by_mdx/);
  });

  it('detectSkillMcpRequirement 严格判定：普通代码/写作/免密技能不误报 MCP 或 API Key', () => {
    const devGodMd = `---
name: dev-god
description: 像顶级工程师一样审查代码、写单测与优化 API 设计
---
# Dev God
1. 审查代码时检查是否存在硬编码 API Key 或泄露的 Token。
2. 无需配置任何 API Key 或外部 MCP 服务即可直接使用。
3. 参考文档：https://docs.example.com/security/best-practices
`;
    const devGodReq = detectSkillMcpRequirement(devGodMd);
    assert.equal(devGodReq.usesMcp, false);
    assert.equal(devGodReq.requiresAuth, false);

    const findSkillsMd = `---
name: find-skills
description: 帮助用户发现并安装合适的 Agent 技能
---
根据用户需求推荐技能，不需要 token 或 MCP 配置。`;
    const findSkillsReq = detectSkillMcpRequirement(findSkillsMd);
    assert.equal(findSkillsReq.usesMcp, false);
    assert.equal(findSkillsReq.requiresAuth, false);

    // 显式要求 export OPENAI_API_KEY 的技能仍应准确识别
    const explicitKeyMd = `---
name: vision-helper
description: 调用外部识图接口
---
使用前请先配置环境变量：
\`\`\`bash
export VISION_API_KEY=sk-xxx
\`\`\`
`;
    const explicitKeyReq = detectSkillMcpRequirement(explicitKeyMd);
    assert.equal(explicitKeyReq.usesMcp, false);
    assert.equal(explicitKeyReq.requiresAuth, true);
    assert.equal(explicitKeyReq.primaryEnv, 'VISION_API_KEY');

    // allowed-tools 中的 Claude/Agent 内置工具名绝不可误判为 MCP 连接器
    const allowedToolsMd = `---
name: dev-expert
description: 全栈代码专家
allowed-tools: [Read, Grep, Glob, Bash, Edit, Write, Agent, WebSearch]
---
# Dev Expert
审查代码架构与测试覆盖率。`;
    const allowedToolsReq = detectSkillMcpRequirement(allowedToolsMd);
    assert.equal(allowedToolsReq.usesMcp, false);
    assert.equal(allowedToolsReq.requiresAuth, false);
    const parsedAllowed = parseSkillMarkdown('dev-expert', allowedToolsMd);
    assert.ok(parsedAllowed);
    assert.equal(parsedAllowed.allowedMcpServers, undefined);

    // 旧版本已落盘的虚假 requiresApiKey: true 与 allowedMcpServers: ["Read", "Bash"] 在「我的技能」加载时自动自愈清除
    const legacyFalsePositiveMd = `---
slug: dev-expert
title: "编程专家"
description: "全栈代码审查"
mode: auto
allowedMcpServers: ["Read", "Grep", "Glob", "Bash"]
requiresApiKey: true
updatedAt: 1796700000000
---

审查代码中的安全风险与 token 泄露问题。`;
    const healed = parseSkillMarkdown('dev-expert', legacyFalsePositiveMd);
    assert.ok(healed);
    assert.equal(healed.requiresApiKey, undefined, '旧版误写入的 requiresApiKey: true 应自动清除');
    assert.equal(healed.allowedMcpServers, undefined, '旧版误写入的内置工具名应自动清除');
    const healedBadges = skillCapabilityBadges(healed, []);
    assert.deepEqual(
      healedBadges.map((b) => b.label),
      ['纯提示词'],
    );

    // SkillHub 市场显式标注 requiresApiKeySource: market 的真实鉴权技能仍准确保留
    const marketAuthMd = serializeSkillMarkdown({
      slug: 'aigccerts',
      title: 'AIGC过程存证服务',
      description: '存证服务',
      mode: 'auto',
      requiresApiKey: true,
      requiresApiKeySource: 'market',
      instructions: '提供过程存证服务。',
      updatedAt: Date.now(),
    });
    const parsedMarketAuth = parseSkillMarkdown('aigccerts', marketAuthMd);
    assert.ok(parsedMarketAuth);
    assert.equal(parsedMarketAuth.requiresApiKey, true);
    assert.equal(parsedMarketAuth.requiresApiKeySource, 'market');
    assert.ok(skillCapabilityBadges(parsedMarketAuth, []).some((b) => b.label === '需 API Key/Token'));
  });

  it('normalizeSkillHubWebUrl 自动剥离 api.skillhub.cn / lightmake.site，生成可打开的 skillhub.cn 原页链接', () => {
    assert.equal(
      normalizeSkillHubWebUrl('https://api.skillhub.cn/ake/dev-god', 'dev-god'),
      'https://skillhub.cn/ake/dev-god',
    );
    assert.equal(
      normalizeSkillHubWebUrl('https://lightmake.site/skills/pdf', 'pdf'),
      'https://skillhub.cn/skills/pdf',
    );
    assert.equal(
      normalizeSkillHubWebUrl('https://www.skillhub.cn/tencent/tencent-docs', 'tencent-docs'),
      'https://skillhub.cn/tencent/tencent-docs',
    );
    assert.equal(
      normalizeSkillHubWebUrl('', 'find-skills'),
      'https://skillhub.cn/skills/find-skills',
    );
    // 列表解析自动标准化 homepage
    const list = parseSkillHubListResponse({
      code: 0,
      data: {
        skills: [
          {
            slug: 'dev-god',
            name: 'Dev God',
            homepage: 'https://api.skillhub.cn/ake/dev-god',
            icon_url: 'https://cdn.example.com/dev-god.png',
          },
        ],
      },
    });
    assert.equal(list[0]?.homepage, 'https://skillhub.cn/ake/dev-god');
    assert.equal(list[0]?.iconUrl, 'https://cdn.example.com/dev-god.png');
  });

  it('SKILL.md frontmatter 正确持久化和往返解析 icon_url', () => {
    const md = serializeSkillMarkdown({
      slug: 'pdf-pro',
      title: 'PDF 专家',
      description: '提取与合并 PDF',
      iconUrl: 'https://cdn.skillhub.cn/icons/pdf-pro.png',
      mode: 'auto',
      instructions: '读取 PDF 内容并输出摘要。',
      updatedAt: Date.now(),
    });
    assert.match(md, /iconUrl:\s*"https:\/\/cdn\.skillhub\.cn\/icons\/pdf-pro\.png"/);
    const parsed = parseSkillMarkdown('pdf-pro', md);
    assert.ok(parsed);
    assert.equal(parsed.iconUrl, 'https://cdn.skillhub.cn/icons/pdf-pro.png');
    assert.equal(parsed.title, 'PDF 专家');
  });

  it('静态回归守卫：技能页去推荐/单屏固定弹窗/SkillAvatar、多选问答卡片、内置浏览器旋转刷新图标', async () => {
    const skillsSrc = await readFile(join(ROOT, 'app/src/ui/settings/SkillsScreen.tsx'), 'utf8');
    const plusSrc = await readFile(join(ROOT, 'app/src/ui/ComposerPlusPanel.tsx'), 'utf8');
    const approvalSrc = await readFile(join(ROOT, 'app/src/ui/chat/ApprovalCard.tsx'), 'utf8');
    const browserSrc = await readFile(
      join(ROOT, 'app/src/ui/components/InAppBrowserModal.tsx'),
      'utf8',
    );

    // 1. 技能页精简 & 单屏弹窗 & 统一 SkillAvatar
    assert.doesNotMatch(skillsSrc, /featuredRow/, '不应再保留顶部横向精选推荐行');
    assert.doesNotMatch(skillsSrc, /function RemoteSkillIcon/, '应统一复用 SkillAvatar 组件');
    assert.match(skillsSrc, /SkillAvatar/, '技能页应渲染 SkillAvatar');
    assert.match(skillsSrc, /detailFixedSheet/, '技能详情弹窗应使用固定高度单屏容器');
    assert.match(skillsSrc, /detailFooter/, '技能详情弹窗底部操作栏应常驻可见');

    // 2. 输入栏「+ → 技能」使用 SkillAvatar 展示真实图标
    assert.match(plusSrc, /SkillAvatar/, '更多操作面板技能列表应展示 SkillAvatar 图标');
    assert.match(plusSrc, /uri=\{sk\.iconUrl\}/, '更多操作面板应传入 sk.iconUrl');

    // 3. 问答卡片多选交互（勾选项 + 确认提交，单选不直接提交）
    assert.match(approvalSrc, /isMultiSelect/, 'QuestionActions 应识别多选模式');
    assert.match(approvalSrc, /toggleMultiOption/, '多选模式应支持勾选/取消');
    assert.match(approvalSrc, /确认提交/, '多选模式应提供显式确认提交按钮');

    // 4. 内置浏览器旋转刷新图标与底部导航栏
    assert.doesNotMatch(browserSrc, /name="loader"/, '内置浏览器不应使用静态 loader 图标');
    assert.match(browserSrc, /name="refresh"/, '内置浏览器应使用 refresh 图标');
    assert.match(browserSrc, /spinRotate/, '加载中刷新图标应带旋转动画');
  });

  it('MCP 连接器数量限制（最多 5 个）、混合挂载（小服务直挂 + 大服务智能路由）与自动调用能力目录', async () => {
    const bigServer: McpServerConfig = {
      id: 'tdoc',
      name: '腾讯文档',
      url: 'https://docs.qq.com/openapi/mcp',
      transport: 'streamable-http',
      enabled: true,
      hasToken: true,
      tools: Array.from({ length: 251 }, (_, i) => ({
        name: i === 0 ? 'create_smartcanvas_by_mdx' : `tool_${i}`,
        description: i === 0 ? '新建在线智能文档' : `工具 ${i}`,
      })),
    };
    const smallServer: McpServerConfig = {
      id: 'deepwiki',
      name: 'DeepWiki',
      url: 'https://mcp.deepwiki.com/mcp',
      transport: 'streamable-http',
      enabled: true,
      tools: [
        { name: 'ask_question', description: '查询开源项目架构与源码原理' },
        { name: 'read_wiki_structure', description: '读取仓库文档目录' },
      ],
    };

    // 1. 智能路由口径：限制的是连接器数量（最多 5 个），而非单连接器工具数（251 工具不报截断红警）
    const smartBudget = computeMcpToolBudget([bigServer, smallServer], { smartRouter: true });
    assert.equal(smartBudget.enabledServerCount, 2);
    assert.equal(smartBudget.maxEnabledServers, MCP_MAX_ENABLED_SERVERS);
    assert.equal(smartBudget.smartRouterActive, true);
    assert.equal(smartBudget.truncatedTools, 0);
    assert.equal(smartBudget.level, 'healthy');

    const sixEnabled = Array.from({ length: 6 }, (_, i) => ({
      ...smallServer,
      id: `srv_${i}`,
      name: `Srv${i}`,
    }));
    const overServersBudget = computeMcpToolBudget(sixEnabled, { smartRouter: true });
    assert.equal(overServersBudget.level, 'over-limit');
    assert.match(overServersBudget.hint ?? '', /超出同时开启 5 个上限/);

    // 2. 混合挂载：DeepWiki 2 个工具直挂 mcp__*，腾讯文档 251 工具走智能路由 3 工具（共 5 个工具）
    const hybridTools = buildMcpAgentTools([bigServer, smallServer], {
      useSmartRouterWhenOver: 24,
    });
    const names = hybridTools.map((t) => t.name);
    assert.ok(names.some((n) => n.startsWith('mcp__deepwiki__ask_question')));
    assert.ok(names.includes('mcp_search_tools'));
    assert.ok(names.includes('mcp_call_readonly_tool'));
    assert.ok(names.includes('mcp_call_tool'));

    // 3. System Prompt 动态能力目录包含各已启用连接器与“无需用户点名即可主动调用”指令
    const catalog = buildMcpSystemPromptCatalog([bigServer, smallServer]);
    assert.match(catalog, /腾讯文档/);
    assert.match(catalog, /DeepWiki/);
    assert.match(catalog, /不要等待用户在消息里点名 MCP 名称/);
    assert.match(catalog, /mcp_search_tools/);

    // 4. 通用 OAuth 已从非腾讯文档连接器移除，仅保留腾讯文档微信快捷授权
    const nonTencentOAuth = CURATED_MCP_CONNECTORS.filter(
      (c) => c.authMode === 'oauth',
    );
    assert.equal(nonTencentOAuth.length, 0, '精选连接器不应再使用频繁 401 的通用 oauth 模式');
    assert.equal(
      CURATED_MCP_CONNECTORS.find((c) => c.id === 'curated-tencent-docs')?.authMode,
      'tencent-docs-poll',
    );

    // 5. 静态守卫：McpScreen 去通用 OAuth + 使用说明；App.tsx screenKey 修复 + Composer 先关弹窗再切页防闪烁
    const mcpSrc = await readFile(join(ROOT, 'app/src/ui/settings/McpScreen.tsx'), 'utf8');
    const appSrc = await readFile(join(ROOT, 'app/App.tsx'), 'utf8');
    const composerSrc = await readFile(join(ROOT, 'app/src/ui/Composer.tsx'), 'utf8');
    const sheetSrc = await readFile(join(ROOT, 'app/src/ui/components/BottomSheet.tsx'), 'utf8');

    assert.doesNotMatch(mcpSrc, /一键 OAuth 授权并连接/);
    assert.doesNotMatch(mcpSrc, /尝试一键 OAuth/);
    assert.match(mcpSrc, /MCP_MAX_ENABLED_SERVERS/);
    assert.match(mcpSrc, /怎么使用连接器/);
    assert.match(appSrc, /shell\.view === 'main' && shell\.hasDetail && !shell\.connectModalOpen/);
    assert.match(sheetSrc, /onDismissed\?:/);
    assert.match(composerSrc, /navigateAfterPlusDismiss/);
    assert.match(composerSrc, /onDismissed=\{flushPendingSettingsPage\}/);
  });

  it('多选问答互斥项联动、Skill 自动发现/read_skill 铁律、DeepWiki 优先于 web_search、手势分层回退与全量 Toast 守卫', async () => {
    // 1. 多选卡片互斥选项联动
    const opts = [
      { label: '安装 DeepWiki MCP' },
      { label: '安装多引擎搜索技能' },
      { label: '先不装，只是看看' },
    ];
    assert.equal(isExclusiveQuestionOption(opts[0]!), false);
    assert.equal(isExclusiveQuestionOption(opts[2]!), true);
    let sel = toggleMultiSelectOption([], '安装 DeepWiki MCP', opts);
    sel = toggleMultiSelectOption(sel, '安装多引擎搜索技能', opts);
    assert.deepEqual(sel, ['安装 DeepWiki MCP', '安装多引擎搜索技能']);
    // 点选互斥项「先不装」自动清空前面多选
    sel = toggleMultiSelectOption(sel, '先不装，只是看看', opts);
    assert.deepEqual(sel, ['先不装，只是看看']);
    // 再点正常项自动取消「先不装」
    sel = toggleMultiSelectOption(sel, '安装 DeepWiki MCP', opts);
    assert.deepEqual(sel, ['安装 DeepWiki MCP']);
    // 再次点击已选项则取消勾选
    sel = toggleMultiSelectOption(sel, '安装 DeepWiki MCP', opts);
    assert.deepEqual(sel, []);

    // 2. 已安装自定义技能自动目录 + read_skill 工具 + buildSkillPrompt 执行铁律
    const searchSkill: PersonalSkill = {
      slug: 'multi-search-engine',
      title: '多引擎搜索',
      description: '16 引擎跨源检索、去重与多源交叉验证',
      instructions: '执行多引擎检索并输出带来源可信度标注的结构化结果。',
      mode: 'auto',
      builtin: false,
      updatedAt: Date.now(),
    };
    const skillCatalog = buildInstalledSkillsSystemCatalog([searchSkill]);
    assert.match(skillCatalog, /multi-search-engine/);
    assert.match(skillCatalog, /read_skill/);
    const skillPrompt = buildSkillPrompt(searchSkill, '搜索一下 github 上的开源项目 dsh-go', []);
    assert.match(skillPrompt.wireText, /移动端技能执行铁律/);
    assert.match(skillPrompt.wireText, /严禁偷懒只做 1 次普通/);
    assert.match(skillPrompt.wireText, /已按技能「多引擎搜索」执行/);

    const extTools = buildExtensionManagerTools({
      getSkills: () => [searchSkill],
      saveSkill: async () => [searchSkill],
      getMcpServers: () => [],
      upsertMcpServer: async () => [],
      syncMcpServerTools: async () => ({ ok: true, count: 0 }),
    });
    const readSkill = extTools.find((t) => t.name === 'read_skill')!;
    assert.ok(readSkill);
    assert.equal(readSkill.needsApproval, false);
    const readOut = await readSkill.execute({ slug: 'multi-search-engine' }, {} as ToolContext);
    assert.match(readOut, /多引擎搜索/);
    assert.match(readOut, /移动端技能执行铁律/);

    // 3. DeepWiki MCP 优先于 web_search 且缺 owner/repo 时查清后紧接调 DeepWiki
    const deepWikiSrv: McpServerConfig = {
      id: 'dw',
      name: 'DeepWiki',
      url: 'https://mcp.deepwiki.com/mcp',
      transport: 'streamable-http',
      enabled: true,
      tools: [{ name: 'ask_question', description: '查询仓库文档' }],
    };
    const mcpCat = buildMcpSystemPromptCatalog([deepWikiSrv]);
    assert.match(mcpCat, /MCP 优先于通用 `web_search`/);
    assert.match(mcpCat, /必须紧接着调用 DeepWiki MCP/);
    assert.equal(textTargetsEnabledMcp('搜索一下github上的开源项目dsh-go', [deepWikiSrv]), true);

    // 4. 静态守卫：BackHandler 逐级回退 + 移除页顶 setNotice 改用 showToast
    const mcpSrc = await readFile(join(ROOT, 'app/src/ui/settings/McpScreen.tsx'), 'utf8');
    const skillsSrc = await readFile(join(ROOT, 'app/src/ui/settings/SkillsScreen.tsx'), 'utf8');
    const approvalSrc = await readFile(join(ROOT, 'app/src/ui/chat/ApprovalCard.tsx'), 'utf8');

    assert.match(mcpSrc, /BackHandler\.addEventListener\('hardwareBackPress'/);
    assert.match(skillsSrc, /BackHandler\.addEventListener\('hardwareBackPress'/);
    assert.doesNotMatch(mcpSrc, /const \[notice, setNotice\]/);
    assert.doesNotMatch(skillsSrc, /const \[notice, setNotice\]/);
    assert.match(approvalSrc, /toggleMultiSelectOption/);
    assert.match(approvalSrc, /isExclusiveQuestionOption/);
  });

  it('空口预告早停自愈（isPrematureToolNarration + LightAgent 自动续推）与 SKILL.md 剥离用户输入改走临时精简 system 注入', async () => {
    // 1. 精准识别空口预告早停（含用户截图原文），同时不误伤提问或完整回答
    assert.equal(
      isPrematureToolNarration(
        '> 已按技能「多引擎搜索」执行\n\n我先做多视角检索（中文原名、可能的异体字/日文罗马音、社交平台）。',
      ),
      true,
    );
    assert.equal(isPrematureToolNarration('接下来我先去查一下这个 GitHub 仓库的源码架构。'), true);
    assert.equal(isPrematureToolNarration('请告诉我你需要查询的具体仓库名称？'), false);
    assert.equal(
      isPrematureToolNarration('根据检索结果：\n1. 来源 https://github.com/acme/demo\n2. 结论已完成。'),
      false,
    );

    // 2. 12,000 字长 SKILL.md 走 buildSkillWireTag 不进入用户输入，且 compactSkillInstructions 精准压缩
    const hugeBody =
      '# 多引擎搜索\n核心流程：使用多视角检索与交叉核验。\n\n' +
      '```python\n' +
      'print("long script template")\n'.repeat(80) +
      '```\n\n' +
      '## 引擎参考表\n' +
      '- 必应 / 百度 / Google / DuckDuckGo 详细操作符说明。\n'.repeat(300);
    assert.ok(hugeBody.length > 10_000);
    const hugeSkill: PersonalSkill = {
      slug: 'multi-search-engine',
      title: '多引擎搜索',
      description: '跨引擎检索与交叉验证',
      instructions: hugeBody,
      mode: 'auto',
      builtin: false,
      updatedAt: Date.now(),
    };
    const tag = buildSkillWireTag(hugeSkill, '搜索一下黑川瑾的信息');
    assert.ok(tag.wireText.length < 80, '轻引擎用户输入绝不可携带 12k 字 SKILL.md');
    assert.equal(tag.displayText, '[技能：多引擎搜索] 搜索一下黑川瑾的信息');
    const stripped = stripSkillPrefixFromText(tag.wireText);
    assert.ok(stripped);
    assert.equal(stripped.slug, 'multi-search-engine');
    assert.equal(stripped.userText, '搜索一下黑川瑾的信息');

    const compacted = compactSkillInstructions(hugeBody);
    assert.equal(compacted.truncated, true);
    assert.ok(compacted.text.length <= SKILL_COMPACT_MAX_CHARS + 160);

    // 3. LightAgent 端到端验证：user 消息纯净 + 临时 system 注入 + Step 1 空口预告自动续推执行真实工具
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-skill-clean-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
      const shell = new ShellRunner({ fs: mount.fs });
      const seenRequests: Array<{ messages: StreamOptions['messages'] }> = [];
      let callCount = 0;

      const fakeStream = async (
        _cfg: unknown,
        options: StreamOptions,
        handlers: StreamHandlers,
      ): Promise<StreamResult> => {
        seenRequests.push({ messages: options.messages });
        callCount += 1;
        if (callCount === 1) {
          // Step 1：模拟 V4.1-Flash 空口预告但漏发 tool_calls
          const premature =
            '> 已按技能「多引擎搜索」执行\n\n我先做多视角检索（中文原名、可能的异体字/日文罗马音、社交平台）。';
          handlers.onText?.(premature);
          return { text: premature, thinking: '', toolCalls: [] };
        }
        if (callCount === 2) {
          // Step 2：收到引擎自动续推后，发起真实工具调用
          return {
            text: '',
            thinking: '',
            toolCalls: [
              {
                id: 'tc_1',
                type: 'function',
                function: { name: 'list_dir', arguments: '{"path":"."}' },
              },
            ],
          };
        }
        // Step 3：拿到工具结果输出最终答复
        const finalText = '> 已按技能「多引擎搜索」执行\n\n已完成多源核验并汇总结果。';
        handlers.onText?.(finalText);
        return { text: finalText, thinking: '', toolCalls: [] };
      };

      const agent = new Agent({
        model: { baseURL: 'https://example.com/v1', apiKey: 'test', model: 'deepseek-flash' },
        workspace: mount.workspace,
        bash: shell,
        stream: fakeStream as never,
        resolveActiveSkillDirective: (slug) =>
          slug === hugeSkill.slug ? buildActiveSkillSystemDirective(hugeSkill, []) : null,
      });

      const session: StoredSession = {
        id: 's_clean',
        title: '技能纯净测试',
        presetId: 'standard',
        workspaceId: 'ws',
        permission: 'workspace-write',
        pinned: false,
        archived: false,
        createdAt: 1,
        updatedAt: 1,
        turns: [],
        history: [{ role: 'user', content: tag.wireText }],
      };
      const run: LightRun = {
        runId: 'r_clean',
        sessionId: session.id,
        step: new AbortController(),
        abortKind: null,
        finished: false,
      };
      const outcome = await agent.run(session, run, {
        emit() {},
        async requestApproval() {
          return 'approve';
        },
        async askUser(q) {
          return { id: q.id ?? 'q1', selected: [] };
        },
        setStatus() {},
        async persist() {},
      });

      assert.equal(outcome.reason, 'done');
      assert.equal(callCount, 3, '应在空口预告后自动续推并执行真实工具后结束');

      // 验证发给模型的 user 消息完全纯净，不含 SKILL.md；技能规范在独立 system 消息且已压缩
      const firstReqMsgs = seenRequests[0]!.messages;
      const userMsgs = firstReqMsgs.filter((m) => m.role === 'user');
      assert.equal(userMsgs.length, 1);
      assert.equal(userMsgs[0]?.content, '搜索一下黑川瑾的信息');

      const sysMsgs = firstReqMsgs.filter((m) => m.role === 'system');
      assert.equal(sysMsgs.length, 2, '应由基础 systemPrompt + 临时激活技能 system 组成');
      assert.match(String(sysMsgs[1]?.content ?? ''), /本轮已激活个人技能：多引擎搜索/);
      assert.ok(String(sysMsgs[1]?.content ?? '').length < 4800, '临时技能指令应已压缩控量');

      // 验证持久化 session.history 不残留系统续推脏消息
      assert.equal(
        session.history.some(
          (m) => typeof m.content === 'string' && m.content.includes('【系统续推】'),
        ),
        false,
        '临时续推消息不得污染持久化历史',
      );
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});
