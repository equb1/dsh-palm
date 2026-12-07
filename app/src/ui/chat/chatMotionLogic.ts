/**
 * 会话详情页统一动效纯逻辑与常量（零 react-native 依赖，供 Node 单测与 RN 组件共用）。
 *
 * 对标 Antigravity / Codex / Claude 动效原则：
 * - 克制无过冲、统一的时长阶梯；
 * - 思考单行仅在切到新语义行时垂直轻滑，同行追加字符原地稳步延伸；
 * - 审批卡原地变形、折叠展开与顶栏横幅共享同一防列表硬跳时间窗。
 */

export const CHAT_MOTION_DURATION = {
  /** 微交互：箭头旋转、单行预览淡隐、按压反馈 */
  micro: 160,
  /** 单行切行、角标切换、只读结论淡入 */
  ticker: 180,
  /** 动作卡入场、审批卡原地收拢变形、操作栏浮现 */
  card: 240,
  /** 动作卡入场微停顿，让前一步思考/工具先落定 */
  cardDelay: 70,
  /** 思考结束后的从容留白停顿（让流体窗滚完尾字再收起） */
  thinkingDwell: 240,
  /** 思考 3 行窗结束后的从容收起时长 */
  thinkingCollapse: 260,
  /** 工具运行完成（✓ / ×）温和定格时长 */
  toolSettle: 260,
  /** 顶栏横幅（引擎切换/只读/计划/报错）滑展收起 */
  banner: 220,
  /** 正文原地柔光涌现周期（Antigravity Chunk Opacity Bloom） */
  streamFade: 320,
  /** 统一呼吸点半周期（完整一轮 1600ms） */
  pulseHalf: 800,
  /** Codex 风格微光文字律动周期 */
  shimmerCycle: 1500,
  /** 切换完整模式成功后停留确认时长 */
  engineDoneHold: 360,
  /** 变形/折叠期抑制 FlatList 无动画硬跳窗口 */
  suppressScrollMs: 340,
  /** 展开长思考/过程段时延长抑制滚底窗口，防止读到一半被拽回底部 */
  toggleExpandSuppressMs: 560,
} as const;

export interface StepRelayTiming {
  delayMs: number;
  durationMs: number;
  translateY: number;
}

/**
 * 对标 dsh-Go 的从容步骤接棒节拍（思考 → 工具 → 下一段思考）：
 * 根据前驱块与当前块的语义切换，给出恰当的留白停顿与柔和入场时长，
 * 避免一步刚结束下一步 0ms 砸出来显得急促。
 */
export function computeStepRelayTiming(
  prevKind: string | undefined,
  nextKind: string,
): StepRelayTiming {
  if (nextKind === 'tool') {
    if (prevKind === 'thinking') {
      return { delayMs: 110, durationMs: 285, translateY: 12 };
    }
    if (prevKind === 'tool') {
      return { delayMs: 65, durationMs: 260, translateY: 10 };
    }
    return { delayMs: 45, durationMs: 260, translateY: 10 };
  }
  if (nextKind === 'thinking') {
    if (prevKind === 'tool') {
      return { delayMs: 95, durationMs: 280, translateY: 11 };
    }
    if (prevKind === 'thinking') {
      return { delayMs: 100, durationMs: 280, translateY: 11 };
    }
    return { delayMs: 0, durationMs: 260, translateY: 10 };
  }
  return { delayMs: 45, durationMs: 250, translateY: 9 };
}

/**
 * 判定思考单行预览是否发生了“实质切行”：
 * - 首次出现或清空不做切行动画（直接显示）；
 * - 同一句/同一行内增量追加字符（如「正在分析」→「正在分析文件结构」）不触发垂直跳滑，原地稳定延伸；
 * - 模型切入下一行思路或完全换句时返回 true，触发 180ms 垂直轻滑切换。
 */
export function shouldTransitionTickerLine(prevLine: string, nextLine: string): boolean {
  const prev = prevLine.trim();
  const next = nextLine.trim();
  if (!prev || !next || prev === next) return false;
  if (next.startsWith(prev) || prev.startsWith(next)) return false;

  // 同行尾部标点/截断窗口微调（前 10 字一致视为同行续写）
  const anchorLen = Math.min(10, Math.floor(Math.min(prev.length, next.length) * 0.75));
  if (anchorLen >= 5 && next.slice(0, anchorLen) === prev.slice(0, anchorLen)) {
    return false;
  }
  return true;
}

/**
 * 审批卡/动作卡原地高度变形时长：按高度差平滑映射到 [180ms, 260ms]，
 * 兼顾小改动利落与大坍缩从容。
 */
export function computeMorphDurationMs(fromHeight: number, toHeight: number): number {
  const delta = Math.abs(Math.max(0, fromHeight) - Math.max(0, toHeight));
  return Math.min(260, Math.max(180, Math.round(175 + delta * 0.22)));
}

/**
 * 动作卡首次出现高度展开时长：按卡片测量高度平滑映射到 [220ms, 300ms]，
 * 小卡片利落浮出、大审批/计划卡从容推开列表，避免第 0 帧硬撑顿跳。
 */
export function computeCardEntranceDurationMs(height: number): number {
  const safe = Number.isFinite(height) ? Math.max(0, height) : 0;
  return Math.min(300, Math.max(220, Math.round(205 + safe * 0.24)));
}

/** 规范化引擎启动进度比例到 [0.06, 1]（0 表示尚未上报明确百分比，进入微光流扫态） */
export function normalizeEngineProgress(progress: number): {
  ratio: number;
  indeterminate: boolean;
} {
  if (!Number.isFinite(progress) || progress <= 0) {
    return { ratio: 0.24, indeterminate: true };
  }
  if (progress >= 100) {
    return { ratio: 1, indeterminate: false };
  }
  return {
    ratio: Math.max(0.1, Math.min(0.96, progress / 100)),
    indeterminate: false,
  };
}
