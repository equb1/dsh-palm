/**
 * 轻引擎「空口预告早停（Premature Narration Stop）」检测与自动续推守卫。
 *
 * 解决快模型（如 V4.1-Flash）偶尔在 Step 1 输出一句“我先做多视角检索……”
 * 却漏发 `tool_calls` 直接 `finish_reason: stop` 导致回合提前结束的问题。
 * 纯 TypeScript 模块（零 RN 依赖，Node 单测可直接覆盖）。
 */

export const PREMATURE_NARRATION_NUDGE =
  '【系统续推】你刚才仅口头说明了准备执行的操作，尚未真正发起任何工具调用。请现在立即调用对应工具获取真实结果，完成后再向用户输出最终完整答复（不要再重复过渡预告）。';

const SKILL_BANNER_LINE_RE = /^\s*>\s*已按技能[「《"'][^」》"']+[」》"']执行\s*(?:\r?\n|$)/;

const USER_QUESTION_OR_PROMPT_RE =
  /[？?]|(?:请提供|请告诉我|请补充|请确认|需要你|你希望|你想(?:要|看|查)|方便发一下)/;

const ZH_PROMISE_ACTION_RE =
  /(?:我先|先来|先做|先去|现在先|接下来(?:我)?(?:将|会|先)?|下面(?:我)?(?:将|会|先)?|马上|立刻|正在|让我先|首先(?:我)?(?:来|先|将|会)?|我将|我会先|我来帮你(?:先)?|我帮你(?:先)?).{0,36}(?:搜索|检索|查询|查找|查一下|查证|看看|查看|读取|获取|调用|新建|创建|生成|分析|核实|验证|执行|打开|访问|运行|检查|排查|整理|定位|拉取)/;

const EN_PROMISE_ACTION_RE =
  /\b(?:I(?:'ll| will) (?:first |now )?(?:search|check|look up|fetch|read|call|query|create|inspect|run)|Let me (?:first )?(?:search|check|look up|fetch|read|call|query|inspect))\b/i;

/**
 * 判断模型在 `toolCalls.length === 0` 时吐出的正文是否属于“只口头预告要动手，却忘了调工具”的半截输出。
 * 严格排除：
 * - 长篇实质性回答（> 280 字、含 3 条以上列表项、或已包含真实 URL）；
 * - 向用户提问或索要澄清的回复（含问号或“请提供/请确认”等）。
 */
export function isPrematureToolNarration(rawText: string): boolean {
  const cleaned = String(rawText ?? '')
    .replace(SKILL_BANNER_LINE_RE, '')
    .trim();
  if (!cleaned) return false;
  if (cleaned.length > 280) return false;
  if (USER_QUESTION_OR_PROMPT_RE.test(cleaned)) return false;
  if (/https?:\/\//i.test(cleaned)) return false;

  const substantiveLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(?:[-*•]|\d+[.)、])\s+\S/.test(l));
  if (substantiveLines.length >= 3) return false;

  return ZH_PROMISE_ACTION_RE.test(cleaned) || EN_PROMISE_ACTION_RE.test(cleaned);
}
