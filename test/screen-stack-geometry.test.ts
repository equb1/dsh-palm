import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveStackSlideRange } from '../app/src/ui/components/screenStackGeometry';

describe('ScreenStack 并排防重影推拉几何', () => {
  const W = 390;

  it('推入转场任意进度 p 下旧页右边缘与新页左边缘严格贴合且不重叠', () => {
    const outgoing = resolveStackSlideRange({
      width: W,
      index: 0,
      stackLength: 2,
      transition: { targetIndex: 1, fromIndex: 0, direction: 'forward' },
    });
    const target = resolveStackSlideRange({
      width: W,
      index: 1,
      stackLength: 2,
      transition: { targetIndex: 1, fromIndex: 0, direction: 'forward' },
    });

    assert.deepEqual(outgoing, { from: 0, to: -W });
    assert.deepEqual(target, { from: W, to: 0 });

    for (const p of [0, 0.25, 0.5, 0.78, 1]) {
      const outX = outgoing.from + (outgoing.to - outgoing.from) * p;
      const inX = target.from + (target.to - target.from) * p;
      assert.ok(Math.abs(outX + W - inX) < 1e-6);
    }
  });

  it('返回转场任意进度 p 下目标页与滑出页同样保持严格零重叠', () => {
    const target = resolveStackSlideRange({
      width: W,
      index: 0,
      stackLength: 2,
      transition: { targetIndex: 0, fromIndex: 1, direction: 'back' },
    });
    const outgoing = resolveStackSlideRange({
      width: W,
      index: 1,
      stackLength: 2,
      transition: { targetIndex: 0, fromIndex: 1, direction: 'back' },
    });

    assert.deepEqual(target, { from: -W, to: 0 });
    assert.deepEqual(outgoing, { from: 0, to: W });

    for (const p of [0, 0.3, 0.65, 1]) {
      const inX = target.from + (target.to - target.from) * p;
      const outX = outgoing.from + (outgoing.to - outgoing.from) * p;
      assert.ok(Math.abs(inX + W - outX) < 1e-6);
    }
  });

  it('静止态底层栈页保持在视口左侧之外，顶层栈页居中归零', () => {
    const under = resolveStackSlideRange({
      width: W,
      index: 0,
      stackLength: 2,
      transition: null,
    });
    const top = resolveStackSlideRange({
      width: W,
      index: 1,
      stackLength: 2,
      transition: null,
    });
    assert.deepEqual(under, { from: -W, to: -W });
    assert.deepEqual(top, { from: 0, to: 0 });
  });
});
