/**
 * 吸顶 Tab 几何与防塌缩状态纯函数（Node 可单测，零 RN 依赖）。
 *
 * 设计原因：
 * React Native Android Fabric 的 `<ScrollView stickyHeaderIndices>` 在嵌套横向滚动子 Tab
 * 或切换分类导致列表进入 loading 塌缩时，容易发生：
 *  1. 内容总高度骤减，Android 强行把 scrollY 钳制回 0，直接掉出吸顶；
 *  2. 原生 translationY 与触摸命中区错位，非吸顶态点击子 Tab 无响应。
 *
 * 改用「独立固定浮层 + 列表最小高度锁 + 吸顶态切换子 Tab 精准归位」彻底根治。
 */

export const STICKY_PIN_EPSILON = 1;
export const STICKY_MIN_LIST_HEIGHT_FLOOR = 360;

/**
 * 判断当前滚动偏移是否应将吸顶浮层固定在顶部。
 * 仅在顶部区域已测量出有效高度且滚动到达或超过该阈值时吸顶。
 */
export function shouldPinStickyHeader(scrollY: number, topGroupHeight: number): boolean {
  if (!Number.isFinite(scrollY) || !Number.isFinite(topGroupHeight)) return false;
  if (topGroupHeight <= 1) return false;
  return scrollY >= topGroupHeight - STICKY_PIN_EPSILON;
}

/**
 * 计算列表主体区的最小高度，防止切换子 Tab 进入 loading 或空列表时内容塌缩，
 * 导致 ScrollView 总高度小于 `topGroupHeight + viewportHeight` 而被 Android 强行弹回顶部。
 */
export function computeStickyListMinHeight(
  viewportHeight: number,
  stickyBarHeight: number,
): number {
  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const safeBar = Number.isFinite(stickyBarHeight) && stickyBarHeight > 0 ? stickyBarHeight : 0;
  return Math.max(STICKY_MIN_LIST_HEIGHT_FLOOR, Math.ceil(safeViewport - safeBar + 16));
}

/**
 * 计算切换父 Tab 或子 Tab 时的目标 scrollY：
 * - 若当前处于吸顶态，且已向下滚动超过吸顶线（或需要锁稳吸顶线），返回 `topGroupHeight`，
 *   让新分类内容从第一条紧贴吸顶栏下方开始展示，同时始终保持吸顶状态；
 * - 若当前未吸顶，返回 `null`（不强行滚动页面）。
 */
export function computeTabSwitchTargetScrollY(
  isSticky: boolean,
  topGroupHeight: number,
  currentScrollY: number,
): number | null {
  if (!isSticky) return null;
  if (!Number.isFinite(topGroupHeight) || topGroupHeight <= 1) return null;
  const target = Math.ceil(topGroupHeight);
  if (!Number.isFinite(currentScrollY)) return target;
  // 即使当前刚在吸顶线附近，也在必要时稳住吸顶线，避免新列表加载时发生 1~2px 抖动掉吸顶
  if (currentScrollY >= target - STICKY_PIN_EPSILON) {
    return target;
  }
  return null;
}
