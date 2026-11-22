import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { computeKeyboardAvoidPadding } from '../app/src/ui/keyboardAvoidMath';

describe('SmoothKeyboardAvoid 竞态与长会话防卡半空校验', () => {
  it('键盘收起后晚到的 measureInWindow 回调（epoch 过期或高度为 0）一律丢弃归零', () => {
    const staleByEpoch = computeKeyboardAvoidPadding({
      requestEpoch: 3,
      currentEpoch: 4,
      rawKeyboardHeight: 340,
      offset: 0,
      closedBottom: 880,
      measuredBottom: 880,
      measuredHeight: 800,
      layoutHeight: 800,
      windowHeight: 880,
    });
    assert.deepEqual(staleByEpoch, { stale: true, paddingBottom: 0, availableHeight: 0 });

    const staleByHide = computeKeyboardAvoidPadding({
      requestEpoch: 4,
      currentEpoch: 4,
      rawKeyboardHeight: 0,
      offset: 0,
      closedBottom: 880,
      measuredBottom: 880,
      measuredHeight: 800,
      layoutHeight: 800,
      windowHeight: 880,
    });
    assert.deepEqual(staleByHide, { stale: true, paddingBottom: 0, availableHeight: 0 });
  });

  it('系统 adjustResize 已自动缩小窗口时不重复叠加 paddingBottom', () => {
    const res = computeKeyboardAvoidPadding({
      requestEpoch: 5,
      currentEpoch: 5,
      rawKeyboardHeight: 320,
      offset: 0,
      closedBottom: 900,
      measuredBottom: 580,
      measuredHeight: 500,
      layoutHeight: 500,
      windowHeight: 900,
    });
    assert.equal(res.stale, false);
    assert.equal(res.paddingBottom, 0);
    assert.equal(res.availableHeight, 500);
  });

  it('edgeToEdge 未自动缩放时精准补足键盘高度', () => {
    const res = computeKeyboardAvoidPadding({
      requestEpoch: 6,
      currentEpoch: 6,
      rawKeyboardHeight: 320,
      offset: 0,
      closedBottom: 900,
      measuredBottom: 900,
      measuredHeight: 820,
      layoutHeight: 820,
      windowHeight: 900,
    });
    assert.equal(res.stale, false);
    assert.equal(res.paddingBottom, 320);
    assert.equal(res.availableHeight, 500);
  });
});
