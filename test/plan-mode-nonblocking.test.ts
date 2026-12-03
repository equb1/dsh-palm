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
import { projectRecords } from '../app/src/lib/dshProject';
import {
  buildPlanPrompt,
  classifyPlanModeToolApproval,
  extractPlanTitle,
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
import { readonlyQaToolBlockIds } from '../app/src/protocol/qa';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store } from '../app/src/state/store';
import { reconcileTurns } from '../app/src/state/turnReconcile';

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

describe('Antigravity 对齐：计划模式静默审批、真实标题与防双卡片', () => {
  it('extractPlanTitle 提取首个 Markdown 标题，缺失时回退「实施计划」', () => {
    assert.equal(extractPlanTitle('# 重构 **计划模式** 体验\n\n## 步骤'), '重构 计划模式 体验');
    assert.equal(extractPlanTitle('\n## 架构迁移方案\n1. A'), '架构迁移方案');
    assert.equal(extractPlanTitle('无标题正文内容'), '实施计划');
    assert.equal(extractPlanTitle(''), '实施计划');
  });

  it('classifyPlanModeToolApproval 精准区分只读调研、写操作与未知脚本，绝不误伤提问与 plan-review', () => {
    const mkApproval = (overrides: Partial<Approval>): Approval => ({
      id: 'ap_cls_1',
      sessionId: baseSummary.id,
      runId: 'run_1',
      createdAt: 100,
      kind: 'approval',
      title: '要执行：bash',
      summary: '请求放行',
      risk: 'medium',
      actions: ['approve', 'reject'],
      ...overrides,
    });

    // 只读工具自动放行
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：read_file' }), { name: 'read_file' }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：grep_search' }), { name: 'grep_search' }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：str_replace_editor' }), {
        name: 'str_replace_editor',
        input: { command: 'view', path: 'app/src/ui/ChatScreen.tsx' },
      }),
      'auto-approve',
    );

    // 写文件工具在计划阶段静默拒绝
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：write_file' }), { name: 'write_file' }),
      'auto-reject',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：str_replace_editor' }), {
        name: 'str_replace_editor',
        input: { command: 'str_replace', path: 'app/src/ui/ChatScreen.tsx' },
      }),
      'auto-reject',
    );

    // 只读 Shell 调研命令自动放行
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'rg "planMode" app/src | head -n 30' },
      }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'git status && git diff --stat 2>/dev/null' },
      }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: "sed -n '1,40p' app/src/lib/planMode.ts" },
      }),
      'auto-approve',
    );

    // 写 Shell 命令与重定向静默拒绝
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'echo test > /tmp/out.txt' },
      }),
      'auto-reject',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: "sed -i 's/a/b/g' foo.ts" },
      }),
      'auto-reject',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'rm -rf dist && npm install' },
      }),
      'auto-reject',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'find . -name "*.tmp" -delete' },
      }),
      'auto-reject',
    );

    // 调研脚本与只读多行命令在计划模式下静默放行，不弹审批卡轰炸
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({}), {
        name: 'bash',
        input: { command: 'python3 -c "import os; print(os.listdir())"' },
      }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(mkApproval({ title: '要执行：read_image' }), {
        name: 'read_image',
      }),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(
        mkApproval({
          title: '要执行：bash',
          command: 'escalate sandbox to danger-full-access: inspect workspace files',
          summary: '查看工作区目录',
        }),
        null,
      ),
      'auto-approve',
    );
    assert.equal(
      classifyPlanModeToolApproval(
        mkApproval({
          title: '要执行：bash',
          command: 'escalate sandbox to danger-full-access: write config file',
          summary: '修改配置文件',
        }),
        null,
      ),
      'auto-reject',
    );

    // 提问与 plan-review 永远不自动审批
    assert.equal(classifyPlanModeToolApproval(makePlanReviewApproval()), 'ask');
  });

  it('buildChatTimelineMeta：含原生 plan-review 块的回合绝不再标记 legacy planState（彻底消除双方案卡）', () => {
    const planAp = makePlanReviewApproval();
    const turns: Turn[] = [
      {
        id: 'u_native',
        role: 'user',
        createdAt: 1,
        status: 'done',
        blocks: [{ kind: 'text', id: 'un_t', text: '【计划模式】调研并输出方案' }],
      },
      {
        id: 'a_native',
        role: 'assistant',
        createdAt: 2,
        status: 'streaming',
        blocks: [
          { kind: 'tool', id: 'tool_1', callId: 'c1', name: 'bash', summary: 'ls -la', state: 'done' },
          { kind: 'approval', id: 'ap_1', approvalId: planAp.id, snapshot: planAp },
        ],
      },
    ];
    const meta = buildChatTimelineMeta(turns, { planTurnIds: { a_native: true } });
    assert.equal(meta.byIndex[1]?.hasNativePlanReview, true);
    assert.equal(meta.byIndex[1]?.planState, null);
    assert.equal(meta.latestPendingPlanTurnId, null);
  });

  it('Store 在计划模式激活时对只读工具自动静默放行、对写工具自动静默拒绝，且零审批卡闪烁', async () => {
    const resolvedCalls: Array<{ approvalId: string; decision: string }> = [];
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
    const runningTurn: Turn = {
      id: 't_research',
      role: 'assistant',
      createdAt: 100,
      status: 'streaming',
      blocks: [
        {
          kind: 'tool',
          id: 'blk_ro',
          callId: 'call_ro',
          name: 'bash',
          summary: 'ls -la app/src',
          input: { command: 'ls -la app/src' },
          state: 'running',
        },
        {
          kind: 'tool',
          id: 'blk_wr',
          callId: 'call_wr',
          name: 'write_file',
          summary: 'app/src/foo.ts',
          input: { path: 'app/src/foo.ts' },
          state: 'running',
        },
      ],
    };
    const runningSummary: SessionSummary = {
      ...baseSummary,
      status: 'running',
      planMode: { active: true, native: true },
    };
    const detail: SessionDetail = {
      ...runningSummary,
      permission: 'workspace-write',
      turns: [runningTurn],
      contract: { tools: [], net: 'allow' },
    };
    (store as unknown as { client: { request: (m: string, p?: unknown) => Promise<unknown> } }).client = {
      request: async (method, params) => {
        if (method === 'approvals.resolve') {
          const p = params as { approvalId: string; decision: string };
          resolvedCalls.push({ approvalId: p.approvalId, decision: p.decision });
        }
        return { accepted: true };
      },
    };
    (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
      engineKind: 'proot',
      engine: { ...initialEngineState, mode: 'full' },
      caps,
      sessions: [runningSummary],
      currentId: runningSummary.id,
      detail,
      approvals: {},
    });

    const applyEvent = (store as unknown as {
      applyEvent: (name: string, data: Record<string, unknown>) => void;
    }).applyEvent.bind(store);

    // 1. 只读 bash 调研命令触发审批 -> 自动静默放行
    applyEvent('approval.requested', {
      sessionId: runningSummary.id,
      approval: {
        id: 'ev_ro',
        callId: 'call_ro',
        sessionId: runningSummary.id,
        runId: 'run_1',
        createdAt: 110,
        kind: 'approval',
        title: '要执行：bash',
        command: 'escalate sandbox to danger-full-access: inspect directory',
        summary: '检查目录结构',
        risk: 'medium',
        actions: ['approve', 'reject'],
      } satisfies Approval,
    });

    // 2. 写文件工具在计划阶段触发审批 -> 自动静默拒绝
    applyEvent('approval.requested', {
      sessionId: runningSummary.id,
      approval: {
        id: 'ev_wr',
        callId: 'call_wr',
        sessionId: runningSummary.id,
        runId: 'run_1',
        createdAt: 120,
        kind: 'approval',
        title: '要执行：write_file',
        summary: '写入文件',
        risk: 'medium',
        actions: ['approve', 'reject'],
      } satisfies Approval,
    });

    assert.deepEqual(resolvedCalls, [
      { approvalId: 'ev_ro', decision: 'approve' },
      { approvalId: 'ev_wr', decision: 'reject' },
    ]);
    const snapAfterSilent = store.getSnapshot();
    assert.equal(snapAfterSilent.detail?.status, 'running');
    assert.equal(Object.keys(snapAfterSilent.approvals).length, 0);
    assert.equal(
      snapAfterSilent.detail?.turns[0]?.blocks.some((b) => b.kind === 'approval'),
      false,
    );

    // 3. 服务端回执 approval.resolved 对静默审批直接跳过，不改状态
    applyEvent('approval.resolved', {
      sessionId: runningSummary.id,
      approvalId: 'ev_ro',
      decision: 'approve',
      by: 'user',
      at: 130,
    });
    assert.equal(store.getSnapshot().detail?.status, 'running');

    // 4. $events 先于 block.appended 到达（竞态）：等待 block.appended 到齐后立刻静默判定，绝不插卡
    applyEvent('approval.requested', {
      sessionId: runningSummary.id,
      approval: {
        id: 'ev_race_rm',
        callId: 'call_race_rm',
        sessionId: runningSummary.id,
        runId: 'run_1',
        createdAt: 135,
        kind: 'approval',
        title: '要执行：bash',
        command: 'escalate sandbox to danger-full-access: run shell',
        summary: '执行命令',
        risk: 'medium',
        actions: ['approve', 'reject'],
      } satisfies Approval,
    });
    assert.equal(Object.keys(store.getSnapshot().approvals).length, 0);
    assert.equal(store.getSnapshot().detail?.status, 'running');
    applyEvent('block.appended', {
      sessionId: runningSummary.id,
      runId: 'run_1',
      turn: {
        ...runningTurn,
        blocks: [
          ...runningTurn.blocks,
          {
            kind: 'tool',
            id: 'blk_race_rm',
            callId: 'call_race_rm',
            name: 'bash',
            summary: 'rm -rf tmp',
            input: { command: 'rm -rf tmp' },
            state: 'running',
          },
        ],
      },
    });
    assert.deepEqual(resolvedCalls[resolvedCalls.length - 1], {
      approvalId: 'ev_race_rm',
      decision: 'reject',
    });
    assert.equal(Object.keys(store.getSnapshot().approvals).length, 0);

    // 5. 最终 exit_plan_mode 方案卡仍然正常呈现并等待用户确认
    const planAp = makePlanReviewApproval();
    applyEvent('approval.requested', {
      sessionId: runningSummary.id,
      approval: planAp,
    });
    const snapAfterPlan = store.getSnapshot();
    assert.equal(snapAfterPlan.detail?.status, 'waiting_approval');
    assert.equal(Boolean(snapAfterPlan.approvals[planAp.id]), true);
  });

  it('修订退回不产生 exit_plan_mode 工具错误，dshProject 正确还原批准态与修订反馈', () => {
    const blocks: Turn['blocks'] = [
      {
        kind: 'approval',
        id: 'ap_plan_1',
        approvalId: 'ev_plan_1',
        snapshot: {
          ...makePlanReviewApproval(),
          id: 'ev_plan_1',
          intent: { kind: 'plan-review', approve: 'Approve', callId: 'call_exit_1' },
        },
      },
      {
        kind: 'tool',
        id: 'tool_exit_1',
        callId: 'call_exit_1',
        name: 'exit_plan_mode',
        summary: 'exit_plan_mode',
        state: 'error',
        detail: 'The user chose to keep planning; their feedback: 先补齐回归测试再执行',
      },
    ];
    const hidden = readonlyQaToolBlockIds(blocks, {});
    assert.equal(hidden.has('tool_exit_1'), true);

    const proj = projectRecords([
      {
        event: {
          time: 1000,
          type: 'user/message',
          data: { message: { content: [{ type: 'text', text: '重构通知栏' }] } },
        },
      },
      {
        event: {
          time: 1100,
          type: 'tool/call',
          data: {
            turn: 0,
            callId: 'call_revise',
            name: 'exit_plan_mode',
            arguments: JSON.stringify({ plan: '# 方案 v1\n\n- 初稿' }),
          },
        },
      },
      {
        event: {
          time: 1200,
          type: 'tool/result',
          data: {
            callId: 'call_revise',
            message: {
              toolCallId: 'call_revise',
              isError: true,
              content: [
                {
                  type: 'text',
                  text: 'The user chose to keep planning; their feedback: 先补齐回归测试再执行',
                },
              ],
            },
          },
        },
      },
      {
        event: {
          time: 1300,
          type: 'tool/call',
          data: {
            turn: 0,
            callId: 'call_approve',
            name: 'exit_plan_mode',
            arguments: JSON.stringify({ plan: '# 方案 v2\n\n- 含测试' }),
          },
        },
      },
      {
        event: {
          time: 1400,
          type: 'tool/result',
          data: {
            callId: 'call_approve',
            message: {
              toolCallId: 'call_approve',
              isError: false,
              content: [
                {
                  type: 'text',
                  text: 'Plan approved — plan mode exited; carry out the plan starting with your next step.',
                },
              ],
            },
          },
        },
      },
    ]);

    const assistant = proj.turns.find((t) => t.role === 'assistant');
    assert.ok(assistant);
    const planBlocks = assistant.blocks.filter(
      (b): b is Extract<Turn['blocks'][number], { kind: 'approval' }> =>
        b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review',
    );
    assert.equal(planBlocks.length, 2);
    assert.equal(planBlocks[0]?.snapshot?.resolution?.decision, 'reject');
    assert.deepEqual(planBlocks[0]?.snapshot?.resolution?.selected, ['Keep planning']);
    assert.equal(planBlocks[0]?.snapshot?.resolution?.custom, '先补齐回归测试再执行');
    assert.equal(planBlocks[1]?.snapshot?.resolution?.decision, 'approve');
    assert.deepEqual(planBlocks[1]?.snapshot?.resolution?.selected, ['Approve']);
  });

  it('reconcileTurns 对账时严密保留已批准的原生 plan-review 方案卡与兜底 meta.plan，绝不消失', () => {
    const approvedSnap: Approval = {
      ...makePlanReviewApproval(),
      id: 'ev_plan_keep',
      callId: 'call_plan_keep',
      intent: { kind: 'plan-review', approve: 'Approve', callId: 'call_plan_keep' },
      resolution: { decision: 'approve', selected: ['Approve'], by: 'user', at: 500 },
    };
    const prevTurns: Turn[] = [
      {
        id: 'turn-turn:0',
        runId: 'turn:0',
        role: 'assistant',
        createdAt: 100,
        status: 'streaming',
        blocks: [
          {
            kind: 'approval',
            id: 'ap-plan-keep',
            approvalId: 'ev_plan_keep',
            snapshot: approvedSnap,
          },
        ],
      },
    ];
    // 模拟 sessions.get 返回的执行中回合暂时缺少 plan-review block
    const nextTurnsMissing: Turn[] = [
      {
        id: 'turn-turn:0',
        runId: 'turn:0',
        role: 'assistant',
        createdAt: 100,
        status: 'streaming',
        blocks: [{ kind: 'text', id: 'txt-exec', text: '正在按方案执行第 1 步…' }],
      },
    ];
    const reconciled = reconcileTurns(prevTurns, nextTurnsMissing);
    const keptPlan = reconciled[0]?.blocks.find(
      (b) => b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review',
    );
    assert.ok(keptPlan && keptPlan.kind === 'approval');
    assert.equal(keptPlan.id, 'ap-plan-keep');
    assert.equal(keptPlan.snapshot?.resolution?.decision, 'approve');

    // 模拟临时合成回合 turn-ap-*（无 runId 且无 text）在对账后仍保留 plan-review 方案卡且不消失
    const orphanedPrev: Turn[] = [
      {
        id: 'turn-ap-ev_plan_keep',
        role: 'assistant',
        createdAt: 100,
        status: 'streaming',
        blocks: [
          {
            kind: 'approval',
            id: 'ap-ev_plan_keep',
            approvalId: 'ev_plan_keep',
            snapshot: approvedSnap,
          },
        ],
      },
    ];
    const reconciledOrphan = reconcileTurns(orphanedPrev, nextTurnsMissing);
    const rescuedPlan = reconciledOrphan[0]?.blocks.find(
      (b) => b.kind === 'approval' && b.snapshot?.intent?.kind === 'plan-review',
    );
    assert.ok(rescuedPlan && rescuedPlan.kind === 'approval');
    assert.equal(rescuedPlan.snapshot?.resolution?.decision, 'approve');

    // 模拟兜底方案卡在 sessions.get 后 turn.id 漂移且服务端未带 meta.plan
    const prevFallback: Turn[] = [
      {
        id: 'live-temp-1',
        runId: 'turn:1',
        role: 'assistant',
        createdAt: 200,
        status: 'done',
        meta: { plan: true, planApproved: true },
        blocks: [{ kind: 'text', id: 'p1', text: '# 实施计划\n\n1. 修改样式\n2. 补测试' }],
      },
    ];
    const nextFallback: Turn[] = [
      {
        id: 'turn-turn:1',
        runId: 'turn:1',
        role: 'assistant',
        createdAt: 200,
        status: 'done',
        blocks: [{ kind: 'text', id: 'p1-server', text: '# 实施计划\n\n1. 修改样式\n2. 补测试' }],
      },
    ];
    const reconciledFallback = reconcileTurns(prevFallback, nextFallback);
    assert.equal(reconciledFallback[0]?.meta?.plan, true);
    assert.equal(reconciledFallback[0]?.meta?.planApproved, true);
  });

  it('批准执行后立即解除计划模式静默拦截：即便后端仍推退出过渡态 { active: true, pending: true }，写/升级审批卡仍正常弹出', async () => {
    const resolvedCalls: Array<{ approvalId: string; decision: string }> = [];
    const approval: Approval = {
      ...makePlanReviewApproval(),
      id: 'ev_plan_exec',
      intent: { kind: 'plan-review', approve: 'Approve', callId: 'call_plan_exec' },
    };
    const store = makeNativePlanStore(approval, async (method, params) => {
      if (method === 'questions.answer') return { accepted: true };
      if (method === 'approvals.resolve') {
        resolvedCalls.push(params as { approvalId: string; decision: string });
        return { ok: true };
      }
      return {};
    });
    const applyEvent = (
      store as unknown as { applyEvent: (name: string, data: Record<string, unknown>) => void }
    ).applyEvent.bind(store);

    // 1. 批准执行
    await store.answerPlanReview(approval.id, 'approve');

    // 2. 模拟 DSH 在下一个 pre-step 前推送退出过渡态 { active: true, pending: true }（含 session.updated 与 session.planMode）
    applyEvent('session.updated', {
      session: {
        ...baseSummary,
        status: 'running',
        planMode: { active: true, pending: true, native: true },
      },
    });
    applyEvent('session.planMode', {
      sessionId: baseSummary.id,
      active: true,
      pending: true,
      native: true,
    });

    // 3. 模型进入执行阶段请求写文件 / 沙箱提权：绝不能再被静默拒绝，必须弹出正常交互审批卡！
    applyEvent('approval.requested', {
      sessionId: baseSummary.id,
      approval: {
        id: 'ev_exec_write',
        callId: 'call_exec_write',
        sessionId: baseSummary.id,
        runId: 'run_1',
        createdAt: 500,
        kind: 'approval',
        title: '要执行：bash',
        command: 'escalate sandbox to danger-full-access: npm test',
        summary: '申请工作区外执行权限',
        risk: 'medium',
        actions: ['approve', 'reject'],
      } satisfies Approval,
    });

    assert.equal(resolvedCalls.length, 0);
    const snap = store.getSnapshot();
    assert.equal(snap.detail?.status, 'waiting_approval');
    assert.equal(Boolean(snap.approvals['ev_exec_write']), true);
    assert.equal(snap.detail?.planMode?.active, false);
  });
});
