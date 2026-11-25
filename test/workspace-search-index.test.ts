import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { Workspace } from '../app/src/protocol';
import {
  computeWorkspaceStats,
  mergeWorkspaceMeta,
  normalizeWorkspaceMeta,
  orderWorkspaces,
  reorderWorkspaceIds,
  workspaceGroupNames,
} from '../app/src/lib/workspaceList';
import { SessionSearchIndex } from '../engine/src/real/searchIndex';

const WORKSPACES: Workspace[] = [
  { id: 'ws-a', name: 'Alpha', root: '/root/work/alpha', presetIds: [] },
  { id: 'ws-b', name: 'Beta', root: '/root/work/beta', presetIds: [] },
  { id: 'ws-c', name: 'Gamma', root: '/root/work/gamma', presetIds: [] },
];

describe('P1-6 · 多工作区排序/分组/置顶与增量搜索索引', () => {
  it('orderWorkspaces 置顶优先，并支持 recent / sessions / name / manual 排序', () => {
    const stats = computeWorkspaceStats(WORKSPACES, [
      { workspaceId: 'ws-a', updatedAt: 1000 },
      { workspaceId: 'ws-b', updatedAt: 3000 },
      { workspaceId: 'ws-b', updatedAt: 2000 },
      { workspaceId: 'ws-c', updatedAt: 5000 },
    ]);

    const byRecent = orderWorkspaces(WORKSPACES, normalizeWorkspaceMeta({
      pins: { 'ws-a': true },
      sortMode: 'recent',
    }), stats);
    assert.deepEqual(byRecent.map((w) => w.id), ['ws-a', 'ws-c', 'ws-b']);

    const bySessions = orderWorkspaces(WORKSPACES, normalizeWorkspaceMeta({
      sortMode: 'sessions',
    }), stats);
    assert.deepEqual(bySessions.map((w) => w.id), ['ws-b', 'ws-c', 'ws-a']);

    const reordered = reorderWorkspaceIds([], WORKSPACES, 'ws-c', 'up');
    assert.deepEqual(reordered.order, ['ws-a', 'ws-c', 'ws-b']);
    assert.equal(reordered.beforeWorkspaceId, 'ws-b');

    const byManual = orderWorkspaces(WORKSPACES, normalizeWorkspaceMeta({
      order: reordered.order,
      sortMode: 'manual',
    }), stats);
    assert.deepEqual(byManual.map((w) => w.id), ['ws-a', 'ws-c', 'ws-b']);
  });

  it('mergeWorkspaceMeta 与 workspaceGroupNames 合并 Vault 元信息并过滤无效分组', () => {
    const base = normalizeWorkspaceMeta({
      pins: { 'ws-a': true },
      groups: { 'ws-a': '工作', 'ws-stale': '过期' },
      order: ['ws-a', 'ws-b'],
      sortMode: 'recent',
    });
    const local = normalizeWorkspaceMeta({
      pins: { 'ws-b': true },
      groups: { 'ws-b': '个人' },
      order: ['ws-c'],
      sortMode: 'manual',
    });
    const merged = mergeWorkspaceMeta(base, local);
    assert.equal(merged.pins['ws-a'], true);
    assert.equal(merged.pins['ws-b'], true);
    assert.equal(merged.sortMode, 'recent');
    assert.deepEqual(merged.order, ['ws-c', 'ws-a', 'ws-b']);

    const names = workspaceGroupNames(merged.groups, new Set(['ws-a', 'ws-b']));
    assert.deepEqual(names, ['个人', '工作']);
  });

  it('SessionSearchIndex 首次建索引，命中 mtime/size 后零重读，修改与墓碑按增量更新', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-search-idx-'));
    try {
      const logS1 = JSON.stringify({
        type: 'event',
        event: { type: 'user/message', time: 1000, data: { id: 'u1', content: '请排查 sqlite 锁表问题' } },
      });
      const logS2 = JSON.stringify({
        type: 'event',
        event: {
          type: 'assistant/message',
          time: 2000,
          data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '已经修复 websocket 断线重连' }] } },
        },
      });

      const logs: Record<string, { path: string; mtimeMs: number; size: number; buf: Buffer }> = {
        s1: { path: join(dir, 's1.jsonl'), mtimeMs: 100, size: logS1.length, buf: Buffer.from(logS1, 'utf8') },
        s2: { path: join(dir, 's2.jsonl'), mtimeMs: 200, size: logS2.length, buf: Buffer.from(logS2, 'utf8') },
      };
      const items = [
        { sessionId: 's1', title: '锁表排查', updatedAt: 1000, running: false },
        { sessionId: 's2', title: '重连修复', updatedAt: 2000, running: false },
      ];

      let readCalls = 0;
      const index = new SessionSearchIndex(dir);
      const firstHits = await index.search({
        query: 'sqlite',
        limit: 10,
        items,
        resolveLog: async (item) => logs[item.sessionId] ?? null,
        readLogBuffer: async (path) => {
          readCalls += 1;
          const found = Object.values(logs).find((entry) => entry.path === path);
          return found ? found.buf : Buffer.alloc(0);
        },
      });
      assert.equal(firstHits.length, 1);
      assert.equal(firstHits[0]?.sessionId, 's1');
      assert.equal(readCalls, 2);
      assert.deepEqual(index.lastStats, { hits: 0, misses: 2 });

      // 验证持久化的 search-index.json + 新实例冷加载全命中
      const persisted = JSON.parse(await readFile(join(dir, 'search-index.json'), 'utf8')) as {
        version: number;
        entries: Record<string, unknown>;
      };
      assert.equal(persisted.version, 1);
      assert.ok(persisted.entries.s1 && persisted.entries.s2);

      readCalls = 0;
      const reloaded = new SessionSearchIndex(dir);
      const secondHits = await reloaded.search({
        query: 'websocket',
        limit: 10,
        items,
        resolveLog: async (item) => logs[item.sessionId] ?? null,
        readLogBuffer: async (path) => {
          readCalls += 1;
          const found = Object.values(logs).find((entry) => entry.path === path);
          return found ? found.buf : Buffer.alloc(0);
        },
      });
      assert.equal(secondHits.length, 1);
      assert.equal(secondHits[0]?.sessionId, 's2');
      assert.equal(readCalls, 0);
      assert.deepEqual(reloaded.lastStats, { hits: 2, misses: 0 });

      // 修改 s1 的 mtimeMs 与内容，只重解析 s1；同时把 s2 放进墓碑
      const logS1Updated = JSON.stringify({
        type: 'event',
        event: { type: 'user/message', time: 3000, data: { id: 'u2', content: '补充了 wal 模式优化方案' } },
      });
      logs.s1 = { path: join(dir, 's1.jsonl'), mtimeMs: 300, size: logS1Updated.length, buf: Buffer.from(logS1Updated, 'utf8') };

      const thirdHits = await reloaded.search({
        query: 'wal',
        limit: 10,
        items,
        tombstones: new Set(['s2']),
        resolveLog: async (item) => logs[item.sessionId] ?? null,
        readLogBuffer: async (path) => {
          readCalls += 1;
          const found = Object.values(logs).find((entry) => entry.path === path);
          return found ? found.buf : Buffer.alloc(0);
        },
      });
      assert.equal(thirdHits.length, 1);
      assert.equal(thirdHits[0]?.sessionId, 's1');
      assert.equal(readCalls, 1);
      assert.deepEqual(reloaded.lastStats, { hits: 0, misses: 1 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
