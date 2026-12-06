export interface StackSlideRange {
  from: number;
  to: number;
}

/**
 * 计算页面栈并排推拉的 translateX 区间：
 * 相邻两页在任意动画帧都严格边对边贴合、绝不重叠，避免透明主题背景页发生内容透底重影。
 */
export function resolveStackSlideRange(params: {
  width: number;
  index: number;
  stackLength: number;
  transition: { targetIndex: number; fromIndex: number; direction: 'forward' | 'back' } | null;
}): StackSlideRange {
  const { width, index, stackLength, transition } = params;
  if (!transition) {
    const x = index < stackLength - 1 ? -width : 0;
    return { from: x, to: x };
  }
  if (index === transition.targetIndex) {
    return transition.direction === 'forward'
      ? { from: width, to: 0 }
      : { from: -width, to: 0 };
  }
  if (index === transition.fromIndex) {
    return transition.direction === 'forward'
      ? { from: 0, to: -width }
      : { from: 0, to: width };
  }
  const rest = index < transition.targetIndex ? -width : width;
  return { from: rest, to: rest };
}

export interface PressRetentionInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface ResolvedPressRetentionInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * 计算 ScreenStack 横向滑动期间补偿给 Pressable.pressRetentionOffset 的容差矩形：
 * - 空闲时（transitionOffset <= 0）返回原样或 undefined，不改变任何默认交互；
 * - 切页弹簧运行期间仅在横向（left/right）叠加 Fabric C++ ShadowNode 滞后的 ±width 偏移，
 *   纵向（top/bottom）严格保持默认 20/30dp，不影响列表纵向滑动取消点击，也不扩大点击热区 hitSlop。
 */
export function computeStackPressRetentionOffset(
  transitionOffset: number,
  base?: PressRetentionInsets,
): ResolvedPressRetentionInsets | undefined {
  if (transitionOffset <= 0) {
    if (!base) return undefined;
    return {
      top: base.top ?? 20,
      bottom: base.bottom ?? 30,
      left: base.left ?? 20,
      right: base.right ?? 20,
    };
  }
  return {
    top: base?.top ?? 20,
    bottom: base?.bottom ?? 30,
    left: (base?.left ?? 20) + transitionOffset,
    right: (base?.right ?? 20) + transitionOffset,
  };
}
