import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { projectRecords } from '../app/src/lib/dshProject';
import { approvalBlockView } from '../app/src/protocol/qa';
import { Store } from '../app/src/state/store';
import type { EngineTransport } from '../app/src/lib/client';
import type { Capabilities, EngineEvent, SessionDetail } from '../app/src/protocol';

const CAPS: Capabilities = {
  protocol: 1,
  host: { id: 'h-plan', name: 'test-full', engineVersion: '0.2.22', platform: 'linux', kind: 'phone' },
  events: ['session.planMode', 'approval.requested', 'approval.resolved'],
  actions: ['approve', 'reject', 'steer', 'stop', 'create_session'],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

describe('P1-1 · DSH 原生 Plan Mode 对接（dsh-plan-mode）', () => {
  it('dshProject 保留 exit_plan_mode 完整计划 Markdown 且将 tool/result 映射为只读 plan-review', () => {
    const planMd = ['# 迁移计划', '', '1. 抽出 shared helper', '2. 补齐单元测试', '3. 回归验证'].join('\n');
    const records = [
      { event: { type: 'user/message', time: 1000, data: { id: 'u1', content: '规划一下架构重构' } } },
      {
        event: {
          type: 'tool/call',
          time: 2000,
          data: {
            turn: 1,
            callId: 'call-exit-plan',
            name: 'exit_plan_mode',
            arguments: JSON.stringify({ plan: planMd }),
          },
        },
      },
    ];
    const pendingProj = projectRecords(records, { finalizeUnfinished: false });
    const pendingBlock = pendingProj.turns[1]!.blocks[0]!;
    assert.equal(pendingBlock.kind, 'approval');
    if (pendingBlock.kind === 'approval') {
      assert.equal(pendingBlock.snapshot?.intent?.kind, 'plan-review');
      assert.equal(pendingBlock.snapshot?.intent?.approve, 'Approve');
      assert.equal(pendingBlock.snapshot?.detail, planMd);
      const view = approvalBlockView(pendingBlock, {}, { isPastTurn: false });
      assert.equal(view?.mode, 'interactive');
    }

    const doneProj = projectRecords([
      ...records,
      {
        event: {
          type: 'tool/result',
          time: 3000,
          data: { callId: 'call-exit-plan', message: { toolCallId: 'call-exit-plan', content: 'Approve' } },
        },
      },
      { event: { type: 'turn/end', time: 3500, data: { turn: 1, reason: { kind: 'completed' } } } },
    ]);
    const doneBlock = doneProj.turns[1]!.blocks[0]!;
    assert.equal(doneBlock.kind, 'approval');
    if (doneBlock.kind === 'approval') {
      const view = approvalBlockView(doneBlock, {}, { isPastTurn: true });
      assert.equal(view?.mode, 'readonly');
      if (view?.mode === 'readonly') {
        assert.equal(view.qa.status, 'answered');
        assert.deepEqual(view.qa.selected, ['Approve']);
      }
    }
  });

  it('Store.setPlanMode 调用 sessions.setPlanMode（不改权限）；unsupported 时返回 false 供退回 legacy', async () => {
    let supportNative = true;
    const calls: string[] = [];
    const answers: unknown[] = [];

    const baseDetail: SessionDetail = {
      id: 'full-p1',
      title: '原生 Plan 会话',
      presetId: 'standard',
      contract: { tools: [], net: 'allow' },
      workspaceId: 'ws',
      hostId: 'h-plan',
      unread: 0,
      preview: '',
      updatedAt: 1000,
      status: 'idle',
      permission: 'workspace-write',
      turns: [],
    };

    const transport: EngineTransport = {
      connectionState: 'connected',
      caps: CAPS,
      lastSeq: 0,
      async connect() {
        return CAPS;
      },
      async verifyOrReconnect() {
        return true;
      },
      async request(method, params) {
        calls.push(method);
        if (method === 'sessions.setPlanMode') {
          if (!supportNative) {
            throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
          }
          const p = params as { active: boolean };
          return {
            session: { ...baseDetail, planMode: { active: p.active, native: true } },
            native: true,
          } as never;
        }
        if (method === 'questions.answer') {
          answers.push(params);
          return { accepted: true } as never;
        }
        return {} as never;
      },
      on() {
        return () => undefined;
      },
      onAny() {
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
      currentId: 'full-p1',
      detail: baseDetail,
      approvals: {
        'ev-plan-1': {
          id: 'ev-plan-1',
          sessionId: 'full-p1',
          runId: 'r1',
          createdAt: 1500,
          kind: 'question',
          title: '执行计划确认',
          summary: '请确认',
          risk: 'low',
          actions: [],
          questionId: 'plan-review',
          intent: { kind: 'plan-review', approve: 'Approve', callId: 'call-plan-1' },
          detail: '# Step 1\nDo work',
        },
      },
    });

    const nativeOk = await store.setPlanMode(true);
    assert.equal(nativeOk, true);
    assert.equal(calls.includes('sessions.setPermission'), false);
    assert.deepEqual(store.getSnapshot().detail?.planMode, { active: true, native: true });

    // 发送反馈修改意见 -> Keep planning + custom
    internal.patch({
      detail: { ...baseDetail, status: 'waiting_approval', planMode: { active: true, native: true } },
    });
    await store.answerPlanReview('ev-plan-1', 'revise', '补充回滚方案');
    assert.equal(answers.length, 1);
    assert.deepEqual(answers[0], {
      sessionId: 'full-p1',
      callId: 'ev-plan-1',
      answers: [{ id: 'plan-review', selected: ['Keep planning'], custom: '补充回滚方案' }],
    });

    // 批准计划 -> Approve 并收口 planMode.active = false
    internal.patch({
      detail: { ...baseDetail, status: 'waiting_approval', planMode: { active: true, native: true } },
      approvals: {
        'ev-plan-2': {
          id: 'ev-plan-2',
          sessionId: 'full-p1',
          runId: 'r2',
          createdAt: 1600,
          kind: 'question',
          title: '执行计划确认',
          summary: '请确认',
          risk: 'low',
          actions: [],
          questionId: 'plan-review',
          intent: { kind: 'plan-review', approve: 'Approve', callId: 'call-plan-2' },
          detail: '# Step 1\nDo work v2',
        },
      },
    });
    await store.answerPlanReview('ev-plan-2', 'approve');
    assert.equal(answers.length, 2);
    assert.deepEqual(answers[1], {
      sessionId: 'full-p1',
      callId: 'ev-plan-2',
      answers: [{ id: 'plan-review', selected: ['Approve'] }],
    });
    assert.equal(store.getSnapshot().detail?.planMode?.active, false);

    // 旧宿主返回 unsupported 时返回 false 让调用方退回 legacy 只读策略
    supportNative = false;
    assert.equal(await store.setPlanMode(true), false);
  });
});
