export type HomeCapabilityIcon =
  | 'fileText'
  | 'search'
  | 'terminal'
  | 'layers'
  | 'globe'
  | 'sparkles';

/**
 * 首页能力胶囊定义（可扩展注册表）：
 * 后续新增能力（如幻灯片、图表分析、音频纪要等）只需往 `HOME_CAPABILITIES` 追加条目即可，
 * 首页列表和 Composer 激活标签会自动同步。
 */
export interface HomeCapability {
  id: string;
  label: string;
  icon: HomeCapabilityIcon;
  /** 选中该能力后在输入框上方展示的 4 条示例提示词 */
  prompts: readonly string[];
  /** 可选：发送时自动激活计划模式 */
  planMode?: boolean;
  /** 可选：能力尚未正式接入完整管线时标注状态（默认可用） */
  badge?: string;
}

export const HOME_CAPABILITY_PAGE_SIZE = 4;

export const HOME_CAPABILITIES: readonly HomeCapability[] = [
  {
    id: 'docs',
    label: '文档处理',
    icon: 'fileText',
    prompts: [
      '帮我把上传的文档整理成结构化纪要和待办清单',
      '对比两份文档的核心差异，标出新增和删改条款',
      '把工作区里的表格数据清洗并汇总成可读报告',
      '润色这段文字，让表达更专业精炼并保留原意',
    ],
  },
  {
    id: 'research',
    label: '深度研究',
    icon: 'search',
    prompts: [
      '系统梳理某个技术方案的优缺点、成本与适用边界',
      '帮我深度调研竞品格局，输出对比维度与核心差异表',
      '从正反多个角度分析这个问题，并给出可落地的判断依据',
      '把一个复杂主题拆成研究提纲，逐步收集证据再作结论',
    ],
  },
  {
    id: 'script',
    label: '脚本工具',
    icon: 'terminal',
    prompts: [
      '写一段 Python 脚本批量处理工作区里的文件并输出结果',
      '帮我排查这段代码或命令报错的根因并给出修复方案',
      '写个自动化脚本汇总目录中的日志或表格统计信息',
      '检查当前项目结构，生成一份可复用的命令速查清单',
    ],
  },
  {
    id: 'plan',
    label: '任务规划',
    icon: 'layers',
    planMode: true,
    prompts: [
      '先出方案：把这个目标拆解成可执行的阶段、风险和验收点',
      '帮我规划一次代码重构或迁移的最小风险实施步骤',
      '把一个模糊想法整理成包含里程碑与工作量的项目计划',
      '评估这个改动会影响哪些模块，给出测试与回滚清单',
    ],
  },
  {
    id: 'web',
    label: '联网检索',
    icon: 'globe',
    prompts: [
      '检索近期公开资料并汇总关键事实，标注来源时间',
      '帮我查一下这个工具或库的最新用法与常见注意事项',
      '对比几个主流开源项目的近期更新节奏与特性支持',
      '收集公开数据并核验不同来源之间的口径差异',
    ],
  },
  {
    id: 'summary',
    label: '总结汇报',
    icon: 'sparkles',
    prompts: [
      '把零散会议记录整理成一页面向团队同步的结论稿',
      '按“背景—结论—行动项”结构重写这段汇报，控制在一分钟读完',
      '为这次阶段成果写一份清晰易读的更新说明',
      '提炼这份长材料中最关键的 5 个决策点与风险提示',
    ],
  },
] as const;

export function findHomeCapability(id: string | null | undefined): HomeCapability | undefined {
  if (!id) return undefined;
  return HOME_CAPABILITIES.find((item) => item.id === id);
}

/** 分页滑动窗口：每次展示 `pageSize` 个能力胶囊，数量不足整页时循环补齐且不重复。 */
export function visibleHomeCapabilities(
  page: number,
  pageSize: number = HOME_CAPABILITY_PAGE_SIZE,
  capabilities: readonly HomeCapability[] = HOME_CAPABILITIES,
): HomeCapability[] {
  const total = capabilities.length;
  if (total === 0) return [];
  const count = Math.min(Math.max(1, pageSize), total);
  const start = ((page * count) % total + total) % total;
  const out: HomeCapability[] = [];
  for (let i = 0; i < count; i++) {
    const item = capabilities[(start + i) % total];
    if (item) out.push(item);
  }
  return out;
}
