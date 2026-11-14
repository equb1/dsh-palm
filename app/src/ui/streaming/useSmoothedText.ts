/**
 * 流式正文直通：store 侧已经通过 requestAnimationFrame 按帧合并 delta。
 * 不再叠加二次 650ms rAF 逐字节流，避免每帧 60 次 Markdown 重解析、
 * 光标跳动以及 FlatList 频繁触发 scrollToOffset 造成的卡顿。
 */
export function useSmoothedText(target: string, _streaming: boolean): string {
  return target;
}
