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

export function computePetAvoidOffset(params: {
  avoidBottom: number;
  panOffset: PetPosition;
  petSize: number;
}): number {
  const { avoidBottom, panOffset, petSize } = params;
  if (avoidBottom <= 0) return 0;
  // 只有当宠物还在右下角 JumpButton 附近时才自动上移避让；
  // 如果用户已经把它拖到左侧或更高处，就不再额外偏移。
  const nearRightEdge = Math.abs(panOffset.x) < petSize + 24;
  if (!nearRightEdge) return 0;
  const needed = avoidBottom - Math.max(0, -panOffset.y);
  return needed > 0 ? -needed : 0;
}

