import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeStickyListMinHeight,
  computeTabSwitchTargetScrollY,
  shouldPinStickyHeader,
  STICKY_MIN_LIST_HEIGHT_FLOOR,
} from '../app/src/ui/settings/stickyTabLayout';

test('shouldPinStickyHeader 仅在测量出有效顶部高度且滚动达到吸顶线时触发', () => {
  assert.equal(shouldPinStickyHeader(0, 0), false);
  assert.equal(shouldPinStickyHeader(100, 0), false);
  assert.equal(shouldPinStickyHeader(200, 260), false);
  assert.equal(shouldPinStickyHeader(258, 260), false);
  assert.equal(shouldPinStickyHeader(259, 260), true);
  assert.equal(shouldPinStickyHeader(260, 260), true);
  assert.equal(shouldPinStickyHeader(900, 260), true);
  assert.equal(shouldPinStickyHeader(Number.NaN, 260), false);
});

test('computeStickyListMinHeight 保证切换子 Tab 进入加载态时总高度不塌缩', () => {
  const minH = computeStickyListMinHeight(780, 96);
  // 780 - 96 + 16 = 700，确保 topGroupH + 96 + 700 > topGroupH + 780，Android 不会把 scrollY 弹回 0
  assert.equal(minH, 700);
  assert.ok(minH + 96 >= 780);

  // 未测量出视口高度时有安全下限
  assert.equal(computeStickyListMinHeight(0, 0), STICKY_MIN_LIST_HEIGHT_FLOOR);
  assert.equal(computeStickyListMinHeight(200, 100), STICKY_MIN_LIST_HEIGHT_FLOOR);
});

test('computeTabSwitchTargetScrollY 吸顶态切换子 Tab 保持吸顶并回到新列表顶部，非吸顶态不动滚动位置', () => {
  // 非吸顶态切换：不强制跳动滚动条
  assert.equal(computeTabSwitchTargetScrollY(false, 260, 80), null);
  assert.equal(computeTabSwitchTargetScrollY(false, 260, 0), null);

  // 吸顶态且滚到列表深处：切换分类后精准归位到吸顶线（保持吸顶且看第一条）
  assert.equal(computeTabSwitchTargetScrollY(true, 260.4, 1200), 261);
  // 吸顶态刚在吸顶线边缘：稳住吸顶线防止掉吸顶
  assert.equal(computeTabSwitchTargetScrollY(true, 260, 260), 260);
  // 无效顶部高度：安全返回 null
  assert.equal(computeTabSwitchTargetScrollY(true, 0, 500), null);
});
