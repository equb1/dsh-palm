/**
 * 运行中插话（sessions.steer）的完整闭环：
 *  - 乐观 user 回合立即出现，权威 user turn 到达后原位替换，只保留一条；
 *  - steer 失败 → 排队一次，标「已排队」；排队也失败 → 移除乐观回合、只报一次错；
 *  - 两条不同插话按文本匹配，互不吞掉；
 *  - run.finished / stop 清掉没等到权威回合的气泡；
 *  - 插话的新 run 先 started 时，旧 run.finished 不能把界面收成 idle；
 *  - light / full 两条链路。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ConversationLink } from '../app/src/lib/handoff';
import {
  clearQueuedFlags,
  markPendingSteerQueued,
  removePendingSteer,
  replacePendingSteerTurn,
  stripPendingSteers,
  stripUnconfirmedSteers,
  userTurnText,
} from '../app/src/lib/steer';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store, type HandoffDeps } from '../app/src/state/store';
import type {
  Capabilities,
  SessionDetail,
  SessionSummary,
  Turn,
} from '../app/src/protocol';

const LIGHT_ID = 's_light_1';
const FULL_ID = 's_full_1';
const LOGICAL_ID = 'logical_1';

const caps: Capabilities = {
  protocol: 1,
  host: { id: 'test', name: 'test', kind: 'phone', platform: 'test', engineVersion: '0' },
  events: [],
  actions: [],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

function assistantTurn(id = 'a1'): Turn {
  return {
    id,
    runId: 'r1',
    role: 'assistant',
    createdAt: 90,
    status: 'streaming',
    blocks: [{ kind: 'text', id: `${id}:b`, text: '正在写一段很长的回答…' }],
  };
}

function authoritativeUser(id: string, text: string): Turn {
  return {
    id,
    role: 'user',
    createdAt: 100,
    status: 'done',
    blocks: [{ kind: 'text', id: `${id}:b`, text }],
  };
}

function detailFor(id: string, turns: Turn[]): SessionDetail {
  return {
    id,
    title: '插话测试',
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'test',
    status: 'running',
    updatedAt: 90,
    unread: 0,
    preview: '正在写一段很长的回答…',
    turns,
    contract: { tools: [], net: 'allow' },
  };
}

function summaryFor(id: string): SessionSummary {
  return {
    id,
    title: '插话测试',
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'test',
    status: 'running',
    updatedAt: 90,
    unread: 0,
    preview: '正在写一段很长的回答…',
  };
}

type EngineKind = 'light' | 'full';

interface HarnessOptions {
  engine?: EngineKind;
  steerFails?: boolean;
  sendFails?: boolean;
}

interface Calls {
  steer: Array<Record<string, unknown>>;
  send: Array<Record<string, unknown>>;
  stop: number;
}

function makeHarness(options: HarnessOptions = {}) {
  const engine = options.engine ?? 'light';
  const full = engine === 'full';
  const sessionId = full ? LOGICAL_ID : LIGHT_ID;
  const calls: Calls = { steer: [], send: [], stop: 0 };

  let store!: Store;
  const internals = (): {
    patch: (next: Record<string, unknown>) => void;
    applyEvent: (name: string, data: Record<string, unknown>) => void;
    client: unknown;
  } =>
    store as unknown as {
      patch: (next: Record<string, unknown>) => void;
      applyEvent: (name: string, data: Record<string, unknown>) => void;
      client: unknown;
    };

  const link: ConversationLink | null = full
    ? {
        id: LOGICAL_ID,
        lightSessionId: LIGHT_ID,
        fullSessionId: FULL_ID,
        title: '插话测试',
        presetId: 'standard',
        activeSide: 'full',
        status: 'active',
        origin: 'full',
        handoffId: 'h_test',
        seedMarker: '[dsh-handoff:h_test]',
        updatedAt: 1,
      }
    : null;

  const client = {
    request: async (method: string, params?: unknown) => {
      const payload = (params ?? {}) as Record<string, unknown>;
      if (method === 'sessions.steer') {
        calls.steer.push(payload);
        if (options.steerFails) throw new Error('steer 失败');
        return { accepted: true as const };
      }
      if (method === 'sessions.send') {
        calls.send.push(payload);
        if (options.sendFails) throw new Error('排队失败');
        return { accepted: true as const, runId: 'r-next', queued: true };
      }
      if (method === 'sessions.stop') {
        calls.stop += 1;
        return { accepted: true as const };
      }
      throw new Error(`unexpected method ${method}`);
    },
  };

  store = new Store(
    {
      hostAvailable: false,
      hostStatus: async () => null,
      startHost: async () => true,
      stopHost: async () => true,
      deviceConditions: async () => null,
      setRunActive: () => undefined,
      loadLightConfig: async () => null,
      now: () => 1_000,
    },
    {
      switchToFull: async () => false,
      switchToLight: async () => false,
      now: () => 1_000,
    },
  );

  internals().patch({
    caps,
    sessions: [summaryFor(sessionId)],
    currentId: sessionId,
    detail: detailFor(sessionId, [assistantTurn()]),
    engineKind: full ? 'proot' : 'light',
    engine: {
      ...initialEngineState,
      mode: full ? 'full' : 'light',
      target: full ? 'full' : 'light',
      link: full ? 'proot' : 'light',
      lightReady: true,
    },
    links: link ? [link] : [],
    error: null,
    busy: false,
  });
  internals().client = client;

  // 宿主事件用物理 sessionId；让 store 自己走 full → logical 的映射
  const eventSessionId = full ? FULL_ID : LIGHT_ID;
  const emit = (name: string, data: Record<string, unknown>): void => {
    internals().applyEvent(name, { ...data, sessionId: eventSessionId });
  };
  const detail = (): SessionDetail => {
    const current = store.getSnapshot().detail;
    assert.ok(current, 'detail 应该存在');
    return current;
  };
  return { store, calls, emit, detail };
}

function userMessages(detail: SessionDetail): Turn[] {
  return detail.turns.filter((turn) => turn.role === 'user');
}

describe('插话闭环', () => {
  for (const engine of ['light', 'full'] as const) {
    it(`steer 成功：乐观气泡立即出现，权威 user turn 到达后只一条（${engine}）`, async () => {
      const harness = makeHarness({ engine });
      assert.equal(await harness.store.send('插一句：换成表格', { skipRoute: true }), true);
      assert.equal(harness.calls.steer.length, 1);
      assert.equal(harness.calls.send.length, 0);
      assert.equal(harness.calls.steer[0]?.text, '插一句：换成表格');
      assert.equal(harness.calls.steer[0]?.sessionId, engine === 'full' ? FULL_ID : LIGHT_ID);

      const optimistic = harness.detail().turns.at(-1);
      assert.equal(optimistic?.role, 'user');
      assert.equal(optimistic?.meta?.pending, true);
      assert.equal(optimistic?.meta?.steer, true);
      assert.equal(optimistic?.meta?.queued, undefined);
      assert.equal(userTurnText(optimistic!), '插一句：换成表格');

      harness.emit('block.appended', {
        runId: 'r1',
        turn: authoritativeUser('auth-1', '插一句：换成表格'),
      });
      const users = userMessages(harness.detail());
      assert.equal(users.length, 1, '本地乐观回合必须被权威回合替换，而不是追加第二条');
      assert.equal(users[0]?.id, 'auth-1');
      assert.equal(users[0]?.meta?.pending, undefined);
      assert.equal(users[0]?.meta?.steer, undefined);
    });
  }

  it('steer 失败 → send 排队成功：标「已排队」且只发一次', async () => {
    const harness = makeHarness({ steerFails: true });
    assert.equal(await harness.store.send('排队这一句', { skipRoute: true }), true);
    assert.equal(harness.calls.steer.length, 1, 'steer 只尝试一次');
    assert.equal(harness.calls.send.length, 1, '排队只发一次');
    assert.equal(harness.calls.send[0]?.text, '排队这一句');

    const users = userMessages(harness.detail());
    assert.equal(users.length, 1);
    assert.equal(users[0]?.meta?.pending, true);
    assert.equal(users[0]?.meta?.steer, true);
    assert.equal(users[0]?.meta?.queued, true);
    assert.equal(harness.store.getSnapshot().error, null);
  });

  it('steer 失败 + send 也失败：移除乐观气泡，只报一次错，返回 false', async () => {
    const harness = makeHarness({ steerFails: true, sendFails: true });
    assert.equal(await harness.store.send('会失败的一句', { skipRoute: true }), false);
    assert.equal(harness.calls.steer.length, 1);
    assert.equal(harness.calls.send.length, 1);
    assert.equal(userMessages(harness.detail()).length, 0);
    assert.match(harness.store.getSnapshot().error ?? '', /排队失败/);
    assert.equal(harness.store.getSnapshot().busy, false);
  });

  it('两条不同插话按文本匹配，不会互相替换/吞掉', async () => {
    const harness = makeHarness();
    assert.equal(await harness.store.send('第一条插话', { skipRoute: true }), true);
    assert.equal(await harness.store.send('第二条插话', { skipRoute: true }), true);
    assert.equal(harness.calls.steer.length, 2);
    assert.equal(userMessages(harness.detail()).length, 2);

    // 权威回合乱序到达：只替换文本相同的那一条
    harness.emit('block.appended', {
      runId: 'r1',
      turn: authoritativeUser('auth-b', '第二条插话'),
    });
    let users = userMessages(harness.detail());
    assert.equal(users.length, 2);
    assert.deepEqual(users.map(userTurnText), ['第一条插话', '第二条插话']);
    assert.equal(users[0]?.meta?.pending, true, '第一条仍然是本地气泡');
    assert.equal(users[1]?.id, 'auth-b');

    harness.emit('block.appended', {
      runId: 'r1',
      turn: authoritativeUser('auth-a', '第一条插话'),
    });
    users = userMessages(harness.detail());
    assert.equal(users.length, 2);
    assert.deepEqual(users.map((turn) => turn.id), ['auth-a', 'auth-b']);
    assert.deepEqual(users.map(userTurnText), ['第一条插话', '第二条插话']);
  });

  it('run.finished 清掉没等到权威回合的乐观气泡，已确认的保留', async () => {
    const harness = makeHarness();
    assert.equal(await harness.store.send('已确认的插话', { skipRoute: true }), true);
    harness.emit('block.appended', {
      runId: 'r1',
      turn: authoritativeUser('auth-ok', '已确认的插话'),
    });
    assert.equal(await harness.store.send('没确认的插话', { skipRoute: true }), true);
    assert.equal(userMessages(harness.detail()).length, 2);

    harness.emit('run.started', { runId: 'r1' });
    harness.emit('run.finished', { runId: 'r1', reason: 'done' });
    const users = userMessages(harness.detail());
    assert.equal(users.length, 1);
    assert.equal(users[0]?.id, 'auth-ok');
    assert.equal(harness.detail().status, 'idle');
  });

  it('新 run 已 started 时，旧 run.finished 不清插话、不把界面收成 idle', async () => {
    const harness = makeHarness();
    harness.emit('run.started', { runId: 'r1' });
    assert.equal(await harness.store.send('跨轮插话', { skipRoute: true }), true);
    harness.emit('run.started', { runId: 'r2' });
    harness.emit('run.finished', { runId: 'r1', reason: 'done' });

    assert.equal(userMessages(harness.detail()).length, 1);
    assert.equal(userMessages(harness.detail())[0]?.meta?.pending, true);
    assert.equal(harness.detail().status, 'running');
    assert.equal(harness.store.getSnapshot().busy, true);
  });

  it('stop 清掉未确认的乐观气泡', async () => {
    const harness = makeHarness();
    assert.equal(await harness.store.send('停之前插话', { skipRoute: true }), true);
    await harness.store.stop();
    assert.equal(harness.calls.stop, 1);
    assert.equal(userMessages(harness.detail()).length, 0);
  });
});

describe('插话纯函数', () => {
  const pending = (id: string, text: string): Turn => ({
    id,
    role: 'user',
    createdAt: 1,
    status: 'done',
    blocks: [{ kind: 'text', id: `${id}:b`, text }],
    meta: { pending: true, steer: true },
  });

  it('同文本只认本地 pending，历史确认回合不受影响', () => {
    const turns = [
      { ...authoritativeUser('old', '同样的话'), meta: {} },
      pending('p1', '同样的话'),
      assistantTurn('a2'),
      pending('p2', '别的话'),
    ];
    const replaced = replacePendingSteerTurn(turns, authoritativeUser('auth', '同样的话'));
    assert.equal(replaced[1]?.id, 'auth');
    assert.equal(replaced[3]?.id, 'p2');
  });

  it('权威回合已在时间线：只移除乐观气泡，不重复追加', () => {
    const auth = authoritativeUser('auth', '重复的话');
    const turns = [pending('p1', '重复的话'), auth];
    const replaced = replacePendingSteerTurn(turns, auth);
    assert.equal(replaced.length, 1);
    assert.equal(replaced[0]?.id, 'auth');
  });

  it('queued / remove / strip 保持引用不变时返回原数组', () => {
    const turns = [pending('p1', '插话')];
    assert.equal(markPendingSteerQueued(turns, 'missing'), turns);
    const queued = markPendingSteerQueued(turns, 'p1');
    assert.equal(queued[0]?.meta?.queued, true);
    assert.equal(removePendingSteer(turns, 'missing'), turns);
    assert.equal(removePendingSteer(turns, 'p1').length, 0);
    assert.equal(stripPendingSteers([authoritativeUser('auth', '你好')]).length, 1);
    assert.equal(stripPendingSteers(turns).length, 0);
    // run.finished 只清未确认的插话；已排队的下一轮保留
    assert.equal(stripUnconfirmedSteers(turns).length, 0);
    assert.equal(stripUnconfirmedSteers(queued), queued);
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(5);
  }
}

/**
 * 轻出身会话临时在完整侧跑：用于锁住「排队中的下一轮不能自动回轻」的边界。
 */
function makeAutoReturnHarness() {
  const calls = {
    steer: 0,
    send: 0,
    fullGet: 0,
    append: 0,
    switchToLight: 0,
  };
  const pendingText = '排队到下一轮';
  const link: ConversationLink = {
    id: LOGICAL_ID,
    lightSessionId: LIGHT_ID,
    fullSessionId: FULL_ID,
    title: '插话测试',
    presetId: 'standard',
    activeSide: 'full',
    status: 'active',
    origin: 'light',
    lease: { state: 'running', attemptId: 'ar_test', startedAt: 1, runId: 'r1' },
    handoffId: 'h_test',
    seedMarker: '[dsh-handoff:h_test]',
    updatedAt: 1,
  };
  const lightDetail: SessionDetail = {
    ...detailFor(LIGHT_ID, [
      {
        id: 'la1',
        role: 'assistant',
        createdAt: 100,
        status: 'done',
        blocks: [{ kind: 'text', id: 'la1:b', text: '完整引擎答完了' }],
      },
    ]),
    status: 'idle',
  };
  const fullSnapshot: SessionDetail = {
    ...detailFor(FULL_ID, [
      {
        id: 'a1',
        runId: 'r1',
        role: 'assistant',
        createdAt: 90,
        status: 'done',
        blocks: [{ kind: 'text', id: 'a1:b', text: '第一轮回答' }],
      },
      authoritativeUser('auth-queued', pendingText),
      {
        id: 'a2',
        runId: 'r2',
        role: 'assistant',
        createdAt: 110,
        status: 'done',
        blocks: [{ kind: 'text', id: 'a2:b', text: '排队轮回答' }],
      },
    ]),
    status: 'idle',
  };

  let store!: Store;
  const internals = (): {
    patch: (next: Record<string, unknown>) => void;
    applyEvent: (name: string, data: Record<string, unknown>) => void;
    client: unknown;
  } =>
    store as unknown as {
      patch: (next: Record<string, unknown>) => void;
      applyEvent: (name: string, data: Record<string, unknown>) => void;
      client: unknown;
    };
  const patch = (next: Record<string, unknown>): void => internals().patch(next);

  const client = {
    request: async (method: string) => {
      if (method === 'sessions.steer') {
        calls.steer += 1;
        throw new Error('steer 失败');
      }
      if (method === 'sessions.send') {
        calls.send += 1;
        return { accepted: true as const, runId: 'r2', queued: true };
      }
      throw new Error(`unexpected method ${method}`);
    },
  };

  store = new Store(
    {
      hostAvailable: false,
      hostStatus: async () => null,
      startHost: async () => true,
      stopHost: async () => true,
      deviceConditions: async () => null,
      setRunActive: () => undefined,
      loadLightConfig: async () => null,
      now: () => 1_000,
    },
    {
      requestLight: (async (method: string) => {
        if (method !== 'sessions.appendImport') {
          throw new Error(`unexpected light method ${method}`);
        }
        calls.append += 1;
        return {
          session: { ...lightDetail, turns: [...fullSnapshot.turns] },
          appendId: 'append_test',
          appended: true,
          appendedTurns: 1,
          alreadyImported: false,
        };
      }) as unknown as HandoffDeps['requestLight'],
      requestFull: (async (method: string) => {
        if (method !== 'sessions.get') throw new Error(`unexpected full method ${method}`);
        calls.fullGet += 1;
        return { session: fullSnapshot };
      }) as unknown as HandoffDeps['requestFull'],
      switchToFull: async () => false,
      switchToLight: async () => {
        calls.switchToLight += 1;
        patch({
          engine: {
            ...store.getSnapshot().engine,
            mode: 'light',
            target: 'light',
            link: 'light',
          },
        });
        return true;
      },
      now: () => 1_000,
    },
  );

  patch({
    caps,
    sessions: [summaryFor(LOGICAL_ID)],
    currentId: LOGICAL_ID,
    detail: detailFor(LOGICAL_ID, [assistantTurn()]),
    engineKind: 'proot',
    engine: {
      ...initialEngineState,
      mode: 'full',
      target: 'full',
      link: 'proot',
      lightReady: true,
    },
    links: [link],
    error: null,
    busy: false,
  });
  internals().client = client;

  const emit = (name: string, data: Record<string, unknown>): void => {
    internals().applyEvent(name, { sessionId: FULL_ID, ...data });
  };
  const detail = (): SessionDetail => {
    const current = store.getSnapshot().detail;
    assert.ok(current, 'detail 应该存在');
    return current;
  };
  return { store, calls, emit, detail, pendingText };
}

describe('插话与自动回轻的边界', () => {
  it('排队成功后的当前轮 run.finished 不自动回轻；排队轮 run.finished 后才回轻', async () => {
    const harness = makeAutoReturnHarness();
    harness.emit('run.started', { runId: 'r1' });
    assert.equal(await harness.store.send(harness.pendingText, { skipRoute: true }), true);
    assert.equal(harness.calls.steer, 1);
    assert.equal(harness.calls.send, 1, 'steer 失败后只排队一次');
    const queued = userMessages(harness.detail())[0];
    assert.equal(queued?.meta?.queued, true);

    // 当前轮完成：排队消息还在下一轮，不能切回轻引擎
    harness.emit('run.finished', { runId: 'r1', reason: 'done' });
    await sleep(30);
    assert.equal(harness.calls.switchToLight, 0, '排队中的下一轮不能自动回轻');
    assert.equal(harness.calls.fullGet, 0);
    assert.equal(harness.calls.append, 0);
    const linkAfterFirst = harness.store.getSnapshot().links[0];
    assert.equal(linkAfterFirst?.activeSide, 'full');
    assert.equal(linkAfterFirst?.lease?.state, 'running');
    assert.equal(harness.calls.steer, 1);
    assert.equal(harness.calls.send, 1);
    assert.equal(userMessages(harness.detail())[0]?.meta?.queued, true);

    // 下一轮真正开始：权威 user turn 替换排队气泡，再出 assistant 回答
    harness.emit('run.started', { runId: 'r2' });
    harness.emit('block.appended', {
      runId: 'r2',
      turn: authoritativeUser('auth-queued', harness.pendingText),
    });
    harness.emit('block.appended', {
      runId: 'r2',
      turn: {
        id: 'a2',
        runId: 'r2',
        role: 'assistant',
        createdAt: 110,
        status: 'streaming',
        blocks: [{ kind: 'text', id: 'a2:b', text: '排队轮回答' }],
      },
    });
    harness.emit('run.finished', { runId: 'r2', reason: 'done' });

    await waitFor(() => harness.calls.switchToLight === 1, '排队轮结束后自动回轻');
    assert.equal(harness.calls.append, 1);
    assert.equal(harness.calls.fullGet, 1);
    const returned = harness.store.getSnapshot().links[0];
    assert.equal(returned?.activeSide, 'light');
    assert.equal(returned?.lease, undefined);
    assert.equal(userMessages(harness.detail()).length, 1, '最终历史只保留一条用户消息');
  });
});

describe('插话 · run.finished 收口', () => {
  it('同一个 run 被切成多段时，所有 assistant 段一起结束，不留下 streaming 心跳', () => {
    const h = makeHarness();
    h.emit('block.appended', { turn: authoritativeUser('u_steer', '88888') });
    h.emit('block.appended', { turn: assistantTurn('a_after_steer') });
    h.emit('run.finished', { runId: 'r1', reason: 'done' });

    const detail = h.detail();
    const assistants = detail.turns.filter((turn) => turn.role === 'assistant');
    assert.ok(assistants.length >= 2);
    assert.ok(assistants.every((turn) => turn.status !== 'streaming'), '不能留下 streaming');
    assert.equal(detail.status, 'idle');
  });
});

describe('P1-5 · 运行中显式排队（delivery: queue）与权威回合衔接', () => {
  it('delivery=queue 跳过 sessions.steer 直走 sessions.send，且权威 user 回合在下一轮开始前保留已排队标，下一轮 run.started 后清除', async () => {
    const harness = makeHarness({ engine: 'full' });
    harness.emit('run.started', { runId: 'r1' });

    const ok = await harness.store.send('先排队这条消息', {
      skipRoute: true,
      delivery: 'queue',
    });
    assert.equal(ok, true);
    assert.equal(harness.calls.steer.length, 0, '显式排队不应先调 sessions.steer');
    assert.equal(harness.calls.send.length, 1);

    const beforeAuth = userMessages(harness.detail());
    assert.equal(beforeAuth.length, 1);
    assert.equal(beforeAuth[0]?.meta?.queued, true);

    // 本轮结束前（或刚落地时）权威 user turn 到达，仍保留已排队标记
    harness.emit('block.appended', {
      runId: 'r1',
      turn: authoritativeUser('auth-q-1', '先排队这条消息'),
    });
    const afterAuth = userMessages(harness.detail());
    assert.equal(afterAuth.length, 1);
    assert.equal(afterAuth[0]?.id, 'auth-q-1');
    assert.equal(afterAuth[0]?.meta?.queued, true);

    // 排队中的下一轮 r2 开始执行 -> 清除已排队标记
    harness.emit('run.started', { runId: 'r2' });
    const afterStart = userMessages(harness.detail());
    assert.equal(afterStart[0]?.meta?.queued, undefined);

    const cleared = clearQueuedFlags([
      { ...authoritativeUser('x', 'hi'), meta: { queued: true } },
    ]);
    assert.equal(cleared[0]?.meta, undefined);
  });
});
