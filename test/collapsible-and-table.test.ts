import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS,
  computeRevealDurationMs,
  initialCollapsiblePhase,
  isCollapsibleClipped,
  isCollapsibleMounted,
  isCollapsibleSteadyOpen,
  nextSuppressAutoScrollUntil,
  reduceCollapsibleOpen,
  shouldSuppressAutoScroll,
  shouldSyncLiveContent,
} from '../app/src/ui/chat/collapsibleMotion';

describe('A2 · 折叠动画状态机与防追底抢滚动节流', () => {
  it('覆盖 closed -> measuring -> expanding -> open -> collapsing -> closed 及快速打断反向切换', () => {
    assert.equal(initialCollapsiblePhase(false), 'closed');
    assert.equal(initialCollapsiblePhase(true), 'open');

    const measuring = reduceCollapsibleOpen('closed', true, 0);
    assert.equal(measuring, 'measuring');
    assert.equal(isCollapsibleMounted(measuring), true);
    assert.equal(isCollapsibleClipped(measuring), true);
    assert.equal(isCollapsibleSteadyOpen(measuring), false);
    assert.equal(shouldSyncLiveContent(true, measuring), false);

    // 未完成测量时快速收起，直接回 closed 不残留挂载
    assert.equal(reduceCollapsibleOpen('measuring', false, 0), 'closed');

    // 稳态展开后允许实时同步流式思考文本，且收起时进 collapsing
    assert.equal(shouldSyncLiveContent(true, 'open'), true);
    const collapsing = reduceCollapsibleOpen('open', false, 240);
    assert.equal(collapsing, 'collapsing');
    assert.equal(isCollapsibleClipped(collapsing), true);

    // 收起动画途中断开重新点击展开 -> 立刻切回 expanding
    assert.equal(reduceCollapsibleOpen('collapsing', true, 240), 'expanding');
  });

  it('展开/收起动画时长限制在平滑区间且受高度比例调节', () => {
    const shortExpand = computeRevealDurationMs(60, 'expand');
    const tallExpand = computeRevealDurationMs(1200, 'expand');
    const shortCollapse = computeRevealDurationMs(60, 'collapse');
    const tallCollapse = computeRevealDurationMs(1200, 'collapse');

    assert.ok(shortExpand >= 180 && tallExpand <= 260);
    assert.ok(shortCollapse >= 160 && tallCollapse <= 220);
    assert.ok(tallExpand >= shortExpand);
  });

  it('手动展开/收起卡片期间抑制 FlatList 自动追底，仅 force 强制滚底不受限', () => {
    const t0 = 1_000_000;
    const suppressUntil = nextSuppressAutoScrollUntil(t0);
    assert.equal(suppressUntil, t0 + COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS);
    assert.equal(shouldSuppressAutoScroll(t0 + 100, suppressUntil, false), true);
    assert.equal(shouldSuppressAutoScroll(t0 + 100, suppressUntil, true), false);
    assert.equal(shouldSuppressAutoScroll(suppressUntil + 1, suppressUntil, false), false);
  });
});
