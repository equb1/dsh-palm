import type { Preset } from '../protocol';

/**
 * 决定底部输入栏是否显示「预设」胶囊：
 * - 轻引擎下仅历史遗留了「轻引擎 / 只读」两项（读写职责已被左侧权限按钮接管，且名称易与顶栏「轻模式」混淆），故一律隐藏；
 * - 完整引擎与远程电脑宿主下存在真实的人设分工（标准 / 极简 / PTC / Cordis 等），保持展示。
 */
export function shouldShowComposerPresets(
  engineKind: 'light' | 'proot' | 'remote' | null,
  presets: readonly Preset[] | undefined | null,
): boolean {
  if (engineKind === 'light') return false;
  return (presets?.length ?? 0) > 0;
}
