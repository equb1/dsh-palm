/**
 * 外部 Skill / MCP 开放市场聚合与 GitHub 直装核心（纯 TS，零 RN/Expo 依赖，可单测）。
 *
 * 1. Skill 市场：
 *    - 腾讯 SkillHub 国内加速源（lightmake.site）：热门榜、实时中英文检索、免解压直取 SKILL.md；
 *    - GitHub 仓库 / 文件链接直装解析（github.com → raw.githubusercontent.com）。
 * 2. MCP 市场：
 *    - 移动端高频精选连接器（区分为「手机即用」与「需配 Token/端点」）；
 *    - 官方 MCP Registry（registry.modelcontextprotocol.io/v0.1/servers）：
 *      自动做移动端可用性分级（ready / needs-config / desktop-only），默认过滤掉纯电脑 stdio 包。
 */
import { validateMcpUrl, type McpTransport } from './mcpCore';
import {
  parseSkillMarkdown,
  sanitizeSkillSlug,
  type PersonalSkill,
  type SkillCategory,
} from './skillsCore';

export const SKILLHUB_BASE_URL = 'https://lightmake.site';
export const OFFICIAL_MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1/servers';

const MARKET_FETCH_TIMEOUT_MS = 12_000;

export interface SkillMarketItem {
  slug: string;
  name: string;
  description: string;
  category: SkillCategory;
  rawCategory?: string;
  downloads: number;
  stars: number;
  publisherName?: string;
  verified?: boolean;
  iconUrl?: string;
  homepage?: string;
  requiresApiKey?: boolean;
  version?: string;
  tags: string[];
  source: 'skillhub';
}

export type McpMobileCompat = 'ready' | 'needs-config' | 'desktop-only';

export interface McpMarketItem {
  id: string;
  name: string;
  description: string;
  category: string;
  mobileCompat: McpMobileCompat;
  transport: McpTransport;
  /** 远程端点 URL（desktop-only 或需自填私有地址时可能为空或占位模板） */
  url: string;
  requiresAuth: boolean;
  tokenHint?: string;
  websiteUrl?: string;
  repositoryUrl?: string;
  permissionNote: string;
  badgeTone: 'blue' | 'ok' | 'violet' | 'warn' | 'gold';
  iconGlyph: string;
  version?: string;
  source: 'curated' | 'official-registry';
}

/** 对标 WorkBuddy「连接器」页的高频移动端精选连接器目录 */
export const CURATED_MCP_CONNECTORS: readonly McpMarketItem[] = [
  {
    id: 'curated-deepwiki',
    name: 'DeepWiki 开源文档',
    description: '查询任意 GitHub 开源项目架构文档、源码说明与技术问答，免密钥即连即用。',
    category: '开发与文档',
    mobileCompat: 'ready',
    transport: 'streamable-http',
    url: 'https://mcp.deepwiki.com/mcp',
    requiresAuth: false,
    websiteUrl: 'https://deepwiki.com',
    permissionNote: '仅只读查询公开开源仓库知识库，不读写你的私人账号或本地文件。',
    badgeTone: 'blue',
    iconGlyph: 'D',
    source: 'curated',
  },
  {
    id: 'curated-context7',
    name: 'Context7 实时技术文档',
    description: '实时拉取 React、Python、TypeScript 等主流框架最新官方文档与 API 示例，减少幻觉。',
    category: '开发与文档',
    mobileCompat: 'ready',
    transport: 'streamable-http',
    url: 'https://mcp.context7.com/mcp',
    requiresAuth: false,
    websiteUrl: 'https://context7.com',
    permissionNote: '公开只读文档检索服务，无需登录或配置 Token。',
    badgeTone: 'ok',
    iconGlyph: 'C7',
    source: 'curated',
  },
  {
    id: 'curated-feishu',
    name: '飞书 / Lark 协作',
    description: '连接你的飞书 MCP 网关，读写云文档、多维表格、日程与群消息，适合移动办公。',
    category: '办公协同',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: '',
    requiresAuth: true,
    tokenHint: '飞书 MCP 服务地址 + Bearer Token / User Access Token',
    websiteUrl: 'https://open.feishu.cn',
    permissionNote: '只读查询自动执行，发消息/改文档等写入操作每次均会弹窗由你确认。',
    badgeTone: 'blue',
    iconGlyph: '飞',
    source: 'curated',
  },
  {
    id: 'curated-notion',
    name: 'Notion 知识库',
    description: '搜索、阅读与更新 Notion 页面和数据库，随时把手机灵感写入个人知识库。',
    category: '知识管理',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://mcp.notion.com/mcp',
    requiresAuth: true,
    tokenHint: 'Notion Integration Token (ntn_...)',
    websiteUrl: 'https://www.notion.so/my-integrations',
    permissionNote: 'Token 仅加密保存在手机安全存储区；写入页面需经你审批。',
    badgeTone: 'violet',
    iconGlyph: 'N',
    source: 'curated',
  },
  {
    id: 'curated-github',
    name: 'GitHub 仓库',
    description: '查看仓库代码、Issue、Pull Request 与提交记录，随时在手机跟进研发进度。',
    category: '开发与文档',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://api.githubcopilot.com/mcp/',
    requiresAuth: true,
    tokenHint: 'GitHub Personal Access Token (ghp_... / github_pat_...)',
    websiteUrl: 'https://github.com/settings/tokens',
    permissionNote: '只读查询仓库免打扰；创建 Issue、评论或变更操作将触发审批确认。',
    badgeTone: 'violet',
    iconGlyph: 'GH',
    source: 'curated',
  },
  {
    id: 'curated-linear',
    name: 'Linear 项目看板',
    description: '查询项目任务、Bug 列表、迭代进度，并按需创建或更新 Issue 状态。',
    category: '办公协同',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://mcp.linear.app/mcp',
    requiresAuth: true,
    tokenHint: 'Linear Personal API Key (lin_api_...)',
    websiteUrl: 'https://linear.app/settings/api',
    permissionNote: 'Token 加密保存于本机；修改任务状态或新建工单需经你确认。',
    badgeTone: 'blue',
    iconGlyph: 'L',
    source: 'curated',
  },
  {
    id: 'curated-home-assistant',
    name: 'Home Assistant 智能家居',
    description: '连接家庭局域网或公网反代的 Home Assistant，查看传感器状态并语音控制设备。',
    category: '智能生活',
    mobileCompat: 'needs-config',
    transport: 'sse',
    url: 'http://homeassistant.local:8123/mcp_server/sse',
    requiresAuth: true,
    tokenHint: 'Home Assistant 长期访问令牌（Long-Lived Access Token）',
    websiteUrl: 'https://www.home-assistant.io/integrations/mcp_server/',
    permissionNote: '控制灯光、空调或开关等写操作每次均会弹窗确认，防止误操作。',
    badgeTone: 'gold',
    iconGlyph: '家',
    source: 'curated',
  },
];

function mapSkillHubCategory(raw: string | undefined): SkillCategory {
  const key = String(raw ?? '').toLowerCase();
  if (/(write|doc|office|content|copy|report|media|translate)/.test(key)) return 'writing';
  if (/(research|search|finance|stock|academic|analysis|paper|news)/.test(key)) return 'research';
  if (/(dev|code|program|data|sql|python|excel|sheet|pdf|tool)/.test(key)) return 'data';
  if (/(life|travel|health|food|weather|shop)/.test(key)) return 'life';
  return 'workflow';
}

async function fetchTextWithTimeout(
  url: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<{ ok: boolean; status: number; text: string; contentType: string }> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('当前环境不支持网络请求');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? MARKET_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal as NonNullable<Parameters<typeof fetch>[1]>['signal'],
      headers: {
        Accept: 'application/json, text/markdown, text/plain, */*',
        'User-Agent': 'Crabstack-Mobile/1.0',
        ...(options.headers ?? {}),
      },
    });
    const text = await res.text();
    const contentType = res.headers?.get?.('content-type') ?? '';
    return { ok: res.ok, status: res.status, text, contentType };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('市场请求超时，请检查网络连接后重试');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 解析 SkillHub `/api/skills` 与 `/api/v1/search` 两种响应格式 */
export function parseSkillHubListResponse(payload: unknown): SkillMarketItem[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const dataObj = obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const rawList = Array.isArray(dataObj?.skills)
    ? dataObj.skills
    : Array.isArray(obj.results)
      ? obj.results
      : Array.isArray(obj.skills)
        ? obj.skills
        : [];

  const seen = new Set<string>();
  const out: SkillMarketItem[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const slug = String(rec.slug ?? '').trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const name = String(rec.displayName ?? rec.name ?? slug).trim() || slug;
    const description = String(
      rec.description_zh ?? rec.summary ?? rec.description ?? '',
    )
      .replace(/\s+/g, ' ')
      .trim();
    const publisher =
      rec.publisher && typeof rec.publisher === 'object'
        ? (rec.publisher as Record<string, unknown>)
        : null;
    const labels =
      rec.labels && typeof rec.labels === 'object'
        ? (rec.labels as Record<string, unknown>)
        : null;
    const rawCat = typeof rec.category === 'string' ? rec.category : undefined;

    out.push({
      slug,
      name,
      description: description || `${name} 技能`,
      category: mapSkillHubCategory(rawCat),
      ...(rawCat ? { rawCategory: rawCat } : {}),
      downloads: typeof rec.downloads === 'number' && Number.isFinite(rec.downloads) ? rec.downloads : 0,
      stars: typeof rec.stars === 'number' && Number.isFinite(rec.stars) ? rec.stars : 0,
      ...(typeof publisher?.name === 'string' && publisher.name.trim()
        ? { publisherName: publisher.name.trim() }
        : typeof rec.owner_name === 'string' && rec.owner_name.trim()
          ? { publisherName: rec.owner_name.trim() }
          : {}),
      verified: publisher?.verified === true,
      ...(typeof rec.iconUrl === 'string' && rec.iconUrl.startsWith('http')
        ? { iconUrl: rec.iconUrl }
        : typeof rec.icon_url === 'string' && rec.icon_url.startsWith('http')
          ? { iconUrl: rec.icon_url }
          : {}),
      ...(typeof rec.homepage === 'string' && rec.homepage.startsWith('http')
        ? { homepage: rec.homepage }
        : {}),
      requiresApiKey: String(labels?.requires_api_key ?? '').toLowerCase() === 'true',
      ...(typeof rec.version === 'string' && rec.version.trim() ? { version: rec.version.trim() } : {}),
      tags: Array.isArray(rec.tags)
        ? rec.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 6)
        : [],
      source: 'skillhub',
    });
  }

  return out;
}

/** 拉取 SkillHub 热门技能榜 */
export async function fetchSkillHubFeatured(
  options: { pageSize?: number; fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<SkillMarketItem[]> {
  const base = (options.baseUrl ?? SKILLHUB_BASE_URL).replace(/\/+$/, '');
  const size = Math.min(40, Math.max(6, options.pageSize ?? 24));
  const url = `${base}/api/skills?sortBy=downloads&order=desc&pageSize=${size}`;
  const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
  if (!res.ok) throw new Error(`SkillHub 热门榜加载失败（HTTP ${res.status}）`);
  return parseSkillHubListResponse(JSON.parse(res.text));
}

/** 在 SkillHub 在线语义搜索技能 */
export async function searchSkillHub(
  query: string,
  options: { limit?: number; fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<SkillMarketItem[]> {
  const clean = query.trim();
  if (!clean) return fetchSkillHubFeatured({ pageSize: options.limit ?? 24, ...options });
  const base = (options.baseUrl ?? SKILLHUB_BASE_URL).replace(/\/+$/, '');
  const limit = Math.min(40, Math.max(5, options.limit ?? 24));
  const url = `${base}/api/v1/search?q=${encodeURIComponent(clean)}&limit=${limit}`;
  const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
  if (!res.ok) throw new Error(`SkillHub 搜索失败（HTTP ${res.status}）`);
  return parseSkillHubListResponse(JSON.parse(res.text));
}

/** 从 SkillHub 免解压直拉 SKILL.md 并转为本地 PersonalSkill */
export async function fetchSkillHubSkill(
  slug: string,
  options: {
    fallbackMeta?: Partial<Pick<SkillMarketItem, 'name' | 'description' | 'category' | 'tags'>>;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
  } = {},
): Promise<{ markdown: string; skill: PersonalSkill }> {
  const safeSlug = slug.trim().replace(/^@[^/]+\//, '');
  if (!safeSlug) throw new Error('技能 slug 不能为空');
  const base = (options.baseUrl ?? SKILLHUB_BASE_URL).replace(/\/+$/, '');
  const url = `${base}/api/v1/skills/${encodeURIComponent(safeSlug)}/file?path=SKILL.md`;
  const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
  if (!res.ok || !res.text.trim()) {
    throw new Error(`未能拉取技能「${safeSlug}」的 SKILL.md（HTTP ${res.status}）`);
  }
  if (/^\s*<!doctype html/i.test(res.text) || /^\s*<html/i.test(res.text)) {
    throw new Error(`技能「${safeSlug}」未提供直接可读的 SKILL.md`);
  }
  const normalizedSlug = sanitizeSkillSlug(safeSlug);
  const parsed = parseSkillMarkdown(normalizedSlug, res.text, { updatedAt: Date.now() });
  if (!parsed) throw new Error(`技能「${safeSlug}」内容为空`);

  const skill: PersonalSkill = {
    ...parsed,
    title:
      options.fallbackMeta?.name && parsed.title === normalizedSlug
        ? options.fallbackMeta.name
        : parsed.title,
    description:
      options.fallbackMeta?.description && parsed.description === parsed.title
        ? options.fallbackMeta.description
        : parsed.description,
    category: parsed.category ?? options.fallbackMeta?.category ?? 'workflow',
    ...(options.fallbackMeta?.tags?.length && !parsed.keywords?.length
      ? { keywords: options.fallbackMeta.tags }
      : {}),
    builtin: false,
    updatedAt: Date.now(),
  };
  return { markdown: res.text, skill };
}

/**
 * 将用户输入的 GitHub 仓库/文件链接或 `owner/repo` 规范化为可直拉的 raw Markdown 候选 URL 列表。
 */
export function resolveSkillUrlsFromInput(input: string): {
  candidateUrls: string[];
  suggestedSlug: string;
} {
  const raw = String(input ?? '').trim();
  if (!raw) return { candidateUrls: [], suggestedSlug: 'custom-skill' };

  // 简写 owner/repo
  const shortRepoMatch = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/(.+))?$/.exec(raw);
  if (shortRepoMatch && !raw.includes('://')) {
    const owner = shortRepoMatch[1]!;
    const repo = shortRepoMatch[2]!.replace(/\.git$/, '');
    const sub = shortRepoMatch[3]?.replace(/^\/+|\/+$/g, '');
    const slug = sanitizeSkillSlug(sub ? sub.split('/').pop() || repo : repo);
    if (sub && /\.md$/i.test(sub)) {
      return {
        suggestedSlug: slug,
        candidateUrls: [
          `https://raw.githubusercontent.com/${owner}/${repo}/main/${sub}`,
          `https://raw.githubusercontent.com/${owner}/${repo}/master/${sub}`,
        ],
      };
    }
    const prefix = sub ? `${sub}/` : '';
    return {
      suggestedSlug: slug,
      candidateUrls: [
        `https://raw.githubusercontent.com/${owner}/${repo}/main/${prefix}SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/master/${prefix}SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/${prefix}skill.md`,
      ],
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { candidateUrls: [], suggestedSlug: sanitizeSkillSlug(raw) };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { candidateUrls: [], suggestedSlug: 'custom-skill' };
  }

  if (parsed.hostname === 'raw.githubusercontent.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    const tail = parts[parts.length - 1] ?? 'skill';
    const parent = parts.length >= 2 ? parts[parts.length - 2] : tail;
    const slug = sanitizeSkillSlug(/^skill\.md$/i.test(tail) ? parent || 'skill' : tail.replace(/\.md$/i, ''));
    return { candidateUrls: [parsed.toString()], suggestedSlug: slug };
  }

  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const owner = parts[0]!;
      const repo = parts[1]!.replace(/\.git$/, '');
      if (parts[2] === 'blob' && parts.length >= 5) {
        const branch = parts[3]!;
        const rest = parts.slice(4).join('/');
        const fileName = parts[parts.length - 1] ?? repo;
        const parentName = parts.length >= 6 ? parts[parts.length - 2]! : repo;
        const slug = sanitizeSkillSlug(/^skill\.md$/i.test(fileName) ? parentName : fileName.replace(/\.md$/i, ''));
        return {
          suggestedSlug: slug,
          candidateUrls: [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${rest}`],
        };
      }
      if (parts[2] === 'tree' && parts.length >= 4) {
        const branch = parts[3]!;
        const sub = parts.slice(4).join('/').replace(/^\/+|\/+$/g, '');
        const prefix = sub ? `${sub}/` : '';
        const slug = sanitizeSkillSlug(sub ? sub.split('/').pop() || repo : repo);
        return {
          suggestedSlug: slug,
          candidateUrls: [
            `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${prefix}SKILL.md`,
            `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${prefix}skill.md`,
          ],
        };
      }
      return {
        suggestedSlug: sanitizeSkillSlug(repo),
        candidateUrls: [
          `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`,
        ],
      };
    }
  }

  const lastSeg = parsed.pathname.split('/').filter(Boolean).pop() ?? 'remote-skill';
  return {
    suggestedSlug: sanitizeSkillSlug(lastSeg.replace(/\.md$/i, '')),
    candidateUrls: [parsed.toString()],
  };
}

/** 从 GitHub 链接或任意 Markdown URL 拉取并解析为 PersonalSkill */
export async function fetchSkillFromUrl(
  input: string,
  options: { fetchImpl?: typeof fetch; overrideSlug?: string } = {},
): Promise<{ resolvedUrl: string; markdown: string; skill: PersonalSkill }> {
  const { candidateUrls, suggestedSlug } = resolveSkillUrlsFromInput(input);
  if (candidateUrls.length === 0) {
    throw new Error('请输入有效的 GitHub 仓库链接（如 https://github.com/owner/repo）或 SKILL.md URL');
  }
  let lastError = '未能拉取到有效的 SKILL.md 文件';
  for (const url of candidateUrls) {
    try {
      const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
      if (!res.ok) {
        lastError = `拉取 ${url} 返回 HTTP ${res.status}`;
        continue;
      }
      if (/^\s*<!doctype html/i.test(res.text) || /^\s*<html/i.test(res.text)) {
        lastError = `${url} 返回的是网页而非 Markdown 原文`;
        continue;
      }
      const slug = sanitizeSkillSlug(options.overrideSlug || suggestedSlug);
      const parsed = parseSkillMarkdown(slug, res.text, { updatedAt: Date.now() });
      if (!parsed || !parsed.instructions.trim()) {
        lastError = `${url} 内容为空`;
        continue;
      }
      return {
        resolvedUrl: url,
        markdown: res.text,
        skill: {
          ...parsed,
          builtin: false,
          updatedAt: Date.now(),
        },
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(lastError);
}

/** 解析官方 MCP Registry（`/v0.1/servers`）响应并计算移动端可用性分级 */
export function parseOfficialMcpRegistryResponse(payload: unknown): {
  items: McpMarketItem[];
  nextCursor?: string;
} {
  if (!payload || typeof payload !== 'object') return { items: [] };
  const obj = payload as Record<string, unknown>;
  const rawServers = Array.isArray(obj.servers) ? obj.servers : [];
  const meta =
    obj.metadata && typeof obj.metadata === 'object'
      ? (obj.metadata as Record<string, unknown>)
      : null;
  const nextCursor = typeof meta?.nextCursor === 'string' && meta.nextCursor ? meta.nextCursor : undefined;

  const byName = new Map<string, { isLatest: boolean; item: McpMarketItem }>();

  for (const entry of rawServers) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const srv =
      rec.server && typeof rec.server === 'object'
        ? (rec.server as Record<string, unknown>)
        : rec;
    const officialMeta =
      rec._meta && typeof rec._meta === 'object'
        ? ((rec._meta as Record<string, unknown>)['io.modelcontextprotocol.registry/official'] as
            | Record<string, unknown>
            | undefined)
        : undefined;
    if (officialMeta?.status && officialMeta.status !== 'active') continue;

    const rawName = String(srv.name ?? '').trim();
    if (!rawName) continue;
    const isLatest = officialMeta?.isLatest !== false;
    const prev = byName.get(rawName);
    if (prev && prev.isLatest && !isLatest) continue;

    const remotes = Array.isArray(srv.remotes) ? srv.remotes : [];
    let bestRemote: { url: string; transport: McpTransport; requiresAuth: boolean; hasTemplate: boolean } | null =
      null;

    for (const r of remotes) {
      if (!r || typeof r !== 'object') continue;
      const rObj = r as Record<string, unknown>;
      const typeStr = String(rObj.type ?? '').toLowerCase();
      if (typeStr !== 'streamable-http' && typeStr !== 'sse') continue;
      const rawUrl = String(rObj.url ?? '').trim();
      const hasTemplate = /\{[^}]+\}/.test(rawUrl);
      const validUrl = hasTemplate ? rawUrl : validateMcpUrl(rawUrl);
      if (!validUrl) continue;

      const headersArr = Array.isArray(rObj.headers) ? rObj.headers : [];
      const requiresAuth = headersArr.some((h) => {
        if (!h || typeof h !== 'object') return false;
        const hObj = h as Record<string, unknown>;
        return (
          hObj.isRequired === true ||
          hObj.isSecret === true ||
          /auth|token|key/i.test(String(hObj.name ?? ''))
        );
      });

      const candidate = {
        url: validUrl,
        transport: (typeStr === 'sse' ? 'sse' : 'streamable-http') as McpTransport,
        requiresAuth,
        hasTemplate,
      };
      // 优先选择 streamable-http，其次 sse
      if (!bestRemote || (bestRemote.transport === 'sse' && candidate.transport === 'streamable-http')) {
        bestRemote = candidate;
      }
    }

    const title = String(srv.title ?? '').trim() || rawName.split('/').pop() || rawName;
    const description = String(srv.description ?? '').replace(/\s+/g, ' ').trim();
    const repoObj =
      srv.repository && typeof srv.repository === 'object'
        ? (srv.repository as Record<string, unknown>)
        : null;
    const repoUrl = typeof repoObj?.url === 'string' && repoObj.url.startsWith('http') ? repoObj.url : undefined;
    const websiteUrl =
      typeof srv.websiteUrl === 'string' && srv.websiteUrl.startsWith('http') ? srv.websiteUrl : undefined;

    const mobileCompat: McpMobileCompat = !bestRemote
      ? 'desktop-only'
      : bestRemote.requiresAuth || bestRemote.hasTemplate
        ? 'needs-config'
        : 'ready';

    const glyph = title.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || 'M';
    const item: McpMarketItem = {
      id: `reg:${rawName}`,
      name: title,
      description: description || `${rawName} 远程 MCP 服务`,
      category: '官方 MCP 市场',
      mobileCompat,
      transport: bestRemote?.transport ?? 'streamable-http',
      url: bestRemote?.url ?? '',
      requiresAuth: Boolean(bestRemote?.requiresAuth),
      ...(bestRemote?.requiresAuth ? { tokenHint: '该服务可能需要 API Key / Bearer Token' } : {}),
      ...(websiteUrl ? { websiteUrl } : {}),
      ...(repoUrl ? { repositoryUrl: repoUrl } : {}),
      permissionNote:
        mobileCompat === 'desktop-only'
          ? '该服务仅声明了桌面命令行包（stdio），手机端无法直接通过 HTTP/SSE 连接。'
          : '来自 MCP 官方开放注册中心；连接前会自动握手校验，写入类工具调用每次均需审批。',
      badgeTone: mobileCompat === 'ready' ? 'ok' : mobileCompat === 'needs-config' ? 'blue' : 'warn',
      iconGlyph: glyph,
      ...(typeof srv.version === 'string' && srv.version.trim() ? { version: srv.version.trim() } : {}),
      source: 'official-registry',
    };

    byName.set(rawName, { isLatest, item });
  }

  return {
    items: Array.from(byName.values()).map((v) => v.item),
    ...(nextCursor ? { nextCursor } : {}),
  };
}

/** 查询官方 MCP Registry，默认过滤纯桌面 stdio 包仅返回手机可直连的远程 HTTP/SSE 服务 */
export async function fetchOfficialMcpRegistry(
  options: {
    search?: string;
    limit?: number;
    cursor?: string;
    includeDesktopOnly?: boolean;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
  } = {},
): Promise<{ items: McpMarketItem[]; nextCursor?: string; hiddenDesktopCount: number }> {
  const base = (options.baseUrl ?? OFFICIAL_MCP_REGISTRY_URL).replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('version', 'latest');
  params.set('limit', String(Math.min(80, Math.max(10, options.limit ?? 50))));
  if (options.search?.trim()) params.set('search', options.search.trim());
  if (options.cursor?.trim()) params.set('cursor', options.cursor.trim());

  const res = await fetchTextWithTimeout(`${base}?${params.toString()}`, {
    fetchImpl: options.fetchImpl,
  });
  if (!res.ok) {
    throw new Error(`官方 MCP 市场暂不可用（HTTP ${res.status}）`);
  }
  const parsed = parseOfficialMcpRegistryResponse(JSON.parse(res.text));
  const desktopCount = parsed.items.filter((it) => it.mobileCompat === 'desktop-only').length;
  const items = options.includeDesktopOnly
    ? parsed.items
    : parsed.items.filter((it) => it.mobileCompat !== 'desktop-only');

  return {
    items,
    ...(parsed.nextCursor ? { nextCursor: parsed.nextCursor } : {}),
    hiddenDesktopCount: options.includeDesktopOnly ? 0 : desktopCount,
  };
}
