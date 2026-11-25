/**
 * 轻出身会话的完整租约自动回轻（P0 #2）。
 *
 * 覆盖：
 *  - run.finished → appendImport 回原轻会话 + 切回轻引擎，link.origin/lease/标签正确；
 *  - append / 切回失败 → 保留 pendingReturn，重试复用同一个 appendId，不重复追加；
 *  - 审批/后台任务没完成时不回，等下一个 turn 边界；
 *  - full 出身永不自动回；
 *  - 旧 link（无 origin）推断正确；
 *  - 在途自动回轻被 cancelAutoReturn 取消后不切引擎、不丢 link 状态。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildHandoff,
  conversationOriginOf,
  normalizeConversationLink,
  turnDetailToHistory,
  type ConversationLink,
} from '../app/src/lib/handoff';
import { initialEngineState } from '../app/src/state/engineManager';
import { engineTagForLink } from '../app/src/state/sessionList';
import { Store, type HandoffDeps } from '../app/src/state/store';
import type {
  Approval,
  Capabilities,
  HandoffV1,
  RequestParams,
  SessionDetail,
  SessionSummary,
  Turn,
} from '../app/src/protocol';

const LIGHT_ID = 's_light_1';
const FULL_ID = 's_full_1';

const sourceTurns: Turn[] = [
  {
    id: 'lu1',
    role: 'user',
    createdAt: 1,
    status: 'done',
    blocks: [{ kind: 'text', id: 'lub', text: '帮我看看这个文件' }],
  },
  {
    id: 'la1',
    role: 'assistant',
    createdAt: 2,
    status: 'done',
    blocks: [{ kind: 'text', id: 'lab', text: '轻引擎先看了看' }],
  },
];

const sourceDetail: SessionDetail = {
  id: LIGHT_ID,
  title: '整理报告',
  presetId: 'light',
  workspaceId: 'local',
  hostId: 'light-local',
  status: 'idle',
  updatedAt: 10,
  unread: 0,
  preview: '轻引擎先看了看',
  turns: sourceTurns,
  contract: { tools: [], net: 'allow' },
};

const lightSummary: SessionSummary = {
  id: LIGHT_ID,
  title: '整理报告',
  presetId: 'light',
  workspaceId: 'local',
  hostId: 'light-local',
  status: 'idle',
  updatedAt: 10,
  unread: 0,
  preview: '轻引擎先看了看',
};

const caps: Capabilities = {
  protocol: 1,
  host: { id: 'light-local', name: '轻引擎', kind: 'phone', platform: 'test', engineVersion: '0' },
  events: [],
  actions: [],
  presets: [
    {
      id: 'standard',
      name: '标准',
      glyph: '标',
      tagline: '',
      version: '0',
      builtin: true,
      contract: { tools: [] },
      modelPolicy: {},
    },
    {
      id: 'minimal',
      name: '精简',
      glyph: '简',
      tagline: '',
      version: '0',
      builtin: true,
      contract: { tools: [] },
      modelPolicy: {},
    },
  ],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

function fullTurns(seedMarker: string, answer: string, withAnswer = true): Turn[] {
  const turns: Turn[] = [
    {
      id: 'full-seed',
      role: 'user',
      createdAt: 90,
      status: 'done',
      blocks: [{ kind: 'text', id: 'fsb', text: `${seedMarker}\n交接` }],
    },
  ];
  if (!withAnswer) return turns;
  turns.push(
    {
      id: 'full-user',
      role: 'user',
      createdAt: 91,
      status: 'done',
      blocks: [{ kind: 'text', id: 'fub', text: '帮我跑 python' }],
    },
    {
      id: 'full-a1',
      role: 'assistant',
      createdAt: 92,
      status: 'done',
      blocks: [{ kind: 'text', id: 'fab', text: answer }],
    },
  );
  return turns;
}

function fullDetail(seedMarker: string, answer = '', withAnswer = false): SessionDetail {
  return {
    id: FULL_ID,
    title: '整理报告',
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'proot',
    status: 'idle',
    updatedAt: 100,
    unread: 0,
    preview: answer,
    turns: fullTurns(seedMarker, answer, withAnswer),
    contract: { tools: [], net: 'allow' },
  };
}

interface HarnessOptions {
  appendFailOnce?: boolean;
  switchFailOnce?: boolean;
  deferAppend?: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 800): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(5);
  }
}

function makeHarness(options: HarnessOptions = {}) {
  const calls = {
    create: 0,
    send: 0,
    append: [] as Array<RequestParams['sessions.appendImport']>,
    switchFull: 0,
    switchLight: 0,
  };
  let handoff: HandoffV1 | null = null;
  let currentFullDetail = fullDetail('[dsh-handoff:h_pending]');
  let currentLightDetail: SessionDetail = sourceDetail;
  const importedKeys = new Set<string>();
  let appendAttempts = 0;
  let appendStarted = false;
  let deferRemaining = options.deferAppend ? 1 : 0;
  let releaseAppend: (() => void) | null = null;

  let store!: Store;
  const patch = (next: Record<string, unknown>): void => {
    (store as unknown as { patch: (value: unknown) => void }).patch(next);
  };
  const emit = (name: string, data: Record<string, unknown>): void => {
    (store as unknown as { applyEvent: (event: string, payload: unknown) => void }).applyEvent(name, data);
  };

  const handleAppend = async (
    params: RequestParams['sessions.appendImport'],
  ): Promise<{
    session: SessionDetail;
    appendId: string;
    appended: boolean;
    appendedTurns: number;
    alreadyImported: boolean;
  }> => {
    calls.append.push(params);
    appendStarted = true;
    if (deferRemaining > 0) {
      deferRemaining -= 1;
      await new Promise<void>((resolve) => {
        releaseAppend = resolve;
      });
    }
    if (options.appendFailOnce && appendAttempts === 0) {
      appendAttempts += 1;
      throw new Error('append 失败');
    }
    appendAttempts += 1;
    const key = params.appendId;
    const alreadyImported = importedKeys.has(key);
    // 模拟宿主的命名空间 + 回合 id 去重：幂等重试/重叠批次都不会重复正文
    const existingIds = new Set(currentLightDetail.turns.map((turn) => turn.id));
    const added = (params.turns ?? [])
      .map((turn) => ({ ...turn, id: `imp_${turn.id}` }))
      .filter((turn) => !existingIds.has(turn.id));
    if (added.length > 0 || (params.history?.length ?? 0) > 0) importedKeys.add(key);
    currentLightDetail = {
      ...currentLightDetail,
      updatedAt: 200,
      turns: [...currentLightDetail.turns, ...added],
    };
    return {
      session: currentLightDetail,
      appendId: key,
      appended: added.length > 0 || (params.history?.length ?? 0) > 0,
      appendedTurns: added.length,
      alreadyImported,
    };
  };

  const requestLight = (async (method: string, params: unknown) => {
    switch (method) {
      case 'sessions.handoff':
        handoff = buildHandoff({
          conversationId: LIGHT_ID,
          reason: 'manual_switch',
          presetId: 'light',
          history: turnDetailToHistory(sourceTurns),
          turns: sourceTurns,
          userText: '帮我看看这个文件',
          now: 50,
        });
        return handoff;
      case 'sessions.appendImport':
        return handleAppend(params as RequestParams['sessions.appendImport']);
      case 'sessions.get':
        return { session: currentLightDetail };
      default:
        throw new Error(`unexpected light method ${method}`);
    }
  }) as unknown as HandoffDeps['requestLight'];

  const requestFull = (async (method: string) => {
    switch (method) {
      case 'models.list':
        return {
          models: [
            {
              provider: 'deepseek',
              providerName: 'DeepSeek',
              id: 'deepseek-chat',
              name: 'chat',
            },
          ],
          default: { provider: 'deepseek', model: 'deepseek-chat' },
        };
      case 'sessions.create':
        calls.create += 1;
        return { session: { ...lightSummary, id: FULL_ID, hostId: 'proot', presetId: 'standard' } };
      case 'sessions.rename':
      case 'sessions.setPermission':
      case 'sessions.setModel':
        return { session: currentFullDetail };
      case 'sessions.send':
        calls.send += 1;
        return { accepted: true as const, runId: 'r0' };
      case 'sessions.get':
        return { session: currentFullDetail };
      default:
        throw new Error(`unexpected full method ${method}`);
    }
  }) as unknown as HandoffDeps['requestFull'];

  store = new Store(
    {
      hostAvailable: true,
      hostStatus: async () => null,
      startHost: async () => true,
      stopHost: async () => true,
      deviceConditions: async () => null,
      setRunActive: () => undefined,
      loadLightConfig: async () => null,
      now: () => 1_000,
    },
    {
      requestLight,
      requestFull,
      switchToFull: async () => {
        calls.switchFull += 1;
        patch({
          engine: {
            ...store.getSnapshot().engine,
            mode: 'full',
            target: 'full',
            link: 'proot',
            lightReady: true,
            idleSince: 1,
          },
        });
        return true;
      },
      switchToLight: async () => {
        calls.switchLight += 1;
        if (options.switchFailOnce && calls.switchLight === 1) return false;
        patch({
          engine: {
            ...store.getSnapshot().engine,
            mode: 'light',
            target: 'light',
            link: 'light',
            lightReady: true,
            idleSince: 1,
          },
        });
        return true;
      },
      now: () => 1_000,
    },
  );
  patch({
    conn: 'connected',
    engine: {
      ...initialEngineState,
      mode: 'light',
      target: 'light',
      link: 'light',
      lightReady: true,
      idleSince: 1,
    },
    engineKind: 'light',
    currentId: LIGHT_ID,
    detail: sourceDetail,
    sessions: [lightSummary],
    caps,
  });

  const link = (): ConversationLink => {
    const found = store.getSnapshot().links.find((item) => item.id === LIGHT_ID);
    assert.ok(found, 'link 应该存在');
    return found;
  };
  const setLink = (next: ConversationLink): void => {
    patch({ links: store.getSnapshot().links.map((item) => (item.id === next.id ? next : item)) });
  };
  const begin = async (): Promise<void> => {
    const ok = await store.beginHandoff({
      logicalId: LIGHT_ID,
      reason: 'manual_switch',
      userText: '帮我看看这个文件',
    });
    assert.equal(ok, true);
    assert.ok(handoff);
    currentFullDetail = fullDetail(handoff.seedMarker, '完整引擎跑完了', true);
  };
  const finishRun = async (runId = 'r1'): Promise<void> => {
    emit('run.started', { sessionId: FULL_ID, runId, turnId: '' });
    emit('run.finished', { sessionId: FULL_ID, runId, reason: 'done' });
  };

  return {
    store,
    calls,
    link,
    setLink,
    begin,
    emit,
    finishRun,
    seedMarker: () => handoff?.seedMarker ?? '',
    appendStarted: () => appendStarted,
    importedKeys: () => importedKeys,
    setFullDetail: (next: SessionDetail) => {
      currentFullDetail = next;
    },
    releaseAppend: () => {
      releaseAppend?.();
      releaseAppend = null;
    },
    approval: (runId: string): Approval => ({
      id: 'ap-1',
      sessionId: FULL_ID,
      runId,
      createdAt: 1,
      kind: 'approval',
      title: '执行命令',
      command: 'python a.py',
      risk: 'medium',
      summary: '需要审批',
      actions: ['approve', 'reject'],
    }),
  };
}

describe('auto-return · 轻出身租约', () => {
  it('run.finished 后 append 回原轻会话并切回轻引擎，link/标签正确', async () => {
    const harness = makeHarness();
    await harness.begin();
    const started = harness.link();
    assert.equal(started.origin, 'light');
    assert.equal(started.activeSide, 'full');
    assert.equal(started.lease?.state, 'starting');
    assert.equal(engineTagForLink(started)?.label, '完整·临时');
    assert.equal(engineTagForLink(started)?.temporary, true);

    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    assert.equal(harness.link().lease?.state, 'running');

    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await waitFor(() => harness.link().activeSide === 'light', '回轻完成');

    const link = harness.link();
    assert.equal(link.origin, 'light');
    assert.equal(link.activeSide, 'light');
    assert.equal(link.lease, undefined);
    assert.equal(link.pendingReturn, undefined);
    assert.equal(engineTagForLink(link)?.label, '快速');
    assert.equal(engineTagForLink(link)?.temporary, false);

    assert.equal(harness.calls.append.length, 1);
    const append = harness.calls.append[0]!;
    assert.equal(append.sessionId, LIGHT_ID, '必须追加回原轻会话，不能新建');
    assert.match(append.appendId, /^ap_[0-9a-f]{8}$/);
    assert.equal(append.fullSessionId, FULL_ID);
    assert.equal(append.seedMarker, harness.seedMarker());
    const appendText = JSON.stringify(append.turns);
    assert.equal(appendText.includes(harness.seedMarker()), false, 'seed 用户回合在发出前就被过滤');
    assert.match(appendText, /帮我跑 python/);
    assert.match(appendText, /完整引擎跑完了/);

    assert.equal(harness.calls.switchLight, 1);
    assert.equal(harness.calls.create, 1, '回轻不新建完整会话，也不新建轻会话');

    const snapshot = harness.store.getSnapshot();
    assert.equal(snapshot.currentId, LIGHT_ID, '逻辑 id 不变');
    assert.equal(snapshot.detail?.id, LIGHT_ID);
    assert.equal(snapshot.detail?.turns.some((turn) => turn.id === 'full-seed'), false);
    assert.match(JSON.stringify(snapshot.detail?.turns), /完整引擎跑完了/);
    assert.equal(snapshot.detail?.turns.filter((turn) => JSON.stringify(turn.blocks).includes('帮我跑 python')).length, 1);
    assert.equal(snapshot.busy, false);
  });

  it('append 失败保留 pendingReturn；重试成功且复用同一 appendId（不重复追加）', async () => {
    const harness = makeHarness({ appendFailOnce: true });
    await harness.begin();
    await harness.finishRun();
    await waitFor(() => Boolean(harness.link().pendingReturn), 'pendingReturn 落盘');

    const failed = harness.link();
    assert.equal(failed.activeSide, 'full');
    assert.equal(failed.lease?.state, 'returning');
    assert.equal(failed.pendingReturn?.fullSessionId, FULL_ID);
    assert.match(failed.pendingReturn?.appendId ?? '', /^ap_/);
    assert.match(failed.pendingReturn?.error ?? '', /append 失败/);
    assert.equal(failed.pendingReturn?.attempts, 1);
    assert.equal(engineTagForLink(failed)?.label, '完整·待回快速');
    assert.equal(engineTagForLink(failed)?.pendingReturn, true);
    assert.equal(harness.calls.switchLight, 0, 'append 失败不能切引擎');
    assert.equal(harness.store.getSnapshot().busy, false, 'UI 不能被卡在运行中');

    const appendId = failed.pendingReturn!.appendId;
    const ok = await harness.store.retryPendingReturn(LIGHT_ID);
    assert.equal(ok, true);
    const retried = harness.link();
    assert.equal(retried.activeSide, 'light');
    assert.equal(retried.pendingReturn, undefined);
    assert.equal(retried.lease, undefined);
    assert.equal(harness.calls.append.length, 2);
    assert.equal(harness.calls.append[1]?.appendId, appendId, '重试必须复用同一个幂等键');
    assert.equal(harness.calls.switchLight, 1);
    assert.equal(
      harness.store.getSnapshot().detail?.turns.filter((turn) => JSON.stringify(turn.blocks).includes('完整引擎跑完了')).length,
      1,
      '正文只出现一次',
    );
  });

  it('切回轻引擎失败保留 pendingReturn；重试成功且不重复 append', async () => {
    const harness = makeHarness({ switchFailOnce: true });
    await harness.begin();
    await harness.finishRun();
    await waitFor(() => Boolean(harness.link().pendingReturn), '切换失败落盘');

    const failed = harness.link();
    assert.equal(failed.activeSide, 'full');
    assert.match(failed.pendingReturn?.error ?? '', /快速模式/);
    assert.equal(harness.calls.append.length, 1);

    const ok = await harness.store.retryPendingReturn(LIGHT_ID);
    assert.equal(ok, true);
    assert.equal(harness.calls.append.length, 2);
    assert.equal(
      harness.calls.append[0]?.appendId,
      harness.calls.append[1]?.appendId,
      '重试复用 appendId',
    );
    assert.equal(harness.link().activeSide, 'light');
    assert.equal(
      harness.store.getSnapshot().detail?.turns.filter((turn) => JSON.stringify(turn.blocks).includes('完整引擎跑完了')).length,
      1,
    );
  });

  it('审批没处理完不自动回；处理完下一轮再回', async () => {
    const harness = makeHarness();
    await harness.begin();
    harness.store.getSnapshot();
    (harness.store as unknown as { patch: (value: unknown) => void }).patch({
      approvals: { 'ap-1': harness.approval('r_other') },
    });
    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await sleep(30);
    assert.equal(harness.calls.append.length, 0, '有审批时绝不能回轻');
    assert.equal(harness.link().activeSide, 'full');
    assert.equal(harness.link().lease?.state, 'waiting_approval');

    (harness.store as unknown as { patch: (value: unknown) => void }).patch({ approvals: {} });
    await harness.finishRun('r2');
    await waitFor(() => harness.link().activeSide === 'light', '审批处理完后回轻');
    assert.equal(harness.calls.append.length, 1);
    assert.equal(harness.calls.switchLight, 1);
  });

  it('stopped / error 不自动回', async () => {
    const harness = makeHarness();
    await harness.begin();
    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'stopped' });
    await sleep(20);
    assert.equal(harness.calls.append.length, 0);
    assert.equal(harness.link().activeSide, 'full');

    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r2', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r2', reason: 'error', error: '模型 401' });
    await sleep(20);
    assert.equal(harness.calls.append.length, 0);
    assert.equal(harness.link().activeSide, 'full');
  });

  it('full 出身永不自动回，也不进入租约', async () => {
    const harness = makeHarness();
    await harness.begin();
    const current = harness.link();
    const fullOrigin: ConversationLink = { ...current, origin: 'full' };
    delete fullOrigin.lease;
    harness.setLink(fullOrigin);
    assert.equal(engineTagForLink(fullOrigin)?.label, '完整');
    assert.equal(engineTagForLink(fullOrigin)?.temporary, false);

    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    assert.equal(harness.link().lease, undefined, 'full 出身没有租约');
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await sleep(30);
    assert.equal(harness.calls.append.length, 0);
    assert.equal(harness.calls.switchLight, 0);
    assert.equal(harness.link().activeSide, 'full');
    assert.equal(harness.link().pendingReturn, undefined);
  });

  it('旧 link 没有 origin：按 handoffDirection 推断轻出身并自动回轻', async () => {
    const harness = makeHarness();
    await harness.begin();
    const legacy: ConversationLink = {
      ...harness.link(),
      handoffDirection: 'light_to_full',
    };
    delete legacy.origin;
    delete legacy.lease;
    harness.setLink(legacy);
    assert.equal(conversationOriginOf(legacy), 'light');
    assert.equal(engineTagForLink(legacy)?.label, '完整·临时');

    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await waitFor(() => harness.link().activeSide === 'light', '旧 link 也能回轻');
    assert.equal(harness.link().origin, 'light', '推断结果写回 link');
    assert.equal(harness.calls.append.length, 1);
  });

  it('已经切回轻引擎但 link 没收口：启动时重试先核实 append 落过再收口', async () => {
    const harness = makeHarness();
    await harness.begin();
    const pending = {
      fullSessionId: FULL_ID,
      appendId: 'ap_known',
      attempts: 1,
      at: 1,
      error: '切回快速模式没有成功',
    };
    harness.setLink({ ...harness.link(), pendingReturn: pending });
    (harness.store as unknown as { patch: (value: unknown) => void }).patch({
      engine: { ...harness.store.getSnapshot().engine, mode: 'light', target: 'light', link: 'light' },
      engineKind: 'light',
    });

    // append 其实已经落过（模拟进程被杀在收口之前）
    harness.importedKeys().add(pending.appendId);
    const ok = await harness.store.retryPendingReturn(LIGHT_ID);
    assert.equal(ok, true);
    assert.equal(harness.link().activeSide, 'light');
    assert.equal(harness.link().pendingReturn, undefined);
    assert.equal(harness.calls.switchLight, 0, '已经在轻引擎，不需要再切');

    // 没落过就不要假装回轻成功：保留 pendingReturn，提示切回完整模式重试
    const harness2 = makeHarness();
    await harness2.begin();
    harness2.setLink({ ...harness2.link(), pendingReturn: pending });
    (harness2.store as unknown as { patch: (value: unknown) => void }).patch({
      engine: { ...harness2.store.getSnapshot().engine, mode: 'light', target: 'light', link: 'light' },
      engineKind: 'light',
    });
    const notYet = await harness2.store.retryPendingReturn(LIGHT_ID);
    assert.equal(notYet, false);
    assert.equal(harness2.link().activeSide, 'full');
    assert.equal(harness2.link().pendingReturn?.appendId, pending.appendId);
    assert.match(harness2.store.getSnapshot().error ?? '', /完整模式/);
  });

  it('回轻在途又来一轮：取消旧 attempt，等锁释放后把两轮都补回去', async () => {
    const harness = makeHarness({ deferAppend: true });
    await harness.begin();
    harness.setFullDetail(fullDetail(harness.seedMarker(), '第一轮回答', true));
    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await waitFor(() => harness.appendStarted(), '第一枪 append 已发出');

    // 第一枪还挂着 append 时又跑完一轮：新 run.started 作废旧 attempt，
    // 新 run.finished 只记成 deferred，等锁释放后再回。
    const secondRound = fullDetail(harness.seedMarker(), '第一轮回答', true);
    secondRound.turns = [
      ...secondRound.turns,
      {
        id: 'full-a2',
        role: 'assistant',
        createdAt: 93,
        status: 'done',
        blocks: [{ kind: 'text', id: 'fab2', text: '第二轮回答' }],
      },
    ];
    harness.setFullDetail(secondRound);
    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r2', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r2', reason: 'done' });

    harness.releaseAppend();
    await waitFor(() => harness.link().activeSide === 'light', '延迟的那一轮也能回轻');
    assert.equal(harness.calls.append.length, 2);
    assert.notEqual(harness.calls.append[0]?.appendId, harness.calls.append[1]?.appendId);
    const text = JSON.stringify(harness.store.getSnapshot().detail?.turns);
    assert.match(text, /第一轮回答/);
    assert.match(text, /第二轮回答/);
    assert.equal(harness.calls.switchLight, 1);
    assert.equal(harness.link().pendingReturn, undefined);
  });

  it('在途自动回轻可取消：append 完成也不切引擎，不产生 pendingReturn', async () => {
    const harness = makeHarness({ deferAppend: true });
    await harness.begin();
    harness.emit('run.started', { sessionId: FULL_ID, runId: 'r1', turnId: '' });
    harness.emit('run.finished', { sessionId: FULL_ID, runId: 'r1', reason: 'done' });
    await waitFor(() => harness.appendStarted(), 'append 已发出');
    harness.store.cancelAutoReturn(LIGHT_ID);
    harness.releaseAppend();
    await sleep(30);

    assert.equal(harness.calls.switchLight, 0, '取消后不能切引擎');
    assert.equal(harness.link().activeSide, 'full');
    assert.equal(harness.link().pendingReturn, undefined);
    assert.equal(harness.link().lease?.state, 'running', '租约退回 running，等下一次回合边界');
  });
});

describe('auto-return · 出身/租约纯函数', () => {
  const base: ConversationLink = {
    id: 's1',
    lightSessionId: 's1',
    fullSessionId: 'f1',
    title: 't',
    presetId: 'light',
    activeSide: 'full',
    status: 'active',
    handoffId: 'h_1',
    seedMarker: '[dsh-handoff:h_1]',
    updatedAt: 1,
  };

  it('旧 link：light_to_full → light；full_to_light → full；无方向按 lightSessionId', () => {
    assert.equal(conversationOriginOf({ handoffDirection: 'light_to_full', lightSessionId: 's1' }), 'light');
    assert.equal(conversationOriginOf({ handoffDirection: 'full_to_light', lightSessionId: 's1' }), 'full');
    assert.equal(conversationOriginOf({ lightSessionId: 's1' }), 'light');
    assert.equal(conversationOriginOf({}), 'full');
    assert.equal(conversationOriginOf(undefined), 'light');
    // 显式 origin 优先于方向推断
    assert.equal(conversationOriginOf({ origin: 'full', handoffDirection: 'light_to_full' }), 'full');
  });

  it('normalizeConversationLink：补 origin、丢掉坏 lease/pendingReturn，full 出身清租约', () => {
    const legacy = normalizeConversationLink({ ...base, handoffDirection: 'light_to_full' });
    assert.equal(legacy.origin, 'light');
    assert.equal(legacy.lease, undefined);

    const broken = normalizeConversationLink({
      ...base,
      lease: { state: 'nope', attemptId: '', startedAt: 0 } as never,
      pendingReturn: { fullSessionId: '' } as never,
    });
    assert.equal(broken.lease, undefined);
    assert.equal(broken.pendingReturn, undefined);

    const valid = normalizeConversationLink({
      ...base,
      lease: { state: 'returning', attemptId: 'ar_1', startedAt: 5 },
      pendingReturn: { fullSessionId: 'f1', appendId: 'ap_1', attempts: 2, at: 9, error: 'x' },
    });
    assert.deepEqual(valid.lease, { state: 'returning', attemptId: 'ar_1', startedAt: 5 });
    assert.equal(valid.pendingReturn?.appendId, 'ap_1');

    const full = normalizeConversationLink({
      ...base,
      origin: 'full',
      lease: { state: 'running', attemptId: 'ar_1', startedAt: 5 },
    });
    assert.equal(full.origin, 'full');
    assert.equal(full.lease, undefined);
  });

  it('engineTagForLink：快速 / 完整·临时 / 完整·待回快速 / 完整出身', () => {
    assert.equal(engineTagForLink(undefined), null);
    assert.equal(engineTagForLink({ ...base, activeSide: 'light' })?.label, '快速');
    assert.equal(engineTagForLink(base)?.label, '完整·临时');
    assert.equal(engineTagForLink(base)?.temporary, true);
    const pending = engineTagForLink({
      ...base,
      pendingReturn: { fullSessionId: 'f1', appendId: 'ap_1', attempts: 1, at: 1 },
    });
    assert.equal(pending?.label, '完整·待回快速');
    assert.equal(pending?.pendingReturn, true);
    assert.equal(engineTagForLink({ ...base, origin: 'full' })?.label, '完整');
    assert.equal(engineTagForLink({ ...base, origin: 'full' })?.temporary, false);
  });
});
