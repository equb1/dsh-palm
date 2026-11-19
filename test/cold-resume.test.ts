import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveColdResumeTarget } from '../app/src/state/coldResume';
import type { SessionDetail, SessionSummary } from '../app/src/protocol';

function makeSummary(
  id: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id,
    title: `会话 ${id}`,
    presetId: 'light',
    workspaceId: 'ws-1',
    hostId: 'local',
    status: 'idle',
    updatedAt: 1000,
    unread: 0,
    preview: '',
    ...overrides,
  };
}

function makeDetail(id: string, overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    ...makeSummary(id, overrides),
    turns: [],
    contract: { tools: [], net: 'allow' },
    ...overrides,
  };
}

describe('冷启动会话恢复决策（策略 A）', () => {
  it('退出前停留在新建会话且尚无 detail/summary 缓存时，依然构造占位态直达该会话', () => {
    const res = resolveColdResumeTarget({
      lastActiveSessionId: 's-brand-new',
      sessions: [],
      sessionCache: {},
      detailSnapshots: new Map(),
      links: [],
    });
    assert.equal(res.sessionId, 's-brand-new');
    assert.ok(res.detail);
    assert.equal(res.detail.id, 's-brand-new');
    assert.equal(res.fromActiveFallback, false);
  });

  it('退回过首页（lastActiveSessionId = null）但后台仍有 running/waiting_approval 会话时，优先直达进行中会话', () => {
    const idleOld = makeSummary('s-idle', { status: 'idle', updatedAt: 5000 });
    const runningNew = makeSummary('s-run', { status: 'running', updatedAt: 4000 });
    const waitingOlder = makeSummary('s-wait', { status: 'waiting_approval', updatedAt: 3000 });

    const res = resolveColdResumeTarget({
      lastActiveSessionId: null,
      sessions: [idleOld],
      sessionCache: {
        'phone-light': [waitingOlder],
        'phone-proot': [runningNew],
      },
      detailSnapshots: new Map([['s-run', makeDetail('s-run', { status: 'running', updatedAt: 4000 })]]),
      links: [],
    });

    assert.equal(res.sessionId, 's-run');
    assert.equal(res.source, 'phone-proot');
    assert.equal(res.fromActiveFallback, true);
  });

  it('当后台全部空闲且明确从首页退出（lastActiveSessionId = null）时，冷启动停留在首页', () => {
    const idle = makeSummary('s-idle', { status: 'idle', updatedAt: 9000 });
    const res = resolveColdResumeTarget({
      lastActiveSessionId: null,
      sessions: [idle],
      sessionCache: { 'phone-light': [idle] },
      detailSnapshots: new Map([['s-idle', makeDetail('s-idle')]]),
      links: [],
    });
    assert.equal(res.sessionId, null);
    assert.equal(res.detail, null);
  });

  it('旧版缓存未写入 lastActiveSessionId 时，优先挑未完成会话，其次按最近更新时间挑选', () => {
    const idleNewer = makeSummary('s-idle', { status: 'idle', updatedAt: 8000 });
    const waiting = makeSummary('s-wait', { status: 'waiting_approval', updatedAt: 2000 });

    const resWaiting = resolveColdResumeTarget({
      lastActiveSessionId: undefined,
      sessions: [idleNewer, waiting],
      sessionCache: {},
      detailSnapshots: new Map(),
      links: [],
    });
    assert.equal(resWaiting.sessionId, 's-wait');

    const resLatest = resolveColdResumeTarget({
      lastActiveSessionId: undefined,
      sessions: [makeSummary('s-old', { updatedAt: 1000 }), idleNewer],
      sessionCache: {},
      detailSnapshots: new Map(),
      links: [],
    });
    assert.equal(resLatest.sessionId, 's-idle');
  });

  it('能正确识别完整模式刚新建的会话来源，并区分中断生成与等待提问', () => {
    const resFullRunning = resolveColdResumeTarget({
      lastActiveSessionId: 's-new-proot',
      preferredEngineMode: 'full',
      sessionEngineMap: { 's-new-proot': 'proot' },
      sessions: [],
      sessionCache: {},
      detailSnapshots: new Map([
        ['s-new-proot', makeDetail('s-new-proot', { status: 'running' })],
      ]),
      links: [],
    });
    assert.equal(resFullRunning.engineOrigin, 'proot');
    assert.equal(resFullRunning.wasInterruptedRun, true);

    const resWaitingQuestion = resolveColdResumeTarget({
      lastActiveSessionId: 's-q',
      sessionEngineMap: { 's-q': 'light' },
      sessions: [],
      sessionCache: {},
      detailSnapshots: new Map([
        [
          's-q',
          makeDetail('s-q', {
            status: 'running',
            turns: [
              {
                id: 't1',
                role: 'assistant',
                status: 'streaming',
                createdAt: 1000,
                blocks: [
                  {
                    id: 'b1',
                    kind: 'approval',
                    approvalId: 'a1',
                    snapshot: {
                      id: 'a1',
                      sessionId: 's-q',
                      runId: 'r1',
                      kind: 'question',
                      title: '选哪个',
                      summary: '选哪个',
                      risk: 'low',
                      actions: [],
                      createdAt: 1000,
                    },
                  },
                ],
              },
            ],
          }),
        ],
      ]),
      links: [],
    });
    assert.equal(resWaitingQuestion.engineOrigin, 'light');
    assert.equal(resWaitingQuestion.wasInterruptedRun, false);
  });
});
