export interface PopoverAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PopoverPlacementInput {
  anchor: PopoverAnchorRect | null;
  hostWidth: number;
  hostHeight: number;
  hostLeft?: number;
  hostTop?: number;
}

export interface PopoverPlacement {
  cardWidth: number;
  left: number;
  bottom: number;
  maxCardHeight: number;
}

/**
 * 计算弹出菜单相对于宿主容器的位置：
 * 即使软键盘弹出改变窗口高度，也保证卡片贴在锚点按钮上方 8dp 处且不溢出视口。
 */
export function computePopoverPlacement({
  anchor,
  hostWidth,
  hostHeight,
  hostLeft = 0,
  hostTop = 0,
}: PopoverPlacementInput): PopoverPlacement {
  const safeW = Math.max(240, hostWidth);
  const safeH = Math.max(240, hostHeight);
  const cardWidth = Math.min(276, Math.max(220, safeW - 32));
  const localX = anchor ? anchor.x - hostLeft : undefined;
  const localY = anchor ? anchor.y - hostTop : undefined;

  const left =
    localX !== undefined && Number.isFinite(localX)
      ? Math.max(12, Math.min(safeW - cardWidth - 12, localX))
      : Math.max(12, Math.round((safeW - cardWidth) / 2));

  const rawBottom =
    localY !== undefined && Number.isFinite(localY) ? safeH - localY + 8 : 120;
  const maxBottom = Math.max(76, safeH - 120);
  const bottom = Math.max(16, Math.min(maxBottom, rawBottom));
  const maxCardHeight = Math.max(160, Math.min(340, safeH - bottom - 32));

  return { cardWidth, left, bottom, maxCardHeight };
}
