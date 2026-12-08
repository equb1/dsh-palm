/**
 * 问答卡片（ask_user_question）多选模式互斥选项判定与联动切换逻辑。
 * 纯 TypeScript 模块（零 React Native 运行时依赖，Node 单测可直接覆盖）。
 */

export interface QuestionOptionLike {
  label: string;
  description?: string;
  exclusive?: boolean;
}

const EXCLUSIVE_OPTION_ZH_RE =
  /(?:先不装|暂不(?:安装|开启|配置|启用|处理|需要|添加|接入)?|先不用|不需要|不用了|都不需要|都不选|全部不要|都不要|都不装|跳过|取消|算了|仅(?:看看|查看|浏览)|只是看看|先看看|保持现状|维持现状|无需求|以上都不是|以上都不选|均不|全不)/;

const EXCLUSIVE_OPTION_EN_RE =
  /\b(?:none(?:\s+of\s+the\s+above)?|skip|cancel|no\s+thanks|not\s+now|neither|do\s+not\s+install|don't\s+install|just\s+browsing)\b/i;

/** 判断该选项是否属于与上方正常多选项互斥的「放弃 / 跳过 / 都不选」选项 */
export function isExclusiveQuestionOption(option: QuestionOptionLike): boolean {
  if (option.exclusive === true) return true;
  const label = String(option.label ?? '').trim();
  if (!label) return false;
  return EXCLUSIVE_OPTION_ZH_RE.test(label) || EXCLUSIVE_OPTION_EN_RE.test(label);
}

/**
 * 多选模式勾选联动：
 * - 点击已选中项 → 取消勾选；
 * - 点击互斥项（如「先不装」）→ 自动取消所有其他已选项，仅保留该互斥项；
 * - 点击普通项 → 自动移除任何已选中的互斥项，并勾选该普通项。
 */
export function toggleMultiSelectOption(
  prevSelected: readonly string[],
  clickedLabel: string,
  options: readonly QuestionOptionLike[],
): string[] {
  if (prevSelected.includes(clickedLabel)) {
    return prevSelected.filter((item) => item !== clickedLabel);
  }
  const byLabel = new Map<string, QuestionOptionLike>();
  for (const opt of options) {
    byLabel.set(opt.label, opt);
  }
  const clickedOpt = byLabel.get(clickedLabel) ?? { label: clickedLabel };
  if (isExclusiveQuestionOption(clickedOpt)) {
    return [clickedLabel];
  }
  const withoutExclusive = prevSelected.filter((label) => {
    const opt = byLabel.get(label) ?? { label };
    return !isExclusiveQuestionOption(opt);
  });
  return [...withoutExclusive, clickedLabel];
}
