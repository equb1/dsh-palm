import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Store } from '../app/src/state/store';
import type { SessionDetail, SessionSummary } from '../app/src/protocol';

const makeSummary = (id: string, title: string, hostId: string): SessionSummary => ({
  id,
  title,
  presetId: 'standard',
  workspaceId: 'local',
  hostId,
  status: 'idle',
  updatedAt: 100,
  unread: 0,
  preview: '你好世界',
});

const makeDetail = (id: string, title: string, hostId: string, text: string): SessionDetail => ({
  ...makeSummary(id, title, hostId),
  turns: [
    {
      id: `${id}-u1`,
      role: 'user',
      createdAt: 10,
      status: 'done',
      blocks: [{ kind: 'text', id: `${id}-b1`, text }],
    },
  ],
  contract: { tools: [], net: 'allow' },
});

describe('跨引擎会话缓存与只读打开', () => {
  it('空只读外壳不能覆盖已有真实对话缓存，trimCaches 保留最近非空快照', async () => {
    const s = new Store();
    const internal = s as unknown as {
      state: ReturnType<Store['getSnapshot']>;
      patch: (p: Partial<ReturnType<Store['getSnapshot']>>) => void;
      rememberDetail: (id: string, detail: SessionDetail) => void;
      detailCache: Map<string, SessionDetail>;
    };

    const fullId = 'full-sess-1';
    const fullDetail = makeDetail(fullId, '完整会话', 'proot', '完整引擎的真实上下文');
    internal.rememberDetail(fullId, fullDetail);

    // 模拟当前停留在另一个会话并处于只读标记时，尝试塞入一个 turns: [] 空壳
    internal.patch({ currentId: 'other-sess', detailReadOnlyEngine: 'full' });
    internal.rememberDetail(fullId, { ...fullDetail, turns: [] });

    assert.equal(internal.detailCache.get(fullId)?.turns.length, 1);

    // 进后台裁剪：依然保留非空的跨引擎快照供秒开
    s.trimCaches();
    assert.equal(internal.detailCache.get(fullId)?.turns.length, 1);

    // 在轻引擎下点击该完整引擎会话行：应直接带出完整 turns 并标为只读 full
    internal.patch({
      engineKind: 'light',
      detailReadOnlyEngine: null,
      sessionCache: {
        'phone-light': [],
        'phone-proot': [makeSummary(fullId, '完整会话', 'proot')],
        computer: [],
      },
    });
    await s.openSessionRow(fullId, 'phone-proot');

    const snap = s.getSnapshot();
    assert.equal(snap.currentId, fullId);
    assert.equal(snap.detailReadOnlyEngine, 'full');
    assert.equal(snap.detail?.turns.length, 1);
    assert.equal(snap.detail?.turns[0]?.blocks[0]?.kind === 'text' ? snap.detail.turns[0].blocks[0].text : '', '完整引擎的真实上下文');

    s.closeSession();
    // closeSession 后仍然保留真实 turns
    assert.equal(internal.detailCache.get(fullId)?.turns.length, 1);
  });

  it('persistUiCache 与 hydrateLocalCache 会持久化并恢复非空 detailSnapshots', async () => {
    const storageMap = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    };
    try {
      const writer = new Store();
      const writerInternal = writer as unknown as {
        rememberDetail: (id: string, detail: SessionDetail) => void;
        persistUiCache: () => void;
      };
      const fullId = 'full-persisted-1';
      writerInternal.rememberDetail(fullId, makeDetail(fullId, '冷启动恢复测试', 'proot', '重启后仍可预览'));
      writerInternal.persistUiCache();

      const reader = new Store();
      await reader.hydrateLocalCache();
      const readerInternal = reader as unknown as {
        patch: (p: Partial<ReturnType<Store['getSnapshot']>>) => void;
      };
      readerInternal.patch({
        engineKind: 'light',
        sessionCache: {
          'phone-light': [],
          'phone-proot': [makeSummary(fullId, '冷启动恢复测试', 'proot')],
          computer: [],
        },
      });
      await reader.openSessionRow(fullId, 'phone-proot');
      assert.equal(reader.getSnapshot().detail?.turns.length, 1);

      // 若退出前停留在某个对话，冷启动 hydrateLocalCache 自动回到最近对话；主动 closeSession 后则留在首页
      const resumeWriter = new Store();
      const rwInternal = resumeWriter as unknown as {
        patch: (p: Partial<ReturnType<Store['getSnapshot']>>) => void;
        rememberDetail: (id: string, detail: SessionDetail) => void;
        persistUiCache: () => void;
      };
      const resumedId = 'light-resumed-1';
      rwInternal.rememberDetail(resumedId, makeDetail(resumedId, '上次会话', 'light', '接着聊'));
      rwInternal.patch({ currentId: resumedId, detail: makeDetail(resumedId, '上次会话', 'light', '接着聊') });
      rwInternal.persistUiCache();

      const coldReader = new Store();
      await coldReader.hydrateLocalCache();
      assert.equal(coldReader.getSnapshot().currentId, resumedId);
      assert.equal(coldReader.getSnapshot().detail?.title, '上次会话');

      coldReader.closeSession();
      assert.equal(coldReader.getSnapshot().currentId, null);

      const afterCloseReader = new Store();
      await afterCloseReader.hydrateLocalCache();
      assert.equal(afterCloseReader.getSnapshot().currentId, null);
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
    }
  });
});
