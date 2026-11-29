import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INITIAL_VISIBLE_TURNS,
  SMOOTH_SEND_SCROLL_LOCK_MS,
  shouldAnimateTurnEntrance,
  shouldDeferHardScroll,
  sliceRecentTurnsWindow,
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

test('shouldAnimateTurnEntrance animates only newly appended turns after session ready', () => {
  const initial = new Set(['u-1', 'a-1']);
  assert.equal(shouldAnimateTurnEntrance('u-1', initial, true), false);
  assert.equal(shouldAnimateTurnEntrance('a-1', initial, true), false);
  assert.equal(shouldAnimateTurnEntrance('u-2', initial, false), false);
  assert.equal(shouldAnimateTurnEntrance('u-2', initial, true), true);
  assert.equal(shouldAnimateTurnEntrance('', initial, true), false);
});

test('sliceRecentTurnsWindow keeps tail turns rendered first so long sessions land on true bottom', () => {
  const shortList = Array.from({ length: 6 }, (_, i) => `t-${i}`);
  assert.deepEqual(sliceRecentTurnsWindow(shortList, INITIAL_VISIBLE_TURNS), {
    items: shortList,
    startIndex: 0,
    hiddenCount: 0,
  });

  const longList = Array.from({ length: 30 }, (_, i) => `t-${i}`);
  const win = sliceRecentTurnsWindow(longList, INITIAL_VISIBLE_TURNS);
  assert.equal(win.items.length, INITIAL_VISIBLE_TURNS);
  assert.equal(win.startIndex, 30 - INITIAL_VISIBLE_TURNS);
  assert.equal(win.hiddenCount, 30 - INITIAL_VISIBLE_TURNS);
  assert.equal(win.items[win.items.length - 1], 't-29');
});
