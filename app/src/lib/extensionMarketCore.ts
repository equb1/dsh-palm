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
  hasExplicitSkillAuthEvidence,
  parseSkillMarkdown,
  sanitizeSkillSlug,
  type PersonalSkill,
  type SkillCategory,
} from './skillsCore';

export const SKILLHUB_BASE_URL = 'https://lightmake.site';
export const SKILLHUB_SITE_URL = 'https://skillhub.cn';
export const OFFICIAL_MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1/servers';
export const OFFICIAL_MCP_REGISTRY_SITE_URL = 'https://registry.modelcontextprotocol.io';

export const SKILLHUB_SERVER_CATEGORIES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'all', label: '全部热门' },
  { id: 'office-efficiency', label: '办公提效' },
  { id: 'dev-programming', label: '开发编程' },
  { id: 'knowledge-management', label: '知识管理' },
  { id: 'content-creation', label: '内容创作' },
  { id: 'data-analysis', label: '数据分析' },
  { id: 'life-service', label: '生活服务' },
  { id: 'ai-agent', label: 'AI 智能体' },
  { id: 'design-media', label: '设计媒体' },
];

export const MCP_REGISTRY_TOPICS: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: '全部目录' },
  { id: 'github', label: 'GitHub' },
  { id: 'docs', label: '文档知识' },
  { id: 'search', label: '联网检索' },
  { id: 'notion', label: 'Notion' },
  { id: 'database', label: '数据库' },
  { id: 'finance', label: '金融行情' },
  { id: 'weather', label: '天气地图' },
  { id: 'slack', label: '团队协作' },
];

const MARKET_FETCH_TIMEOUT_MS = 12_000;

/** 提取公开域名的主域（如 `mcp.deepwiki.com` → `deepwiki.com`），提升官网图标命中率 */
function apexHostOf(host: string): string | null {
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return null;
  const tail2 = parts.slice(-2).join('.');
  // 常见二级公共后缀（.co.uk / .com.cn / .org.cn 等）保留三段
  if (/^(?:co|com|org|net|gov|edu)\.[a-z]{2}$/i.test(tail2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return tail2;
}

/** 从 GitHub 仓库/组织 URL 提取 96px PNG 头像地址 */
function githubAvatarPngFromUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.hostname !== 'github.com' && u.hostname !== 'www.github.com') return undefined;
    const owner = u.pathname.split('/').filter(Boolean)[0];
    if (!owner || owner === 'settings' || owner === 'topics' || owner === 'orgs') return undefined;
    return `https://github.com/${encodeURIComponent(owner)}.png?size=96`;
  } catch {
    return undefined;
  }
}

/** 从网站 URL 或端点推导 Android Fresco 兼容的真实 PNG 图标候选链（彻底避开 .ico 与 .svg） */
export function deriveSitePngIconCandidates(...urls: Array<string | undefined>): string[] {
  const hosts: string[] = [];
  const origins = new Map<string, string>();
  const addHost = (host: string, origin?: string) => {
    const lower = host.toLowerCase();
    if (
      !lower ||
      lower === 'localhost' ||
      lower.endsWith('.local') ||
      lower.endsWith('.example.com') ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(lower)
    ) {
      return;
    }
    if (!hosts.includes(lower)) {
      hosts.push(lower);
      if (origin) origins.set(lower, origin);
    }
    const apex = apexHostOf(lower);
    if (apex && !hosts.includes(apex)) {
      hosts.push(apex);
      origins.set(apex, `https://${apex}`);
    }
  };

  for (const raw of urls) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      addHost(u.hostname, u.origin);
    } catch {
      continue;
    }
  }

  const out: string[] = [];
  const pushUnique = (u: string | undefined) => {
    if (u && !out.includes(u)) out.push(u);
  };

  for (const host of hosts.slice(0, 2)) {
    pushUnique(`https://api.faviconkit.com/${encodeURIComponent(host)}/128`);
  }
  for (const host of hosts.slice(0, 2)) {
    pushUnique(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`);
  }
  for (const host of hosts.slice(0, 2)) {
    const origin = origins.get(host) ?? `https://${host}`;
    pushUnique(`${origin}/apple-touch-icon.png`);
  }
  return out;
}

/** 兼容旧导出：返回首个可用 PNG 图标 URL */
export function deriveSiteFaviconUrl(...urls: Array<string | undefined>): string | undefined {
  return deriveSitePngIconCandidates(...urls)[0];
}

/** 从 MCP Registry `icons`、GitHub 仓库与官网生成有序 PNG 图标候选链（跳过 Android 不支持的 .svg / .ico） */
export function resolveMcpIconUrls(
  icons: unknown,
  websiteUrl?: string,
  endpointUrl?: string,
  repositoryUrl?: string,
): string[] {
  const out: string[] = [];
  const pushUnique = (u: string | undefined) => {
    if (u && !out.includes(u)) out.push(u);
  };

  if (Array.isArray(icons)) {
    for (const raw of icons) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      const src = typeof rec.src === 'string' ? rec.src.trim() : '';
      const mime = typeof rec.mimeType === 'string' ? rec.mimeType.toLowerCase() : '';
      if (!src.startsWith('http://') && !src.startsWith('https://')) continue;
      if (
        mime.includes('svg') ||
        mime.includes('icon') ||
        /\.(?:svg|ico)(?:\?|$)/i.test(src)
      ) {
        continue;
      }
      pushUnique(src);
    }
  }

  pushUnique(githubAvatarPngFromUrl(repositoryUrl));
  for (const cand of deriveSitePngIconCandidates(websiteUrl, endpointUrl)) {
    pushUnique(cand);
  }
  return out.slice(0, 6);
}

/** 兼容单图标导出：返回首个高兼容位图图标 URL */
export function resolveMcpIconUrl(
  icons: unknown,
  websiteUrl?: string,
  endpointUrl?: string,
  repositoryUrl?: string,
): string | undefined {
  return resolveMcpIconUrls(icons, websiteUrl, endpointUrl, repositoryUrl)[0];
}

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
  sourceLabel?: string;
  sourceUrl?: string;
  requiresApiKey?: boolean;
  version?: string;
  tags: string[];
  source: 'skillhub';
}

export interface SkillHubPageResult {
  items: SkillMarketItem[];
  total: number;
  page: number;
  hasMore: boolean;
}

export type McpMobileCompat = 'ready' | 'needs-config' | 'desktop-only';
export type McpAuthMode = 'none' | 'oauth' | 'tencent-docs-poll' | 'token';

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
  /** 推荐鉴权方式：none=免密直连；oauth=标准 MCP OAuth 2.1；tencent-docs-poll=标准 OAuth + 微信跨 App 自动轮询；token=静态 API Key */
  authMode?: McpAuthMode;
  tokenHint?: string;
  /** 官方授权 / 获取 Token 的网页地址（应用内一键打开） */
  tokenUrl?: string;
  iconUrl?: string;
  /** 多源 PNG 图标兜底链（Android Fresco 遇失败自动顺延下一候选） */
  iconUrls?: string[];
  websiteUrl?: string;
  repositoryUrl?: string;
  sourceLabel?: string;
  sourceUrl?: string;
  permissionNote: string;
  badgeTone: 'blue' | 'ok' | 'violet' | 'warn' | 'gold';
  iconGlyph: string;
  version?: string;
  source: 'curated' | 'official-registry';
}

/** 对标 WorkBuddy「连接器」页的高频移动端精选连接器目录（附真实站点图标与官方引用源） */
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
    authMode: 'none',
    iconUrl: 'https://api.faviconkit.com/deepwiki.com/128',
    iconUrls: [
      'https://api.faviconkit.com/deepwiki.com/128',
      'https://www.google.com/s2/favicons?domain=deepwiki.com&sz=128',
      'https://github.com/CognitionAI.png?size=96',
    ],
    websiteUrl: 'https://deepwiki.com',
    sourceLabel: 'Devin / DeepWiki 官方',
    sourceUrl: 'https://deepwiki.com',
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
    authMode: 'none',
    iconUrl: 'https://api.faviconkit.com/context7.com/128',
    iconUrls: [
      'https://api.faviconkit.com/context7.com/128',
      'https://www.google.com/s2/favicons?domain=context7.com&sz=128',
      'https://github.com/upstash.png?size=96',
    ],
    websiteUrl: 'https://context7.com',
    sourceLabel: 'Upstash / Context7 官方',
    sourceUrl: 'https://context7.com',
    permissionNote: '公开只读文档检索服务，无需登录或配置 Token。',
    badgeTone: 'ok',
    iconGlyph: 'C7',
    source: 'curated',
  },
  {
    id: 'curated-cloudflare-docs',
    name: 'Cloudflare 开发文档',
    description: '实时检索 Cloudflare Workers、Pages、R2、D1 与 AI Gateway 官方最新文档与最佳实践。',
    category: '开发与文档',
    mobileCompat: 'ready',
    transport: 'sse',
    url: 'https://docs.mcp.cloudflare.com/sse',
    requiresAuth: false,
    authMode: 'none',
    iconUrl: 'https://github.com/cloudflare.png?size=96',
    iconUrls: [
      'https://github.com/cloudflare.png?size=96',
      'https://api.faviconkit.com/cloudflare.com/128',
      'https://www.google.com/s2/favicons?domain=cloudflare.com&sz=128',
    ],
    websiteUrl: 'https://developers.cloudflare.com',
    sourceLabel: 'Cloudflare 官方 MCP',
    sourceUrl: 'https://github.com/cloudflare/mcp-server-cloudflare',
    permissionNote: '官方公开只读技术文档检索服务，免密直接连接。',
    badgeTone: 'warn',
    iconGlyph: 'CF',
    source: 'curated',
  },
  {
    id: 'curated-semgrep',
    name: 'Semgrep 代码安全审查',
    description: '使用 Semgrep 规则实时扫描代码片段的常见安全漏洞、注入风险与合规问题。',
    category: '开发与文档',
    mobileCompat: 'ready',
    transport: 'streamable-http',
    url: 'https://mcp.semgrep.ai/mcp',
    requiresAuth: false,
    authMode: 'none',
    iconUrl: 'https://github.com/semgrep.png?size=96',
    iconUrls: [
      'https://github.com/semgrep.png?size=96',
      'https://api.faviconkit.com/semgrep.dev/128',
      'https://www.google.com/s2/favicons?domain=semgrep.dev&sz=128',
    ],
    websiteUrl: 'https://semgrep.dev',
    sourceLabel: 'Semgrep 官方 MCP',
    sourceUrl: 'https://mcp.semgrep.ai',
    permissionNote: '公开代码静态安全审查端点，无需配置密钥即可体验。',
    badgeTone: 'ok',
    iconGlyph: 'SG',
    source: 'curated',
  },
  {
    id: 'curated-tencent-docs',
    name: '腾讯文档',
    description: '连接腾讯文档官方 MCP，直接创建、搜索、阅读与编辑在线文档、表格、幻灯片与收集表。',
    category: '办公协同',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://docs.qq.com/openapi/mcp',
    requiresAuth: true,
    authMode: 'tencent-docs-poll',
    tokenUrl: 'https://docs.qq.com/scenario/open-claw.html?nlc=1',
    tokenHint: '支持跳转微信授权，切回自动同步（免复制 Token）',
    iconUrl: 'https://api.faviconkit.com/docs.qq.com/128',
    iconUrls: [
      'https://api.faviconkit.com/docs.qq.com/128',
      'https://www.google.com/s2/favicons?domain=docs.qq.com&sz=128',
      'https://docs.qq.com/apple-touch-icon.png',
    ],
    websiteUrl: 'https://docs.qq.com/home',
    sourceLabel: '腾讯文档官方 MCP',
    sourceUrl: 'https://docs.qq.com/scenario/open-claw.html?nlc=1',
    permissionNote: 'Token 仅加密保存在手机安全区；只读查询自动执行，新建/修改文档将弹窗确认。',
    badgeTone: 'blue',
    iconGlyph: '腾',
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
    authMode: 'token',
    tokenUrl: 'https://open.feishu.cn/app',
    tokenHint: '飞书 MCP 服务地址 + Bearer Token / User Access Token',
    iconUrl: 'https://api.faviconkit.com/feishu.cn/128',
    iconUrls: [
      'https://api.faviconkit.com/feishu.cn/128',
      'https://www.google.com/s2/favicons?domain=feishu.cn&sz=128',
      'https://github.com/larksuite.png?size=96',
    ],
    websiteUrl: 'https://open.feishu.cn',
    sourceLabel: '飞书开放平台',
    sourceUrl: 'https://open.feishu.cn',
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
    authMode: 'token',
    tokenUrl: 'https://www.notion.so/my-integrations',
    tokenHint: '粘贴 Notion Integration Token (ntn_...)，也可在手动页尝试 OAuth',
    iconUrl: 'https://api.faviconkit.com/notion.so/128',
    iconUrls: [
      'https://api.faviconkit.com/notion.so/128',
      'https://www.google.com/s2/favicons?domain=notion.so&sz=128',
      'https://github.com/makenotion.png?size=96',
    ],
    websiteUrl: 'https://www.notion.so/my-integrations',
    sourceLabel: 'Notion 官方 MCP',
    sourceUrl: 'https://developers.notion.com',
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
    authMode: 'token',
    tokenUrl: 'https://github.com/settings/tokens',
    tokenHint: '粘贴 GitHub Personal Access Token (ghp_... / github_pat_...)',
    iconUrl: 'https://github.com/github.png?size=96',
    iconUrls: [
      'https://github.com/github.png?size=96',
      'https://api.faviconkit.com/github.com/128',
      'https://www.google.com/s2/favicons?domain=github.com&sz=128',
    ],
    websiteUrl: 'https://github.com/settings/tokens',
    sourceLabel: 'GitHub 官方 MCP',
    sourceUrl: 'https://github.com/github/github-mcp-server',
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
    authMode: 'token',
    tokenUrl: 'https://linear.app/settings/api',
    tokenHint: '粘贴 Linear API Key (lin_api_...)',
    iconUrl: 'https://github.com/linear.png?size=96',
    iconUrls: [
      'https://github.com/linear.png?size=96',
      'https://api.faviconkit.com/linear.app/128',
      'https://www.google.com/s2/favicons?domain=linear.app&sz=128',
    ],
    websiteUrl: 'https://linear.app/settings/api',
    sourceLabel: 'Linear 官方 MCP',
    sourceUrl: 'https://linear.app/docs/mcp',
    permissionNote: 'Token 加密保存于本机；修改任务状态或新建工单需经你确认。',
    badgeTone: 'blue',
    iconGlyph: 'L',
    source: 'curated',
  },
  {
    id: 'curated-sentry',
    name: 'Sentry 线上报错监控',
    description: '直接查看线上应用异常堆栈、影响用户数与最近发版回归，手机随时排障。',
    category: '开发与文档',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://mcp.sentry.dev/mcp',
    requiresAuth: true,
    authMode: 'token',
    tokenUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
    tokenHint: '粘贴 Sentry Auth Token',
    iconUrl: 'https://github.com/getsentry.png?size=96',
    iconUrls: [
      'https://github.com/getsentry.png?size=96',
      'https://api.faviconkit.com/sentry.io/128',
      'https://www.google.com/s2/favicons?domain=sentry.io&sz=128',
    ],
    websiteUrl: 'https://sentry.io',
    sourceLabel: 'Sentry 官方 MCP',
    sourceUrl: 'https://mcp.sentry.dev',
    permissionNote: '只读查错免弹窗，更新 Issue 状态需经你审批。',
    badgeTone: 'violet',
    iconGlyph: 'S',
    source: 'curated',
  },
  {
    id: 'curated-supabase',
    name: 'Supabase 云数据库',
    description: '查询项目表结构、执行只读 SQL 统计与查看 Edge Functions 日志。',
    category: '开发与文档',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://mcp.supabase.com/mcp',
    requiresAuth: true,
    authMode: 'token',
    tokenUrl: 'https://supabase.com/dashboard/account/tokens',
    tokenHint: '粘贴 Supabase Personal Access Token (sbp_...)',
    iconUrl: 'https://github.com/supabase.png?size=96',
    iconUrls: [
      'https://github.com/supabase.png?size=96',
      'https://api.faviconkit.com/supabase.com/128',
      'https://www.google.com/s2/favicons?domain=supabase.com&sz=128',
    ],
    websiteUrl: 'https://supabase.com/dashboard/account/tokens',
    sourceLabel: 'Supabase 官方 MCP',
    sourceUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
    permissionNote: '数据库变更或迁移操作均会触发弹窗审批保护。',
    badgeTone: 'ok',
    iconGlyph: 'SB',
    source: 'curated',
  },
  {
    id: 'curated-figma',
    name: 'Figma 设计稿',
    description: '读取设计稿图层结构、配色变量与组件标注，辅助前端还原与设计评审。',
    category: '办公协同',
    mobileCompat: 'needs-config',
    transport: 'streamable-http',
    url: 'https://mcp.figma.com/mcp',
    requiresAuth: true,
    authMode: 'token',
    tokenUrl: 'https://www.figma.com/developers/api#access-tokens',
    tokenHint: '粘贴 Figma Personal Access Token',
    iconUrl: 'https://github.com/figma.png?size=96',
    iconUrls: [
      'https://github.com/figma.png?size=96',
      'https://api.faviconkit.com/figma.com/128',
      'https://www.google.com/s2/favicons?domain=figma.com&sz=128',
    ],
    websiteUrl: 'https://www.figma.com/developers/api',
    sourceLabel: 'Figma 官方 MCP',
    sourceUrl: 'https://www.figma.com',
    permissionNote: '读取设计资源安全免打扰，Token 加密存储于手机安全区。',
    badgeTone: 'warn',
    iconGlyph: 'F',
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
    authMode: 'token',
    tokenUrl: 'https://www.home-assistant.io/docs/authentication/#your-account-profile',
    tokenHint: 'Home Assistant 长期访问令牌（Long-Lived Access Token）',
    iconUrl: 'https://github.com/home-assistant.png?size=96',
    iconUrls: [
      'https://github.com/home-assistant.png?size=96',
      'https://api.faviconkit.com/home-assistant.io/128',
      'https://www.google.com/s2/favicons?domain=home-assistant.io&sz=128',
    ],
    websiteUrl: 'https://www.home-assistant.io/integrations/mcp_server/',
    sourceLabel: 'Home Assistant 官方集成',
    sourceUrl: 'https://www.home-assistant.io/integrations/mcp_server/',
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

/**
 * 规范化 SkillHub 网页链接：
 * SkillHub 接口返回的 homepage 常带 `api.skillhub.cn`（API 域名，浏览器直接打开为空白），
 * 统一转换为真实可访问的官网域名 `https://skillhub.cn/...`。
 */
export function normalizeSkillHubWebUrl(rawUrl: string | undefined, slug: string): string {
  const fallback = `${SKILLHUB_SITE_URL}/skills/${encodeURIComponent(slug)}`;
  const raw = String(rawUrl ?? '').trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return fallback;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host === 'api.skillhub.cn' || host === 'lightmake.site' || host === 'www.skillhub.cn') {
      return `${SKILLHUB_SITE_URL}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return parsed.toString();
  } catch {
    return fallback;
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

    const resolvedIcon =
      typeof rec.iconUrl === 'string' && rec.iconUrl.startsWith('http')
        ? rec.iconUrl
        : typeof rec.icon_url === 'string' && rec.icon_url.startsWith('http')
          ? rec.icon_url
          : typeof publisher?.logoUrl === 'string' && publisher.logoUrl.startsWith('http')
            ? publisher.logoUrl
            : undefined;
    const rawHomepage =
      typeof rec.homepage === 'string' && rec.homepage.startsWith('http') ? rec.homepage : undefined;
    const sourceUrl = normalizeSkillHubWebUrl(rawHomepage, slug);
    const homepage = rawHomepage ? sourceUrl : undefined;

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
      ...(resolvedIcon ? { iconUrl: resolvedIcon } : {}),
      ...(homepage ? { homepage } : {}),
      sourceLabel: 'SkillHub 开放市场',
      sourceUrl,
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

/** 分页拉取 SkillHub 技能列表（支持服务端分类筛选、翻页加载更多与实时语义检索） */
export async function fetchSkillHubPage(
  options: {
    page?: number;
    pageSize?: number;
    category?: string;
    query?: string;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
  } = {},
): Promise<SkillHubPageResult> {
  const base = (options.baseUrl ?? SKILLHUB_BASE_URL).replace(/\/+$/, '');
  const cleanQuery = (options.query ?? '').trim();
  const pageSize = Math.min(50, Math.max(10, options.pageSize ?? 24));
  const page = Math.max(1, Math.trunc(options.page ?? 1));

  if (cleanQuery) {
    const url = `${base}/api/v1/search?q=${encodeURIComponent(cleanQuery)}&limit=${pageSize}`;
    const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
    if (!res.ok) throw new Error(`SkillHub 搜索失败（HTTP ${res.status}）`);
    const items = parseSkillHubListResponse(JSON.parse(res.text));
    return { items, total: items.length, page: 1, hasMore: false };
  }

  const params = new URLSearchParams();
  params.set('sortBy', 'downloads');
  params.set('order', 'desc');
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  if (options.category && options.category !== 'all') {
    params.set('category', options.category);
  }
  const url = `${base}/api/skills?${params.toString()}`;
  const res = await fetchTextWithTimeout(url, { fetchImpl: options.fetchImpl });
  if (!res.ok) throw new Error(`SkillHub 热门榜加载失败（HTTP ${res.status}）`);
  const parsedJson = JSON.parse(res.text) as { data?: { total?: unknown } };
  const items = parseSkillHubListResponse(parsedJson);
  const rawTotal = parsedJson?.data?.total;
  const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) ? rawTotal : items.length;
  const hasMore = items.length > 0 && page * pageSize < total;
  return { items, total, page, hasMore };
}

/** 拉取 SkillHub 热门技能榜 */
export async function fetchSkillHubFeatured(
  options: { pageSize?: number; fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<SkillMarketItem[]> {
  const res = await fetchSkillHubPage({
    page: 1,
    pageSize: options.pageSize ?? 24,
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
  });
  return res.items;
}

/** 在 SkillHub 在线语义搜索技能 */
export async function searchSkillHub(
  query: string,
  options: { limit?: number; fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<SkillMarketItem[]> {
  const res = await fetchSkillHubPage({
    page: 1,
    pageSize: options.limit ?? 24,
    query,
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
  });
  return res.items;
}

/** 根据远程 MCP 端点 URL 自动匹配已知官方授权 / Token 获取页（兼容 AI 自动添加的 MCP） */
export function findMcpAuthGuideByUrl(
  rawUrl: string,
): { label: string; tokenUrl: string; authMode?: McpAuthMode } | null {
  const lower = String(rawUrl ?? '').toLowerCase();
  if (!lower) return null;
  if (lower.includes('docs.qq.com')) {
    return {
      label: '腾讯文档官方授权页',
      tokenUrl: 'https://docs.qq.com/scenario/open-claw.html?nlc=1',
      authMode: 'tencent-docs-poll',
    };
  }
  for (const item of CURATED_MCP_CONNECTORS) {
    if (!item.tokenUrl) continue;
    try {
      if (item.url) {
        const host = new URL(item.url).hostname.toLowerCase();
        if (host && lower.includes(host)) {
          return {
            label: `${item.name} 授权页`,
            tokenUrl: item.tokenUrl,
            ...(item.authMode ? { authMode: item.authMode } : {}),
          };
        }
      }
    } catch {
      // ignore
    }
  }
  if (lower.includes('feishu.cn') || lower.includes('larksuite.com')) {
    return { label: '飞书开放平台', tokenUrl: 'https://open.feishu.cn/app', authMode: 'token' };
  }
  return null;
}

export interface SkillMcpRequirement {
  usesMcp: boolean;
  requiresAuth: boolean;
  endpoints: string[];
  tokenUrl?: string;
  primaryEnv?: string;
  summary?: string;
}

/** 剥离 SKILL.md 顶部的 YAML frontmatter，供 MarkdownView 干净渲染正文规范 */
export function stripSkillFrontmatter(markdown: string): string {
  const raw = String(markdown ?? '').trim();
  const match = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(raw);
  return match ? (match[1] ?? '').trim() : raw;
}

/**
 * 精准识别 Skill 的 SKILL.md 是否真正依赖外部 MCP 连接器与 API Key/Token：
 * - 严格避免正文泛泛提到 "token" / "API Key" / "MCP"（如代码审计规范、找技能指南、安全文档）导致误报；
 * - 仅采信高置信度信号：显式 MCP 端点 URL、frontmatter 声明、mcporter/mcpServers 真实配置指令、
 *   SkillHub 官方 `requires_api_key=true` 标签或明确的环境变量/Authorization 配置命令。
 */
export function detectSkillMcpRequirement(
  markdown: string,
  meta?: { requiresApiKey?: boolean },
): SkillMcpRequirement {
  const raw = String(markdown ?? '');
  const endpointMatches = [
    ...raw.matchAll(/https?:\/\/[^\s"'`<>)\]]+(?:\/mcp(?:\/[^\s"'`<>)\]]*)?|\/sse(?:\/[^\s"'`<>)\]]*)?)/gi),
  ];
  const endpoints: string[] = [];
  for (const m of endpointMatches) {
    const cleaned = (m[0] ?? '').replace(/[.,;。，；]+$/, '');
    const valid = validateMcpUrl(cleaned);
    if (valid && !endpoints.includes(valid)) endpoints.push(valid);
  }

  // 1. 解析 YAML frontmatter 显式声明（metadata.openclaw.tokenUrl / primaryEnv / requiresApiKey / allowedMcpServers）
  let tokenUrl: string | undefined;
  let primaryEnv: string | undefined;
  const parsed = parseSkillMarkdown('_probe', raw);
  if (parsed?.tokenUrl) tokenUrl = parsed.tokenUrl;
  if (parsed?.primaryEnv) primaryEnv = parsed.primaryEnv;

  const matchedGuide = endpoints[0] ? findMcpAuthGuideByUrl(endpoints[0]) : null;
  if (!tokenUrl && matchedGuide?.tokenUrl) {
    tokenUrl = matchedGuide.tokenUrl;
  }

  // 2. 高置信度 MCP 依赖判定（不再因正文中泛泛提及 "MCP 工具/概念" 误报）
  const hasExplicitMcpConfig =
    Boolean(parsed?.allowedMcpServers && parsed.allowedMcpServers.length > 0) ||
    /"mcpServers"\s*:\s*\{/i.test(raw) ||
    /\bmcporter\s+(?:call|config\s+add)\b/i.test(raw);
  const usesMcp = endpoints.length > 0 || hasExplicitMcpConfig;

  // 3. 高置信度 API Key / Token 依赖判定（严格排除否定语境与泛泛讨论）
  const explicitMetadataAuth =
    meta?.requiresApiKey === true ||
    parsed?.requiresApiKey === true ||
    Boolean(parsed?.tokenUrl) ||
    Boolean(primaryEnv);

  const explicitNoKeyDisclaimer =
    /(?:无需|不需要|免)\s*(?:api[\s_-]?key|token|密钥|令牌|鉴权)|(?:no|without)\s+api[\s_-]?key(?:\s+required)?/i.test(
      raw,
    );

  const explicitEnvMatch = raw.match(
    /(?:^|\n)\s*(?:export|set)\s+([A-Z][A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|TOKEN))\s*=/m,
  );
  if (!primaryEnv && !explicitNoKeyDisclaimer && explicitEnvMatch?.[1]) {
    primaryEnv = explicitEnvMatch[1];
  }

  const hasExplicitAuthSetup =
    Boolean(matchedGuide && matchedGuide.authMode !== 'none') ||
    hasExplicitSkillAuthEvidence(raw);

  const requiresAuth =
    explicitMetadataAuth || (!explicitNoKeyDisclaimer && hasExplicitAuthSetup);

  if (!usesMcp && !requiresAuth) {
    return { usesMcp: false, requiresAuth: false, endpoints: [] };
  }

  const endpointPart = endpoints[0] ? `（端点 ${endpoints[0]}）` : '';
  const envPart = primaryEnv ? `（令牌字段：${primaryEnv}）` : '';
  const summary = usesMcp
    ? `需联动外部 MCP${endpointPart}${requiresAuth ? `，并完成授权${envPart}` : ''}。`
    : `需配置对应服务的 API Key / 授权 Token${envPart}。`;

  return {
    usesMcp,
    requiresAuth,
    endpoints,
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(primaryEnv ? { primaryEnv } : {}),
    summary,
  };
}

/** 从 SkillHub 免解压直拉 SKILL.md 并转为本地 PersonalSkill（完整保留 iconUrl / requiresApiKey / tokenUrl / primaryEnv） */
export async function fetchSkillHubSkill(
  slug: string,
  options: {
    fallbackMeta?: Partial<
      Pick<SkillMarketItem, 'name' | 'description' | 'category' | 'tags' | 'requiresApiKey' | 'iconUrl'>
    >;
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

  const req = detectSkillMcpRequirement(res.text, {
    requiresApiKey: options.fallbackMeta?.requiresApiKey,
  });

  const resolvedIconUrl = parsed.iconUrl || options.fallbackMeta?.iconUrl;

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
    ...(req.requiresAuth || options.fallbackMeta?.requiresApiKey
      ? {
          requiresApiKey: true,
          requiresApiKeySource: options.fallbackMeta?.requiresApiKey
            ? ('market' as const)
            : parsed.tokenUrl || parsed.primaryEnv
              ? ('frontmatter' as const)
              : ('detected' as const),
        }
      : {}),
    ...(req.tokenUrl && !parsed.tokenUrl ? { tokenUrl: req.tokenUrl } : {}),
    ...(req.primaryEnv && !parsed.primaryEnv ? { primaryEnv: req.primaryEnv } : {}),
    ...(resolvedIconUrl ? { iconUrl: resolvedIconUrl } : {}),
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
    const iconUrls = resolveMcpIconUrls(srv.icons, websiteUrl, bestRemote?.url, repoUrl);
    const iconUrl = iconUrls[0];
    const registryUrl = `${OFFICIAL_MCP_REGISTRY_SITE_URL}/?search=${encodeURIComponent(rawName)}`;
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
      ...(iconUrl ? { iconUrl } : {}),
      ...(iconUrls.length > 0 ? { iconUrls } : {}),
      ...(websiteUrl ? { websiteUrl } : {}),
      ...(repoUrl ? { repositoryUrl: repoUrl } : {}),
      sourceLabel: 'MCP Official Registry',
      sourceUrl: websiteUrl || repoUrl || registryUrl,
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
const REGISTRY_ZH_SEARCH_MAP: ReadonlyArray<[RegExp, string]> = [
  [/文档|知识库|笔记/u, 'docs'],
  [/数据库|表格|sql/iu, 'database'],
  [/代码|仓库|研发/u, 'github'],
  [/设计|原型|画图/u, 'figma'],
  [/天气|地图|出行/u, 'weather'],
  [/搜索|检索|联网/u, 'search'],
  [/日历|日程|邮件/u, 'calendar'],
  [/金融|股票|行情/u, 'finance'],
  [/协作|办公|看板|任务/u, 'slack'],
];

function normalizeRegistrySearchQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
  for (const [re, mapped] of REGISTRY_ZH_SEARCH_MAP) {
    if (re.test(trimmed)) return mapped;
  }
  return trimmed;
}

export async function fetchOfficialMcpRegistry(
  options: {
    search?: string;
    limit?: number;
    cursor?: string;
    includeDesktopOnly?: boolean;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
  } = {},
): Promise<{
  items: McpMarketItem[];
  nextCursor?: string;
  hiddenDesktopCount: number;
  hasMore: boolean;
}> {
  const base = (options.baseUrl ?? OFFICIAL_MCP_REGISTRY_URL).replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('version', 'latest');
  params.set('limit', String(Math.min(100, Math.max(10, options.limit ?? 60))));
  const normalizedSearch = options.search?.trim() ? normalizeRegistrySearchQuery(options.search) : '';
  if (normalizedSearch) params.set('search', normalizedSearch);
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
    hasMore: Boolean(parsed.nextCursor),
  };
}
