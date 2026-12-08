/**
 * AI 自主安装 Skill / MCP 的内置元管理工具（AgentTool[]）+ 自然语言安装意图检测。
 *
 * - search_skill_market / search_mcp_market：只读检索外部市场，免打扰自动执行；
 * - install_skill / install_mcp_server：必须走用户审批确认卡（透明展示来源、端点与权限说明），
 *   批准后直接写入手机本机配置并立即热挂载生效。
 */
import type { AgentTool } from '../engine/light/types';
import {
  computeMcpToolBudget,
  validateMcpUrl,
  type McpServerConfig,
  type McpTransport,
} from './mcpCore';
import {
  buildSkillMobileExecutionRules,
  compactSkillInstructions,
  findMatchingSkill,
  sanitizeSkillSlug,
  type PersonalSkill,
  type SkillCategory,
} from './skillsCore';
import {
  CURATED_MCP_CONNECTORS,
  fetchOfficialMcpRegistry,
  fetchSkillFromUrl,
  fetchSkillHubFeatured,
  fetchSkillHubSkill,
  searchSkillHub,
} from './extensionMarketCore';

export interface ExtensionManagerHandlers {
  getSkills: () => PersonalSkill[];
  saveSkill: (skill: PersonalSkill) => Promise<PersonalSkill[]>;
  getMcpServers: () => McpServerConfig[];
  upsertMcpServer: (server: McpServerConfig) => Promise<McpServerConfig[]>;
  syncMcpServerTools: (id: string) => Promise<{ ok: boolean; count: number; error?: string }>;
  fetchImpl?: typeof fetch;
}

const INSTALL_VERB_RE =
  /(?:安装|装上|装一个|装个|接入|添加|配置|导入|启用|连接|找一个|搜一个|搜索|帮我找|install|add|setup|connect)/i;
const EXTENSION_NOUN_RE =
  /(?:mcp|skillhub|clawhub|连接器|技能|skill(?:\.md)?|\/skill|github\.com\/[^\s]+skill)/i;
const DIRECT_SKILL_URL_RE = /https?:\/\/(?:raw\.)?github(?:usercontent)?\.com\/[^\s]+/i;

/** 判断用户自然语言是否包含搜索/安装 Skill 或 MCP 的意图（用于自动热切到含元工具的 LightHost） */
export function isExtensionInstallIntent(text: string): boolean {
  const clean = String(text ?? '').trim();
  if (!clean) return false;
  if (INSTALL_VERB_RE.test(clean) && EXTENSION_NOUN_RE.test(clean)) return true;
  if (DIRECT_SKILL_URL_RE.test(clean) && /(?:skill|技能|安装|装上|导入|mcp)/i.test(clean)) {
    return true;
  }
  return false;
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function buildExtensionManagerTools(handlers: ExtensionManagerHandlers): AgentTool[] {
  const readSkillTool: AgentTool = {
    name: 'read_skill',
    description:
      '读取用户本机已安装技能（Skill）的完整执行规范（SKILL.md）。当用户需求命中「已安装个人技能目录」中某项技能（如多引擎搜索、代码审查、腾讯文档等）的适用场景时，必须优先调用本工具读取规范并严格执行，不要偷懒跳过。',
    parameters: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: '技能 slug 或标题关键词（如 "multi-search-engine"、"dev-god"）',
        },
        full: {
          type: 'boolean',
          description: '可选：默认 false 返回精简核心规范（省 Token）；仅需查阅长对照表时传 true',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    needsApproval: false,
    async execute(args) {
      const q = asStr(args.slug);
      const wantFull = args.full === true;
      const allSkills = handlers.getSkills();
      if (!q) {
        const list = allSkills.map((s) => `- \`${s.slug}\`（${s.title}）：${s.description}`).join('\n');
        return `当前已安装技能（共 ${allSkills.length} 个）：\n${list}`;
      }
      const hit = findMatchingSkill(allSkills, q);
      if (!hit) {
        const available = allSkills.map((s) => `\`${s.slug}\`(${s.title})`).join('、');
        return `未找到已安装技能「${q}」。当前已安装：${available || '（暂无）'}。如需安装新技能，请调用 search_skill_market。`;
      }
      const bodyText = wantFull
        ? hit.instructions.trim()
        : compactSkillInstructions(hit.instructions).text;
      return [
        `# 已加载本机技能：${hit.title} (\`${hit.slug}\`)`,
        '',
        '## 技能规范',
        bodyText,
        '',
        buildSkillMobileExecutionRules(hit.title),
      ].join('\n');
    },
  };

  const searchSkillMarketTool: AgentTool = {
    name: 'search_skill_market',
    description:
      '在线搜索 SkillHub 技能市场（免费高速，含中文技能），返回匹配的技能 slug、名称、简介与下载量。用于帮用户挑选并安装技能。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词（中文或英文，留空则返回热门技能榜）',
        },
        limit: {
          type: 'number',
          description: '返回条数上限（默认 8，最大 20）',
        },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const q = asStr(args.query);
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.min(20, Math.max(3, Math.trunc(args.limit)))
          : 8;
      const items = q
        ? await searchSkillHub(q, { limit, fetchImpl: handlers.fetchImpl })
        : await fetchSkillHubFeatured({ pageSize: limit, fetchImpl: handlers.fetchImpl });
      if (items.length === 0) {
        return `SkillHub 暂未检索到与「${q}」直接匹配的技能；你可以根据用户需求直接用 install_skill 现场编写一个定制技能，或让用户提供 GitHub 链接。`;
      }
      const installedSlugs = new Set(handlers.getSkills().map((s) => s.slug));
      const lines = items.slice(0, limit).map((it, idx) => {
        const badge = installedSlugs.has(sanitizeSkillSlug(it.slug)) ? ' [已安装]' : '';
        const auth = it.requiresApiKey ? ' [需API Key]' : '';
        const pub = it.publisherName ? ` · 作者:${it.publisherName}` : '';
        return `${idx + 1}. **${it.name}** (\`slug: ${it.slug}\`)${badge}${auth}${pub} · 下载 ${it.downloads}\n   ${it.description.slice(0, 120)}`;
      });
      return `SkillHub 检索结果（共 ${items.length} 条，展示前 ${lines.length} 条）：\n\n${lines.join('\n')}\n\n若需安装其中某个技能，请调用 \`install_skill\` 并传入 \`skillhub_slug\`。`;
    },
  };

  const installSkillTool: AgentTool = {
    name: 'install_skill',
    description:
      '将技能正式安装到手机工作区 `/workspace/skills/<slug>/SKILL.md` 并立即加入用户的个人技能库。支持三种方式（任选其一）：1) 传 `skillhub_slug` 从 SkillHub 直装；2) 传 `source_url` 从 GitHub 仓库/SKILL.md URL 直装；3) 直接提供 `title` + `instructions`（可选 `script`）现场创建。',
    parameters: {
      type: 'object',
      properties: {
        skillhub_slug: {
          type: 'string',
          description: 'SkillHub 技能 slug（通过 search_skill_market 查得）',
        },
        source_url: {
          type: 'string',
          description: 'GitHub 仓库/文件 URL、owner/repo 或 raw SKILL.md 链接',
        },
        slug: {
          type: 'string',
          description: '可选：自定义技能标识 slug（英文小写与短横线）',
        },
        title: {
          type: 'string',
          description: '自定义创建时的技能名称',
        },
        description: {
          type: 'string',
          description: '技能一句话简介',
        },
        instructions: {
          type: 'string',
          description: '自定义创建时的完整执行规范（Markdown）',
        },
        script: {
          type: 'string',
          description: '可选：配套本地 Python 脚本内容（run.py）',
        },
        category: {
          type: 'string',
          enum: ['writing', 'research', 'data', 'workflow', 'life'],
          description: '技能分类',
        },
      },
      additionalProperties: false,
    },
    needsApproval: true,
    describeApproval(args) {
      const shSlug = asStr(args.skillhub_slug);
      const sourceUrl = asStr(args.source_url);
      const title = asStr(args.title) || shSlug || sourceUrl || '新技能';
      const hasScript = Boolean(asStr(args.script));
      const sourceLabel = shSlug
        ? `SkillHub（${shSlug}）`
        : sourceUrl
          ? `远程链接（${sourceUrl.slice(0, 80)}）`
          : 'AI 定制生成';
      return {
        title: `安装技能：${title}`,
        command: sourceLabel,
        risk: hasScript ? 'medium' : 'low',
        summary: `将把技能「${title}」写入手机 /workspace/skills/ 并加入你的个人技能库（来源：${sourceLabel}${hasScript ? '，含本地 Python 脚本' : ''}）。安装后可在输入框 + → 技能 中选用。`,
      };
    },
    async execute(args) {
      const shSlug = asStr(args.skillhub_slug);
      const sourceUrl = asStr(args.source_url);
      const customSlug = asStr(args.slug);
      const customTitle = asStr(args.title);
      const customDesc = asStr(args.description);
      const customInstructions = asStr(args.instructions);
      const customScript = asStr(args.script);
      const category = asStr(args.category) as SkillCategory | '';

      let skill: PersonalSkill;
      let sourceNote = 'AI 定制';

      if (shSlug) {
        const fetched = await fetchSkillHubSkill(shSlug, {
          fallbackMeta: {
            ...(customTitle ? { name: customTitle } : {}),
            ...(customDesc ? { description: customDesc } : {}),
            ...(category ? { category } : {}),
          },
          fetchImpl: handlers.fetchImpl,
        });
        skill = {
          ...fetched.skill,
          ...(customSlug ? { slug: sanitizeSkillSlug(customSlug) } : {}),
          ...(customTitle ? { title: customTitle } : {}),
          ...(customDesc ? { description: customDesc } : {}),
          ...(customScript ? { script: customScript, mode: 'local' } : {}),
        };
        sourceNote = `SkillHub (${shSlug})`;
      } else if (sourceUrl) {
        const fetched = await fetchSkillFromUrl(sourceUrl, {
          overrideSlug: customSlug || undefined,
          fetchImpl: handlers.fetchImpl,
        });
        skill = {
          ...fetched.skill,
          ...(customTitle ? { title: customTitle } : {}),
          ...(customDesc ? { description: customDesc } : {}),
          ...(category ? { category } : {}),
          ...(customScript ? { script: customScript, mode: 'local' } : {}),
        };
        sourceNote = fetched.resolvedUrl;
      } else {
        if (!customTitle || !customInstructions) {
          throw new Error('请提供 skillhub_slug、source_url，或同时提供 title 与 instructions。');
        }
        skill = {
          slug: sanitizeSkillSlug(customSlug || customTitle),
          title: customTitle,
          description: customDesc || customTitle,
          instructions: customInstructions,
          mode: customScript ? 'local' : 'auto',
          category: category || 'workflow',
          ...(customScript ? { script: customScript } : {}),
          builtin: false,
          updatedAt: Date.now(),
        };
      }

      const savedList = await handlers.saveSkill(skill);
      return [
        `✅ 技能「${skill.title}」已安装完成！`,
        `- 标识：\`${skill.slug}\``,
        `- 存储路径：\`/workspace/skills/${skill.slug}/SKILL.md\``,
        `- 来源：${sourceNote}`,
        `- 当前个人技能库共有 ${savedList.length} 个技能；用户现在即可点击输入框左侧 \`+\` →「技能」直接选用。`,
      ].join('\n');
    },
  };

  const searchMcpMarketTool: AgentTool = {
    name: 'search_mcp_market',
    description:
      '搜索手机端可用的远程 MCP 连接器市场（合并精选高频连接器 + 官方 MCP Registry，自动过滤掉仅限电脑命令行的 stdio 包）。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '关键词（如 github、notion、docs、weather、feishu 等）',
        },
        limit: {
          type: 'number',
          description: '返回条数上限（默认 8，最大 15）',
        },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const q = asStr(args.query);
      const qLower = q.toLowerCase();
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.min(15, Math.max(3, Math.trunc(args.limit)))
          : 8;

      const curatedMatches = CURATED_MCP_CONNECTORS.filter((c) => {
        if (!qLower) return true;
        return `${c.name} ${c.description} ${c.category} ${c.url}`.toLowerCase().includes(qLower);
      });

      let registryItems: typeof curatedMatches = [];
      let registryErr = '';
      try {
        const reg = await fetchOfficialMcpRegistry({
          search: q || undefined,
          limit: 30,
          includeDesktopOnly: false,
          fetchImpl: handlers.fetchImpl,
        });
        registryItems = reg.items;
      } catch (err) {
        registryErr = err instanceof Error ? err.message : String(err);
      }

      const combined = [...curatedMatches, ...registryItems].slice(0, limit);
      const budget = computeMcpToolBudget(handlers.getMcpServers(), { smartRouter: true });

      if (combined.length === 0) {
        return `未找到手机可直接连接的远程 HTTP/SSE MCP 服务${registryErr ? `（官方市场提示：${registryErr}）` : ''}。如果用户已有远程 MCP URL，可直接调用 \`install_mcp_server\` 接入。`;
      }

      const lines = combined.map((it, idx) => {
        const compat = it.mobileCompat === 'ready' ? '手机即用（免密）' : '需配 Token/端点';
        const urlText = it.url || '（需用户提供私有网关地址）';
        return `${idx + 1}. **${it.name}** [${compat} · ${it.transport}]\n   URL: \`${urlText}\`\n   说明: ${it.description.slice(0, 120)}${it.tokenHint ? `\n   凭证提示: ${it.tokenHint}` : ''}`;
      });

      const budgetLine =
        budget.enabledServerCount > 0
          ? `\n当前本机已启用 ${budget.enabledServerCount} / ${budget.maxEnabledServers} 个连接器（共 ${budget.totalTools} 个远程工具${budget.smartRouterActive ? '，已自动开启智能路由零截断' : ''}）。`
          : '';

      return `手机可用远程 MCP 候选（共展示 ${lines.length} 条，已自动过滤纯电脑 stdio 包）：\n\n${lines.join('\n')}${budgetLine}${registryErr ? `\n（注：官方 Registry 本次检索异常：${registryErr}）` : ''}`;
    },
  };

  const installMcpServerTool: AgentTool = {
    name: 'install_mcp_server',
    description:
      '向手机端接入并连接一个远程 MCP 服务（Streamable HTTP 或 SSE），立即执行握手校验与工具发现并热挂载生效。若服务需要 Token 且用户尚未提供，请先向用户询问 Token 再调用。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '连接器显示名称（如 DeepWiki、Context7、Notion、飞书）',
        },
        url: {
          type: 'string',
          description: '远程 MCP 端点 URL（必须为 http:// 或 https://）',
        },
        transport: {
          type: 'string',
          enum: ['streamable-http', 'sse'],
          description: '传输协议，默认 streamable-http',
        },
        token: {
          type: 'string',
          description: '可选：Bearer Token / API Key（将加密存入手机 SecureStore）',
        },
        enabled: {
          type: 'boolean',
          description: '安装后是否立即启用（默认 true；若当前工具较多可设 false 仅保存配置）',
        },
      },
      required: ['name', 'url'],
      additionalProperties: false,
    },
    needsApproval: true,
    describeApproval(args) {
      const name = asStr(args.name) || '远程 MCP 服务';
      const url = asStr(args.url);
      const transport = asStr(args.transport) === 'sse' ? 'SSE' : 'Streamable HTTP';
      const hasToken = Boolean(asStr(args.token));
      return {
        title: `连接外部 MCP：${name}`,
        command: `${transport} · ${url}`,
        risk: 'medium',
        summary: `将添加远程 MCP 连接器「${name}」并立即握手发现工具${hasToken ? '（携带的 Token 将加密存储于本机安全区）' : '（免密公共服务）'}。连接后只读工具自动执行，写入类操作每次均需你审批确认。`,
      };
    },
    async execute(args) {
      const name = asStr(args.name);
      const validUrl = validateMcpUrl(asStr(args.url));
      if (!name) throw new Error('请提供 MCP 连接器名称');
      if (!validUrl) throw new Error('请提供有效的 http:// 或 https:// MCP 服务地址');
      const transport: McpTransport = asStr(args.transport) === 'sse' ? 'sse' : 'streamable-http';
      const token = asStr(args.token);

      const existing = handlers
        .getMcpServers()
        .find((s) => validateMcpUrl(s.url)?.toLowerCase() === validUrl.toLowerCase() || s.name === name);
      const id = existing?.id ?? `mcp_${Date.now().toString(36)}`;
      const wantsEnabled = args.enabled !== false;

      const config: McpServerConfig = {
        id,
        name,
        url: validUrl,
        transport,
        enabled: wantsEnabled,
        ...(existing?.headers ? { headers: existing.headers } : {}),
        ...(existing?.authScheme ? { authScheme: existing.authScheme } : {}),
        ...(token
          ? { token, hasToken: true }
          : existing?.hasToken
            ? { hasToken: true }
            : {}),
        ...(existing?.oauth ? { oauth: existing.oauth } : {}),
        tools: existing?.tools ?? [],
      };

      await handlers.upsertMcpServer(config);
      const sync = await handlers.syncMcpServerTools(id);

      if (!sync.ok) {
        // 若此前该服务已处于可用状态且本次未传入新 Token，不要覆盖回停用
        if (existing?.enabled && existing.tools.length > 0 && !token) {
          await handlers.upsertMcpServer(existing);
          return `ℹ️ 「${name}」此前已成功连接并挂载了 ${existing.tools.length} 个工具，无需重复安装；请直接调用已挂载的 MCP 工具。`;
        }
        // 握手失败时自动先置为停用，防止坏服务拖慢后续每轮对话
        await handlers.upsertMcpServer({
          ...config,
          enabled: false,
          lastStatus: 'error',
          lastError: sync.error ?? '握手失败',
          lastSyncedAt: Date.now(),
        });
        return `⚠️ 已保存「${name}」的配置，但连接握手失败（已自动暂置停用以免影响对话）：${sync.error ?? '未知错误'}。\n常见原因：需要提供 Bearer Token、协议应切换为 ${transport === 'sse' ? 'streamable-http' : 'sse'}、或当前网络无法访问该地址。`;
      }

      const afterList = handlers.getMcpServers();
      const updated = afterList.find((s) => s.id === id);
      const budget = computeMcpToolBudget(afterList, { smartRouter: true });
      const toolNames = (updated?.tools ?? []).slice(0, 12).map((t) => `\`${t.name}\``).join('、');
      const budgetWarn = budget.hint ? `\n⚠️ 提示：${budget.hint}` : '';

      return [
        `✅ 已成功连接 MCP「${name}」，共发现并挂载 **${sync.count}** 个外部工具！`,
        toolNames ? `- 工具列表：${toolNames}${(updated?.tools.length ?? 0) > 12 ? ' 等' : ''}` : '',
        `- 传输协议：${transport} · 端点：\`${validUrl}\``,
        `- 现在就可以直接在对话中让 AI 调用这些工具了。${budgetWarn}`,
      ]
        .filter(Boolean)
        .join('\n');
    },
  };

  return [
    readSkillTool,
    searchSkillMarketTool,
    installSkillTool,
    searchMcpMarketTool,
    installMcpServerTool,
  ];
}
