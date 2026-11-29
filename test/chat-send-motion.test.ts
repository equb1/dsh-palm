import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INITIAL_PIN_LOCK_MS,
  SMOOTH_SEND_SCROLL_LOCK_MS,
  computeSmoothScrollDuration,
  easeOutQuart,
  shouldAnimateTurnEntrance,
  shouldDeferHardScroll,
  shouldStayPinnedToBottom,
  thinkingStableSnippet,
} from '../app/src/ui/chat/sendMotion';

test('shouldDeferHardScroll blocks un-animated snaps during smooth send scroll window', () => {
  const start = 10_000;
  const until = start + SMOOTH_SEND_SCROLL_LOCK_MS;
  assert.equal(shouldDeferHardScroll(start, until), true);
  assert.equal(shouldDeferHardScroll(start + 200, until), true);
  assert.equal(shouldDeferHardScroll(until, until), false);
  assert.equal(shouldDeferHardScroll(until + 1, until), false);
  assert.equal(shouldDeferHardScroll(start, 0), false);
});

test('shouldStayPinnedToBottom pins late initial layout growth unless user touched screen', () => {
  const t0 = 50_000;
  const until = t0 + INITIAL_PIN_LOCK_MS;
  assert.equal(shouldStayPinnedToBottom(t0 + 200, until, false), true);
  assert.equal(shouldStayPinnedToBottom(t0 + 200, until, true), false);
  assert.equal(shouldStayPinnedToBottom(until + 1, until, false), false);
  assert.equal(shouldStayPinnedToBottom(t0, 0, false), false);
});

test('computeSmoothScrollDuration and easeOutQuart provide calm decelerating scroll curve', () => {
  assert.equal(computeSmoothScrollDuration(0), 340);
  assert.ok(computeSmoothScrollDuration(600) > 340 && computeSmoothScrollDuration(600) < 560);
  assert.equal(computeSmoothScrollDuration(5000), 560);
  assert.equal(easeOutQuart(0), 0);
  assert.equal(easeOutQuart(1), 1);
  assert.ok(easeOutQuart(0.5) > 0.9);
});

test('shouldAnimateTurnEntrance animates only newly appended turns after session ready', () => {
  const initial = new Set(['u-1', 'a-1']);
  assert.equal(shouldAnimateTurnEntrance('u-1', initial, true), false);
  assert.equal(shouldAnimateTurnEntrance('a-1', initial, true), false);
  assert.equal(shouldAnimateTurnEntrance('u-2', initial, false), false);
  assert.equal(shouldAnimateTurnEntrance('u-2', initial, true), true);
  assert.equal(shouldAnimateTurnEntrance('', initial, true), false);
});

test('thinkingStableSnippet anchors from start of line and skips ultra-short nascent line', () => {
  const longLine = '第一步先检查会话详情页的滚动定位状态机，确认高度稳定窗口是否过短并验证尾随节流机制。';
  const snippet = thinkingStableSnippet(`## 分析思路\n${longLine}`, true);
  assert.ok(snippet.startsWith('第一步先检查会话详情页'));
  // 刚换行只冒出 2 个字时保留上一条完整句段，防止单行闪跳
  const nascent = thinkingStableSnippet(`正在核对 FlatList 渲染批次\n好的`, true);
  assert.equal(nascent, '正在核对 FlatList 渲染批次');
});
