/**
 * 非阻塞 /plan 工作流、持续修订与轻量执行完成报告（Walkthrough）回归测试：
 *  - isWaitingOnlyForPlanReview / findPendingPlanReviewApproval 精确区分纯 plan-review 等待与普通工具审批；
 *  - isExplicitPlanExecutionCommand 高精准识别明确执行口令，绝不把「可以 / 好 / 你考量考量 / 补一下回滚清单」误判为执行；
 *  - resolvePlanTurnState 与 buildChatTimelineMeta 在 kept / approved / superseded / pending 状态下完全一致；
 *  - summarizeExecutionWalkthrough 零额外轮次提炼执行报告，且对原生单回合续跑只截取批准之后的工具与总结；
 *  - Store.dismissPlanReview 静默解阻（零额外模型轮次）、立即回落 idle，并防止迟到的 cancelled 广播覆盖 plan_kept；
 *  - Store.send 在 waiting_approval + plan-review 挂起时绝不误走死锁的 sessions.steer。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildChatTimelineMeta } from '../app/src/lib/chatTurnMeta';
import {
  buildPlanPrompt,
  findPendingPlanReviewApproval,
  isExplicitPlanExecutionCommand,
  isPlanReviewApprovalApproved,
  isPlanReviewApprovalKept,
  isWaitingOnlyForPlanReview,
  PLAN_EXECUTE_PROMPT,
  PLAN_KEPT_RESOLUTION_MARKER,
  resolvePlanTurnState,
  stripPlanPromptPrefix,
  summarizeExecutionWalkthrough,
} from '../app/src/lib/planMode';
import type { Approval, Capabilities, SessionDetail, SessionSummary, Turn } from '../app/src/protocol';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store } from '../app/src/state/store';

const caps: Capabilities = {
  protocol: 1,
  host: { id: 'test', name: 'test', kind: 'phone', platform: 'test', engineVersion: '0' },
  events: [],
  actions: ['stop', 'steer'],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

const baseSummary: SessionSummary = {
  id: 's_nb_1',
  title: '非阻塞计划测试',
  presetId: 'standard',
  workspaceId: 'ws',
  hostId: 'test',
  status: 'waiting_approval',
  updatedAt: 100,
  unread: 0,
  preview: '评估影响范围',
  planMode: { active: true, native: true },
};

function makePlanReviewApproval(overrides?: Partial<Approval>): Approval {
  return {
    id: 'ev_plan_1',
    callId: 'call_plan_1',
    sessionId: baseSummary.id,
    runId: 'run_1',
    createdAt: 100,
    kind: 'question',
    title: 'Plan Review',
    summary: '是否按该评估与回滚清单执行？',
    detail: '## 影响模块\n- 模块 A\n## 回滚清单\n- 回滚步骤 1',
    risk: 'low',
    actions: [],
    options: [
      { label: 'Approve', description: 'Approve and execute' },
      { label: 'Keep planning', description: 'Revise plan' },
    ],
    questionId: 'plan-review',
    intent: { kind: 'plan-review', approve: 'Approve', callId: 'call_plan_1' },
    ...overrides,
  };
}

function makeNativePlanStore(
  approval: Approval,
  request: (method: string, params?: unknown) => Promise<unknown>,
): Store {
  const store = new Store(
    {
      hostAvailable: false,
      hostStatus: async () => null,
      startHost: async () => true,
      stopHost: async () => true,
      deviceConditions: async () => null,
      setRunActive: () => undefined,
      loadLightConfig: async () => null,
      now: () => 5_000,
    },
    { switchToFull: async () => false, switchToLight: async () => false, now: () => 5_000 },
  );
  const planTurn: Turn = {
    id: 't_plan_native',
    role: 'assistant',
    createdAt: 100,
    status: 'streaming',
    blocks: [
      {
        kind: 'approval',
        id: 'ap_plan_1',
        approvalId: approval.id,
        snapshot: approval,
      },
    ],
  };
  const detail: SessionDetail = {
    ...baseSummary,
    permission: 'workspace-write',
    turns: [planTurn],
    contract: { tools: [], net: 'allow' },
  };
  (store as unknown as { client: { request: typeof request } }).client = { request };
  (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
    engineKind: 'proot',
    engine: { ...initialEngineState, mode: 'full' },
    caps,
    sessions: [baseSummary],
    currentId: baseSummary.id,
    detail,
    approvals: { [approval.id]: approval },
  });
  return store;
}

describe('非阻塞 /plan 纯函数与状态机', () => {
  it('isWaitingOnlyForPlanReview 仅在唯一阻塞项是 plan-review 时返回 true', () => {
    const planAp = makePlanReviewApproval();
    assert.equal(isWaitingOnlyForPlanReview('waiting_approval', { [planAp.id]: planAp }, baseSummary.id), true);
    assert.equal(isWaitingOnlyForPlanReview('idle', { [planAp.id]: planAp }, baseSummary.id), false);
    assert.equal(isWaitingOnlyForPlanReview('running', { [planAp.id]: planAp }, baseSummary.id), false);

    const toolAp: Approval = {
      id: 'ev_tool_1',
      sessionId: baseSummary.id,
      runId: 'run_1',
      createdAt: 101,
      kind: 'approval',
      title: '要执行：bash',
      summary: 'rm -rf tmp',
      risk: 'high',
      actions: ['approve', 'reject'],
    };
    assert.equal(
      isWaitingOnlyForPlanReview('waiting_approval', { [planAp.id]: planAp, [toolAp.id]: toolAp }, baseSummary.id),
      false,
    );
    assert.equal(findPendingPlanReviewApproval({ [planAp.id]: planAp }, baseSummary.id)?.id, planAp.id);
    assert.equal(
      findPendingPlanReviewApproval(
        {
          [planAp.id]: {
            ...planAp,
            resolution: { decision: 'reject', by: 'user', custom: PLAN_KEPT_RESOLUTION_MARKER, at: 200 },
          },
        },
        baseSummary.id,
      ),
      null,
    );
  });

  it('isExplicitPlanExecutionCommand 精准识别执行口令且绝不误判非执行追问', () => {
    assert.equal(isExplicitPlanExecutionCommand('批准并执行'), true);
    assert.equal(isExplicitPlanExecutionCommand('按方案执行'), true);
    assert.equal(isExplicitPlanExecutionCommand('按计划执行吧'), false);
    assert.equal(isExplicitPlanExecutionCommand('开始执行'), true);
    assert.equal(isExplicitPlanExecutionCommand('Proceed'), true);
    assert.equal(isExplicitPlanExecutionCommand('proceed with plan'), true);

    // 非执行指令与讨论句必须返回 false，继续更新 Plan 文档
    assert.equal(isExplicitPlanExecutionCommand('可以'), false);
    assert.equal(isExplicitPlanExecutionCommand('好的'), false);
    assert.equal(isExplicitPlanExecutionCommand('这个部分需要放在这里吗，你考量考量'), false);
    assert.equal(isExplicitPlanExecutionCommand('把数据库回滚检查清单也补充进去'), false);
    assert.equal(isExplicitPlanExecutionCommand('别改后端，只改前端的方案'), false);
  });

  it('buildPlanPrompt(revise) 与 stripPlanPromptPrefix 往返干净', () => {
    const revised = buildPlanPrompt('补充灰度回滚步骤', { revise: true });
    assert.ok(revised.startsWith('【计划模式 · 修订】'));
    assert.equal(stripPlanPromptPrefix(revised), '补充灰度回滚步骤');
  });

  it('resolvePlanTurnState 与 buildChatTimelineMeta 对 kept / superseded / approved 语义一致', () => {
    const turns: Turn[] = [
      {
        id: 'u1',
        role: 'user',
        createdAt: 1,
        status: 'done',
        blocks: [{ kind: 'text', id: 'u1t', text: '【计划模式】评估影响' }],
      },
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 2,
        status: 'done',
        blocks: [{ kind: 'text', id: 'a1t', text: '方案 v1' }],
        meta: { plan: true },
      },
      {
        id: 'u2',
        role: 'user',
        createdAt: 3,
        status: 'done',
        blocks: [{ kind: 'text', id: 'u2t', text: buildPlanPrompt('补充回滚清单', { revise: true }) }],
      },
      {
        id: 'a2',
        role: 'assistant',
        createdAt: 4,
        status: 'done',
        blocks: [{ kind: 'text', id: 'a2t', text: '方案 v2（含回滚清单）' }],
        meta: { plan: true },
      },
    ];
    const opts = { keptPlanTurnIds: { a2: true } };
    const timeline = buildChatTimelineMeta(turns, opts);
    assert.equal(resolvePlanTurnState(turns, 1, opts), 'superseded');
    assert.equal(resolvePlanTurnState(turns, 3, opts), 'kept');
    assert.equal(timeline.byIndex[1]?.planState, 'superseded');
    assert.equal(timeline.byIndex[3]?.planState, 'kept');
    assert.equal(timeline.latestPendingPlanTurnId, null);
  });

  it('summarizeExecutionWalkthrough 仅提炼原生批准后的执行工具与总结，并过滤简短无工具回复', () => {
    const approvedPlanSnap = makePlanReviewApproval({
      resolution: { decision: 'approve', selected: ['Approve'], by: 'user', at: 150 },
    });
    assert.equal(isPlanReviewApprovalApproved(approvedPlanSnap), true);
    assert.equal(isPlanReviewApprovalKept(approvedPlanSnap), false);

    const nativeExecTurn: Turn = {
      id: 't_exec_native',
      role: 'assistant',
      createdAt: 100,
      status: 'done',
      blocks: [
        { kind: 'text', id: 'b0', text: '这是审批前的规划草稿，不应混入执行报告' },
        { kind: 'approval', id: 'b1', approvalId: approvedPlanSnap.id, snapshot: approvedPlanSnap },
        {
          kind: 'tool',
          id: 'b2',
          name: 'edit_file',
          summary: '修改 app/src/lib/planMode.ts',
          state: 'done',
          input: { path: 'app/src/lib/planMode.ts' },
        },
        {
          kind: 'tool',
          id: 'b3',
          name: 'bash',
          summary: 'npm run verify',
          state: 'done',
        },
        {
          kind: 'text',
          id: 'b4',
          text: '## 变更内容\n已重构非阻塞计划模式。\n## 验证结果\n全部单测通过。',
        },
      ],
    };
    const wt = summarizeExecutionWalkthrough(nativeExecTurn);
    assert.ok(wt);
    assert.equal(wt.toolCount, 2);
    assert.deepEqual(wt.touchedFiles, ['app/src/lib/planMode.ts']);
    assert.ok(!wt.text.includes('审批前的规划草稿'));
    assert.ok(wt.text.includes('全部单测通过'));

    const timeline = buildChatTimelineMeta([nativeExecTurn]);
    assert.equal(timeline.byIndex[0]?.isPlanExecutionTurn, true);

    // 简短无工具回复应被静默过滤，避免强行套大卡
    const trivialTurn: Turn = {
      id: 't_trivial',
      role: 'assistant',
      createdAt: 200,
      status: 'done',
      blocks: [{ kind: 'text', id: 'bt', text: '好的，已完成。' }],
    };
    assert.equal(summarizeExecutionWalkthrough(trivialTurn), null);

    // 快速模式执行回合也应被 buildChatTimelineMeta 识别
    const lightExecTurns: Turn[] = [
      {
        id: 'u_exec',
        role: 'user',
        createdAt: 1,
        status: 'done',
        blocks: [{ kind: 'text', id: 'ue', text: PLAN_EXECUTE_PROMPT }],
      },
      {
        id: 'a_exec',
        role: 'assistant',
        createdAt: 2,
        status: 'done',
        blocks: [
          {
            kind: 'tool',
            id: 'te1',
            name: 'write_file',
            summary: '写入 docs/notes.md',
            state: 'done',
            input: { file_path: 'docs/notes.md' },
          },
          { kind: 'text', id: 'ae', text: '已完成修改并通过检查。' },
        ],
      },
    ];
    const lightExecTimeline = buildChatTimelineMeta(lightExecTurns);
    assert.equal(lightExecTimeline.byIndex[1]?.isPlanExecutionTurn, true);
  });
});

describe('Store 非阻塞计划解阻与防死锁行为', () => {
  it('dismissPlanReview 静默停止等待、标记 plan_kept、回到 idle，且不被迟到的 cancelled 广播覆盖', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const approval = makePlanReviewApproval();
    const store = makeNativePlanStore(approval, async (method, params) => {
      calls.push({ method, params });
      if (method === 'sessions.stop') return { accepted: true };
      if (method === 'sessions.setPlanMode') return { native: true, session: { planMode: { active: false, native: true } } };
      return {};
    });

    const ok = await store.dismissPlanReview(approval.id, { exitPlanMode: true });
    assert.equal(ok, true);
    assert.deepEqual(
      calls.map((c) => c.method),
      ['sessions.stop', 'sessions.setPlanMode'],
    );
    const snap = store.getSnapshot();
    assert.equal(snap.detail?.status, 'idle');
    assert.equal(Object.keys(snap.approvals).length, 0);
    const blk = snap.detail?.turns[0]?.blocks[0];
    assert.equal(blk?.kind, 'approval');
    assert.equal(blk.snapshot?.resolution?.custom, PLAN_KEPT_RESOLUTION_MARKER);
    assert.equal(isPlanReviewApprovalKept(blk.snapshot), true);

    // 模拟服务端迟到的 sessions.stop cancelled 广播：不得把 plan_kept 覆盖成 cancelled，也不得翻回 running
    (store as unknown as { applyEvent: (name: string, data: Record<string, unknown>) => void }).applyEvent(
      'approval.resolved',
      {
        sessionId: baseSummary.id,
        approvalId: approval.id,
        decision: 'reject',
        by: 'user',
        custom: 'cancelled',
        at: 9999,
      },
    );
    const afterBroadcast = store.getSnapshot();
    assert.equal(afterBroadcast.detail?.status, 'idle');
    const blkAfter = afterBroadcast.detail?.turns[0]?.blocks[0];
    assert.equal(blkAfter?.kind, 'approval');
    assert.equal(blkAfter.snapshot?.resolution?.custom, PLAN_KEPT_RESOLUTION_MARKER);
  });

  it('send(keepPlanningOnReview: true) 在 plan-review 挂起时直接回答 Keep planning，绝不调用 sessions.steer', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const approval = makePlanReviewApproval();
    const store = makeNativePlanStore(approval, async (method, params) => {
      calls.push({ method, params });
      if (method === 'questions.answer') return { accepted: true };
      return {};
    });

    const sent = await store.send('顺便把灰度回滚清单也补上', {
      keepPlanningOnReview: true,
      skipRoute: true,
    });
    assert.equal(sent, true);
    assert.deepEqual(
      calls.map((c) => c.method),
      ['questions.answer'],
    );
    const answerParams = calls[0]!.params as {
      callId: string;
      answers: Array<{ id: string; selected: string[]; custom?: string }>;
    };
    assert.equal(answerParams.callId, approval.id);
    assert.deepEqual(answerParams.answers[0]?.selected, ['Keep planning']);
    assert.equal(answerParams.answers[0]?.custom, '顺便把灰度回滚清单也补上');
  });

  it('send(普通消息) 在 plan-review 挂起时先静默解阻再走 sessions.send，绝不陷入 steer 死锁', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const approval = makePlanReviewApproval();
    const store = makeNativePlanStore(approval, async (method, params) => {
      calls.push({ method, params });
      if (method === 'sessions.stop') return { accepted: true };
      if (method === 'sessions.send') return { accepted: true };
      return {};
    });

    const sent = await store.send('帮我查一下今天的日志', { skipRoute: true });
    assert.equal(sent, true);
    assert.deepEqual(
      calls.map((c) => c.method),
      ['sessions.stop', 'sessions.send'],
    );
  });

  it('setPlanMode(false) 在 plan-review 挂起时会自动先解除阻塞再关闭计划模式', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const approval = makePlanReviewApproval();
    const store = makeNativePlanStore(approval, async (method, params) => {
      calls.push({ method, params });
      if (method === 'sessions.stop') return { accepted: true };
      if (method === 'sessions.setPlanMode') {
        return { native: true, session: { planMode: { active: false, native: true } } };
      }
      return {};
    });

    const ok = await store.setPlanMode(false);
    assert.equal(ok, true);
    assert.deepEqual(
      calls.map((c) => c.method),
      ['sessions.stop', 'sessions.setPlanMode'],
    );
    assert.equal(store.getSnapshot().detail?.status, 'idle');
  });
});
