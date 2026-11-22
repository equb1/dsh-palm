import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  computeWaveformBarHeights,
  isVoiceCancelZone,
  normalizeAmplitude,
  VOICE_CANCEL_DRAG_DY,
} from '../app/src/lib/voiceHold';

describe('按住说话（WorkBuddy 风格）上滑取消与实时音波计算', () => {
  it('手指向上拖动超过阈值才进入取消录音区，误触微移不误取消', () => {
    assert.equal(isVoiceCancelZone(0), false);
    assert.equal(isVoiceCancelZone(-20), false);
    assert.equal(isVoiceCancelZone(VOICE_CANCEL_DRAG_DY + 1), false);
    assert.equal(isVoiceCancelZone(VOICE_CANCEL_DRAG_DY), true);
    assert.equal(isVoiceCancelZone(-120), true);
    assert.equal(isVoiceCancelZone(Number.NaN), false);
  });

  it('音量幅值规范化安全收敛在 [0, 1] 区间', () => {
    assert.equal(normalizeAmplitude(-0.5), 0);
    assert.equal(normalizeAmplitude(0), 0);
    assert.equal(normalizeAmplitude(0.42), 0.42);
    assert.equal(normalizeAmplitude(2.5), 1);
    assert.equal(normalizeAmplitude(Number.NaN), 0);
  });

  it('实时音波条高度在安静时呈柔和圆点，说话时中心跃动且不越界', () => {
    const quiet = computeWaveformBarHeights(0, 0.5, 26, 4, 28);
    assert.equal(quiet.length, 26);
    for (const h of quiet) {
      assert.ok(h >= 4 && h <= 8, `quiet bar expected subtle dot, got ${h}`);
    }

    const loud = computeWaveformBarHeights(0.92, 1.2, 26, 4, 28);
    assert.equal(loud.length, 26);
    const maxLoud = Math.max(...loud);
    const maxQuiet = Math.max(...quiet);
    assert.ok(maxLoud > maxQuiet + 10, `expected loud bars (${maxLoud}) >> quiet (${maxQuiet})`);
    for (const h of loud) {
      assert.ok(h >= 4 && h <= 28, `loud bar out of bounds: ${h}`);
    }
  });
});
