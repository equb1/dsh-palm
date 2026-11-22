import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { APPROVAL_TIMEOUT, QUESTION_TIMEOUT } from '../app/src/engine/light/host';
import { Store } from '../app/src/state/store';
import type { EngineTransport } from '../app/src/lib/client';
import type { Capabilities, EngineEvent, SessionDetail } from '../app/src/protocol';

const CAPS: Capabilities = {
  protocol: 1,
  host: { id: 'h-test', name: 'test-full', engineVersion: '0.2.22', platform: 'linux', kind: 'phone' },
  events: [],
  actions: [],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

describe('长耗时审批（450s+）不超时与失效审批防卡死自愈', () => {
  it('轻引擎审批与提问超时放宽至 24 小时，450 秒远在允许范围内', () => {
    assert.ok(APPROVAL_TIMEOUT >= 24 * 60 * 60_000);
    assert.ok(QUESTION_TIMEOUT >= 24 * 60 * 60_000);
  });

  it('完整引擎审批失效（not_found）时自动同步终态、停僵尸流并继续执行，不再卡死在「正在准备下一步」', async () => {
    const stopped: string[] = [];
    const sent: string[] = [];
    let verifyCount = 0;

    const stuckDetail: SessionDetail = {
      id: 'full-ap-1',
      title: '长耗时命令审批',
      presetId: 'standard',
      contract: { tools: [], net: 'allow' },
      workspaceId: 'ws',
      hostId: 'h-test',
      unread: 0,
      preview: '',
      updatedAt: 2_000,
      status: 'running',
      turns: [
        {
          id: 't1',
          role: 'assistant',
          createdAt: 1_500,
          status: 'streaming',
          blocks: [
            {
              kind: 'approval',
              id: 'b-ap',
              approvalId: 'ap-450s',
              snapshot: {
                id: 'ap-450s',
                sessionId: 'full-ap-1',
                runId: 'r1',
                createdAt: 1_500,
                kind: 'approval',
                title: '要执行：bash',
                command: 'python3 build.py',
                risk: 'medium',
                summary: '执行脚本',
                actions: ['approve', 'reject'],
              },
            },
          ],
        },
      ],
    };

    const transport: EngineTransport = {
      connectionState: 'connected',
      caps: CAPS,
      lastSeq: 0,
      async connect() {
        return CAPS;
      },
      async verifyOrReconnect() {
        verifyCount += 1;
        return true;
      },
      async request(method, params) {
        if (method === 'approvals.resolve') {
          throw Object.assign(new Error('这条审批已经失效'), { code: 'not_found' });
        }
        if (method === 'sessions.list') return { sessions: [stuckDetail] } as never;
        if (method === 'sessions.get') return { session: stuckDetail } as never;
        if (method === 'approvals.list') return { approvals: [] } as never;
        if (method === 'sessions.stop') {
          stopped.push((params as { sessionId: string }).sessionId);
          return { stopped: true } as never;
        }
        if (method === 'sessions.send') {
          sent.push((params as { text: string }).text);
          return { accepted: true, runId: 'r-next' } as never;
        }
        return {} as never;
      },
      on() {
        return () => undefined;
      },
      onAny(_fn: (ev: EngineEvent) => void) {
        return () => undefined;
      },
      onStateChange() {
        return () => undefined;
      },
      close() {},
    };

    const store = new Store();
    const internal = store as unknown as {
      client: EngineTransport | null;
      engineStarted: boolean;
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
    };
    internal.client = transport;
    internal.engineStarted = true;
    internal.patch({
      conn: 'connected',
      engineKind: 'proot',
      engine: { ...store.getSnapshot().engine, mode: 'full', prootWarm: true },
      currentId: 'full-ap-1',
      detail: stuckDetail,
      busy: true,
      approvals: {
        'ap-450s': {
          id: 'ap-450s',
          sessionId: 'full-ap-1',
          runId: 'r1',
          createdAt: 1_500,
          kind: 'approval',
          title: '要执行：bash',
          command: 'python3 build.py',
          risk: 'medium',
          summary: '执行脚本',
          actions: ['approve', 'reject'],
        },
      },
    });

    await store.resolveApproval('ap-450s', 'approve');
    assert.equal(verifyCount, 1);
    assert.deepEqual(stopped, ['full-ap-1']);
    assert.equal(sent.length, 1);
    assert.ok(sent[0]?.includes('python3 build.py'));
    assert.equal(store.getSnapshot().approvals['ap-450s'], undefined);
  });
});
