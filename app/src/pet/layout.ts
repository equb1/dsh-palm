export interface PetPosition {
  x: number;
  y: number;
}

export interface PetClampBounds {
  screenWidth: number;
  screenHeight: number;
  petSize: number;
  anchorRight?: number;
  edgeMargin?: number;
  topSafeMargin?: number;
  bottomSafeMargin?: number;
  maxDownwardOffset?: number;
}

export function clampPetPosition(
  offset: PetPosition,
  bounds: PetClampBounds,
): PetPosition {
  const {
    screenWidth,
    screenHeight,
    petSize,
    anchorRight = 14,
    edgeMargin = 10,
    topSafeMargin = 84,
    bottomSafeMargin = 96,
    maxDownwardOffset = 0,
  } = bounds;

  const anchorLeft = Math.max(edgeMargin, screenWidth - anchorRight - petSize);
  const rawMinX = edgeMargin - anchorLeft;
  const rawMaxX = screenWidth - edgeMargin - petSize - anchorLeft;
  const minX = Math.min(rawMinX, rawMaxX);
  const maxX = Math.max(rawMinX, rawMaxX);

  const availableAbove = Math.max(
    0,
    screenHeight - topSafeMargin - bottomSafeMargin - petSize,
  );
  const minY = -availableAbove;
  const maxY = Math.max(minY, maxDownwardOffset);

  return {
    x: Math.min(maxX, Math.max(minX, offset.x)),
    y: Math.min(maxY, Math.max(minY, offset.y)),
  };
}

/**
 * 计算桌宠相对「回到底部」按钮（JumpButton）的 2D 避让位移：
 * - 桌宠默认停靠在 Composer 顶部上方 `petBaseBottom`（8dp）处；
 * - JumpButton 固定在聊天列表右下角（right: 16, bottom: 16, size: 38）；
 * - 仅当桌宠处于右下角可能遮挡 JumpButton 的矩形域时，优雅地水平向左让位，
 *   让盲操按钮始终露在原位且不被挡住，避免把宠物顶到半空遮挡聊天正文。
 */
export function computePetAvoidOffset(params: {
  avoidBottom: number;
  panOffset: PetPosition;
  petSize: number;
  anchorRight?: number;
  petBaseBottom?: number;
  jumpSize?: number;
  jumpRight?: number;
  jumpBottom?: number;
  gap?: number;
}): PetPosition {
  const {
    avoidBottom,
    panOffset,
    petSize: _petSize,
    anchorRight = 14,
    petBaseBottom = 8,
    jumpSize = 38,
    jumpRight = 16,
    jumpBottom = 16,
    gap = 12,
  } = params;
  if (avoidBottom <= 0) return { x: 0, y: 0 };

  const petBottom = petBaseBottom + Math.max(0, -panOffset.y);
  const jumpClearTop = Math.max(jumpBottom + jumpSize, avoidBottom) + gap;
  if (petBottom >= jumpClearTop) return { x: 0, y: 0 };

  const currentRightEdge = anchorRight - panOffset.x;
  const safeRightEdge = jumpRight + jumpSize + gap;
  if (currentRightEdge >= safeRightEdge) return { x: 0, y: 0 };

  return { x: currentRightEdge - safeRightEdge, y: 0 };
}
