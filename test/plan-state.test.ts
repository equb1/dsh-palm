/**
 * /plan 状态机与电脑宿主启动器参数回归测试：
 *  - Plan v1 -> 修改意见 -> Plan v2 时，Plan v1 立即变为 superseded，仅 Plan v2 为 pending；
 *  - 已批准的计划在后续新建计划时仍保持 approved；
 *  - Store.approveAndExecutePlan 严格先 await setPermission 再 send，且单飞防连点；
 *  - engine/src/real/launcher parseRealBridgeArgs 支持免参 8787 默认与显式参数兼容。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  findLatestPendingPlanTurnId,
  isPlanExecutionPromptText,
  PLAN_EXECUTE_PROMPT,
  PLAN_LEGACY_EXECUTE_PROMPT,
  resolvePlanTurnState,
  type PlanTurnLike,
} from '../app/src/lib/planMode';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store } from '../app/src/state/store';
import type { Capabilities, SessionDetail, SessionSummary } from '../app/src/protocol';
import { DEFAULT_BRIDGE_PORT, parseRealBridgeArgs } from '../engine/src/real/launcher';

const caps: Capabilities = {
  protocol: 1,
  host: { id: 'test', name: 'test', kind: 'phone', platform: 'test', engineVersion: '0' },
  events: [],
  actions: [],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

const summary: SessionSummary = {
  id: 's_plan_1',
  title: '计划测试',
  presetId: 'standard',
  workspaceId: 'ws',
  hostId: 'test',
  status: 'idle',
  updatedAt: 100,
  unread: 0,
  preview: '计划',
};

function makeTurn(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  extra?: Partial<PlanTurnLike> & { createdAt?: number },
) {
  return {
    id,
    role,
    createdAt: extra?.createdAt ?? 10,
    status: (extra?.status ?? 'done') as 'done' | 'streaming',
    blocks: [{ kind: 'text' as const, id: `${id}-b`, text }],
    meta: extra?.meta,
  };
}

function makePlanStore(
  turns: ReturnType<typeof makeTurn>[],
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
      now: () => 2_000,
    },
    { switchToFull: async () => false, switchToLight: async () => false, now: () => 2_000 },
  );
  const detail: SessionDetail = {
    id: summary.id,
    title: summary.title,
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'test',
    status: 'idle',
    updatedAt: 100,
    unread: 0,
    preview: '计划',
    permission: 'plan',
    turns,
    contract: { tools: [], net: 'allow' },
  };
  const internals = store as unknown as {
    patch: (next: Record<string, unknown>) => void;
    client: unknown;
  };
  internals.patch({
    caps,
    sessions: [summary],
    currentId: summary.id,
    detail,
    engineKind: 'proot',
    engine: {
      ...initialEngineState,
      mode: 'full',
      target: 'full',
      link: 'proot',
      lightReady: true,
    },
    error: null,
    busy: false,
  });
  internals.client = { request };
  return store;
}

describe('planMode lifecycle state machine', () => {
  it('Plan v1 在用户提修改意见产出 Plan v2 后自动转为 superseded，不再保留可执行按钮', () => {
    const turns = [
      makeTurn('u1', 'user', '【计划模式】帮我做登录页'),
      makeTurn('a1', 'assistant', '## 计划 v1\n1. 创建表单', { meta: { plan: true } }),
      makeTurn('u2', 'user', '【计划模式】按我的意见调整计划：改成手机号验证码登录'),
      makeTurn('a2', 'assistant', '## 计划 v2\n1. 手机号输入框', { meta: { plan: true } }),
    ];

    assert.equal(resolvePlanTurnState(turns, 1), 'superseded');
    assert.equal(resolvePlanTurnState(turns, 3), 'pending');
    assert.equal(findLatestPendingPlanTurnId(turns), 'a2');
  });

  it('Plan v2 正在流式生成时，Plan v1 已立刻失效为 superseded', () => {
    const turns = [
      makeTurn('u1', 'user', '【计划模式】方案1'),
      makeTurn('a1', 'assistant', '计划 v1'),
      makeTurn('u2', 'user', '【计划模式】按我的意见调整计划：改一下'),
      makeTurn('a2', 'assistant', '正在生成 v2...', { status: 'streaming' }),
    ];

    assert.equal(resolvePlanTurnState(turns, 1), 'superseded');
    assert.equal(resolvePlanTurnState(turns, 3), 'streaming');
    assert.equal(findLatestPendingPlanTurnId(turns), null);
  });

  it('执行 Plan v2 后，Plan v1 保持 superseded，Plan v2 为 approved，后续执行回复不显示计划卡片', () => {
    const turns = [
      makeTurn('u1', 'user', '【计划模式】重构模块'),
      makeTurn('a1', 'assistant', '计划 v1', { meta: { plan: true, planSuperseded: true } }),
      makeTurn('u2', 'user', '【计划模式】按我的意见调整计划：保留旧 API 兼容'),
      makeTurn('a2', 'assistant', '计划 v2', { meta: { plan: true } }),
      makeTurn('u3', 'user', PLAN_EXECUTE_PROMPT),
      makeTurn('a3', 'assistant', '已按照计划 v2 开始修改代码并完成测试。'),
    ];

    assert.equal(resolvePlanTurnState(turns, 1), 'superseded');
    assert.equal(resolvePlanTurnState(turns, 3), 'approved');
    assert.equal(resolvePlanTurnState(turns, 5), null);
    assert.equal(findLatestPendingPlanTurnId(turns), null);
  });

  it('后续再发起新一轮 /plan 时，此前已批准执行过的 Plan v2 仍保持 approved', () => {
    const turns = [
      makeTurn('u1', 'user', '【计划模式】第一阶段'),
      makeTurn('a1', 'assistant', '第一阶段计划 v1', { meta: { plan: true } }),
      makeTurn('u2', 'user', PLAN_EXECUTE_PROMPT),
      makeTurn('a2', 'assistant', '第一阶段已完成。'),
      makeTurn('u3', 'user', '【计划模式】第二阶段'),
      makeTurn('a3', 'assistant', '第二阶段计划', { meta: { plan: true } }),
    ];

    assert.equal(resolvePlanTurnState(turns, 1), 'approved');
    assert.equal(resolvePlanTurnState(turns, 5), 'pending');
    assert.equal(findLatestPendingPlanTurnId(turns), 'a3');
  });

  it('isPlanExecutionPromptText 同时兼容新版与旧版执行指令，不误判修改意见', () => {
    assert.equal(isPlanExecutionPromptText(PLAN_EXECUTE_PROMPT), true);
    assert.equal(isPlanExecutionPromptText(`  ${PLAN_LEGACY_EXECUTE_PROMPT}\n`), true);
    assert.equal(isPlanExecutionPromptText('按我的意见调整计划：再想想'), false);
  });
});

describe('Store.approveAndExecutePlan', () => {
  it('先 await setPermission 再触发 send，且仅标记当前计划为 approved、更早未批准计划为 superseded', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const turns = [
      makeTurn('u0', 'user', '【计划模式】前期计划'),
      makeTurn('a0', 'assistant', '已执行计划 0', { meta: { plan: true, planApproved: true } }),
      makeTurn('u1', 'user', '【计划模式】新需求'),
      makeTurn('a1', 'assistant', '计划 v1', { meta: { plan: true } }),
      makeTurn('u2', 'user', '【计划模式】按我的意见调整计划：补充测试'),
      makeTurn('a2', 'assistant', '计划 v2', { meta: { plan: true } }),
    ];

    const store = makePlanStore(turns, async (method, params) => {
      calls.push({ method, params });
      if (method === 'sessions.setPermission') {
        await new Promise((r) => setTimeout(r, 15));
        return {
          session: {
            ...store.getSnapshot().detail!,
            permission: 'bypassPermissions',
            // 模拟服务器回传的 turns 不带前端计划标记，验证 mergePhysicalDetail 不会洗掉标记
            turns: turns.map((t) => ({ ...t, meta: undefined })),
          },
        };
      }
      if (method === 'sessions.send') {
        return { runId: 'run_1' };
      }
      return {};
    });

    const p1 = store.approveAndExecutePlan({
      turnId: 'a2',
      executePrompt: PLAN_EXECUTE_PROMPT,
      restorePermission: 'bypassPermissions',
      sessionId: summary.id,
      recordedPlanTurnIds: { a1: true, a2: true },
    });
    // 并发双击应被单飞锁直接拦截
    const p2 = store.approveAndExecutePlan({
      turnId: 'a2',
      executePrompt: PLAN_EXECUTE_PROMPT,
      restorePermission: 'bypassPermissions',
      sessionId: summary.id,
    });

    const [ok1, ok2] = await Promise.all([p1, p2]);
    assert.equal(
      ok1,
      true,
      `calls=${JSON.stringify(calls)} error=${String(store.getSnapshot().error)}`,
    );
    assert.equal(ok2, false);

    assert.deepEqual(
      calls.map((c) => c.method),
      ['sessions.setPermission', 'sessions.send'],
    );
    assert.deepEqual(calls[0]?.params, {
      sessionId: summary.id,
      preset: 'bypassPermissions',
    });

    const updatedTurns = store.getSnapshot().detail!.turns;
    assert.equal(updatedTurns[1]?.meta?.planApproved, true);
    assert.equal(updatedTurns[1]?.meta?.planSuperseded, undefined);
    assert.equal(updatedTurns[3]?.meta?.planSuperseded, true);
    assert.equal(updatedTurns[3]?.meta?.planApproved, undefined);
    assert.equal(updatedTurns[5]?.meta?.planApproved, true);
    assert.equal(updatedTurns[5]?.meta?.planSuperseded, false);
  });
});

describe('real bridge CLI launcher args', () => {
  it('默认端口为 8787 且开启免参等待模式，同时兼容旧位置参数', () => {
    const empty = parseRealBridgeArgs([], {});
    assert.equal(empty.port, DEFAULT_BRIDGE_PORT);
    assert.equal(empty.port, 8787);
    assert.equal(empty.waitForDsh, true);
    assert.equal(empty.noPair, false);
    assert.equal(empty.baseUrl, undefined);

    const flags = parseRealBridgeArgs(['--port', '8890', '--no-pair', '--no-wait', '--help'], {});
    assert.equal(flags.port, 8890);
    assert.equal(flags.noPair, true);
    assert.equal(flags.waitForDsh, false);
    assert.equal(flags.help, true);

    const legacy = parseRealBridgeArgs(['http://127.0.0.1:8899', 'tok_abc', '8788'], {});
    assert.equal(legacy.baseUrl, 'http://127.0.0.1:8899');
    assert.equal(legacy.token, 'tok_abc');
    assert.equal(legacy.port, 8788);
  });
});
