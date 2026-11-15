import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clampPetPosition, computePetAvoidOffset } from '../app/src/pet/layout';

describe('桌宠位置钳制与 JumpButton 2D 避让', () => {
  const bounds = {
    screenWidth: 390,
    screenHeight: 844,
    petSize: 52,
  };

  it('向右上拖出屏幕外时钳制在安全边距内', () => {
    const clamped = clampPetPosition({ x: 300, y: 200 }, bounds);
    assert.ok(clamped.x <= 4, `expected x <= 4, got ${clamped.x}`);
    assert.equal(clamped.y, 0);
  });

  it('向左上拖出屏幕外时不会超出左边缘或顶部安全区', () => {
    const clamped = clampPetPosition({ x: -1200, y: -1500 }, bounds);
    const anchorLeft = 390 - 14 - 52; // 324
    assert.equal(clamped.x, 10 - anchorLeft);
    assert.equal(clamped.y, -(844 - 84 - 96 - 52));
  });

  it('底部 JumpButton 出现时在右下角水平向左让位，不挡按钮且不飘到半空', () => {
    const avoidRight = computePetAvoidOffset({
      avoidBottom: 54,
      panOffset: { x: 0, y: 0 },
      petSize: 52,
    });
    assert.deepEqual(avoidRight, { x: -52, y: 0 });

    const avoidPartialLeft = computePetAvoidOffset({
      avoidBottom: 54,
      panOffset: { x: -30, y: 0 },
      petSize: 52,
    });
    assert.deepEqual(avoidPartialLeft, { x: -22, y: 0 });

    const avoidMovedLeft = computePetAvoidOffset({
      avoidBottom: 54,
      panOffset: { x: -120, y: 0 },
      petSize: 52,
    });
    assert.deepEqual(avoidMovedLeft, { x: 0, y: 0 });

    const avoidAlreadyHigh = computePetAvoidOffset({
      avoidBottom: 54,
      panOffset: { x: 0, y: -80 },
      petSize: 52,
    });
    assert.deepEqual(avoidAlreadyHigh, { x: 0, y: 0 });
  });
});
