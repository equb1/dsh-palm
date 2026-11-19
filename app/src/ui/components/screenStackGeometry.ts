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
