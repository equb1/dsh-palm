import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { computePopoverPlacement } from '../app/src/ui/components/popoverPlacement';

describe('AnchoredPopover · 键盘位置计算', () => {
  it('软键盘弹出缩高窗口时，弹窗贴住按钮上方 8dp 不窜到屏幕顶部', () => {
    // 假设宿主可见高度因键盘弹起缩为 520px，按钮位于 y=468
    const placement = computePopoverPlacement({
      anchor: { x: 16, y: 468, width: 120, height: 30 },
      hostWidth: 400,
      hostHeight: 520,
    });
    assert.equal(placement.bottom, 520 - 468 + 8);
    assert.equal(placement.left, 16);
    assert.ok(placement.maxCardHeight >= 160);
  });

  it('带容器窗口偏移时扣减 hostTop/hostLeft', () => {
    const placement = computePopoverPlacement({
      anchor: { x: 120, y: 780, width: 100, height: 30 },
      hostWidth: 400,
      hostHeight: 800,
      hostLeft: 20,
      hostTop: 50,
    });
    assert.equal(placement.left, 100);
    assert.equal(placement.bottom, 800 - (780 - 50) + 8);
  });
});
