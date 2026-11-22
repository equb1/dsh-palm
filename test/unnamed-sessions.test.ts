import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isStaleUnnamedRow, mergeSessionRows } from '../app/src/state/sessionList';
import type { SessionSummary } from '../app/src/protocol';

const mk = (partial: Partial<SessionSummary>): SessionSummary => ({
  id: 's1',
  title: '(未命名会话)',
  presetId: 'standard',
  workspaceId: 'ws',
  hostId: 'h',
  status: 'idle',
  updatedAt: 1_000,
  unread: 0,
  preview: 'default-workspace',
  ...partial,
});

describe('未命名空壳会话过滤（含备份恢复遗留）', () => {
  it('0 轮空壳 (未命名会话) 被过滤，而已有轮次或运行中的会话保留', () => {
    assert.equal(isStaleUnnamedRow(mk({ id: 'empty-1' })), true);
    assert.equal(isStaleUnnamedRow(mk({ id: 'has-turns', preview: '2 轮 · 4 步' })), false);
    assert.equal(isStaleUnnamedRow(mk({ id: 'running-1', status: 'running' })), false);
    assert.equal(isStaleUnnamedRow(mk({ id: 'named-1', title: '正常标题' })), false);

    const rows = mergeSessionRows(
      [mk({ id: 'empty-1' }), mk({ id: 'named-1', title: '正常标题', updatedAt: 2_000 })],
      'phone-proot',
      [{ source: 'phone-light', sessions: [mk({ id: 'light-1', title: '轻会话', updatedAt: 3_000 })] }],
    );
    assert.deepEqual(
      rows.map((r) => r.id),
      ['light-1', 'named-1'],
    );
  });
});
