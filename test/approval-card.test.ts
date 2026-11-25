/**
 * 验证：approval.requested 事件必须在时间线里插出一个 block，
 * 否则 approvals 里有数据、界面上什么都不画（"一直没有卡片"那个 bug）。
 *
 *   node --import tsx test/approval-card.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Approval, Block, SessionDetail } from '../app/src/protocol';
import { approvalBlockView } from '../app/src/protocol/qa';
import { Store, extractPairCodeFromLogs } from '../app/src/state/store';

function makeStore(): { store: Store; feed: (name: string, data: unknown) => void } {
  const store = new Store();
  // 直接调私有的事件处理器；client 留空，applyEvent 不会用到它
  const feed = (name: string, data: unknown): void => {
    (store as unknown as { applyEvent: (n: string, d: unknown) => void }).applyEvent(name, data);
  };
  const detail: SessionDetail = {
    id: 'session-1',
    title: '测试会话',
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'host',
    status: 'running',
    updatedAt: Date.now(),
    unread: 0,
    preview: '',
    turns: [
      {
        id: 'turn-1',
        role: 'assistant',
        createdAt: Date.now(),
        status: 'streaming',
        blocks: [{ kind: 'text', id: 'b0', text: '我要确认几个信息' }],
      },
    ],
    contract: { tools: [], net: 'allow' },
  };
  (store as unknown as { patch: (n: unknown) => void }).patch({ detail, currentId: 'session-1' });
  return { store, feed };
}

function question(id: string): Approval {
  return {
    id,
    sessionId: 'session-1',
    runId: '',
    createdAt: Date.now(),
    kind: 'question',
    title: '今天先做哪件事',
    summary: '今天想先做哪件事？',
    risk: 'low',
    actions: [],
    options: [{ label: '写代码' }, { label: '瘫着' }],
    questionId: 'q1',
  };
}

test('App 重启后未回答的提问快照仍然画成交互卡', () => {
  const snapshot = question('q-old');
  const block: Extract<Block, { kind: 'approval' }> = {
    kind: 'approval',
    id: 'ap-q-old',
    approvalId: 'q-old',
    snapshot,
  };
  const view = approvalBlockView(block, {});
  assert.equal(view?.mode, 'interactive');
  assert.equal(view?.mode === 'interactive' ? view.approval.id : '', 'q-old');
});

test('approval.requested 会往最后一个 assistant 回合插一个 approval block', () => {
  const { store, feed } = makeStore();
  feed('approval.requested', { approval: question('ev-1') });

  const detail = store.getSnapshot().detail!;
  const blocks = detail.turns.flatMap((t) => t.blocks);
  const card = blocks.find((b) => b.kind === 'approval');
  assert.ok(card, '必须插出 approval block，否则界面上没有卡片');
  assert.equal(card.kind === 'approval' ? card.approvalId : '', 'ev-1');
  assert.ok(store.getSnapshot().approvals['ev-1'], 'approvals 里也要有数据');
});

test('没有 assistant 回合时会新建一个，卡片照样能显示', () => {
  const { store, feed } = makeStore();
  (store as unknown as { patch: (n: unknown) => void }).patch({
    detail: { ...store.getSnapshot().detail!, turns: [] },
  });
  feed('approval.requested', { approval: question('ev-2') });

  const detail = store.getSnapshot().detail!;
  assert.equal(detail.turns.length, 1);
  assert.equal(detail.turns[0]!.blocks[0]!.kind, 'approval');
});

test('同一个审批不会插两次', () => {
  const { store, feed } = makeStore();
  feed('approval.requested', { approval: question('ev-3') });
  feed('approval.requested', { approval: question('ev-3') });
  const detail = store.getSnapshot().detail!;
  const cards = detail.turns.flatMap((t) => t.blocks).filter((b) => b.kind === 'approval');
  assert.equal(cards.length, 1);
});

test('approval.resolved 之后卡片数据被清掉', () => {
  const { store, feed } = makeStore();
  feed('approval.requested', { approval: question('ev-4') });
  feed('approval.resolved', { sessionId: 'session-1', approvalId: 'ev-4' });
  assert.equal(store.getSnapshot().approvals['ev-4'], undefined);
});

test('approval.resolved 之后 snapshot 留在回合里，可画只读问答卡', () => {
  const { store, feed } = makeStore();
  feed('approval.requested', { approval: question('ev-5') });
  feed('approval.resolved', {
    sessionId: 'session-1',
    approvalId: 'ev-5',
    decision: 'approve',
    by: 'user',
    selected: ['写代码'],
  });
  const block = store
    .getSnapshot()
    .detail!.turns.flatMap((turn) => turn.blocks)
    .find((item) => item.kind === 'approval' && item.approvalId === 'ev-5');
  assert.ok(block && block.kind === 'approval');
  assert.deepEqual(block.snapshot?.resolution?.selected, ['写代码']);
  assert.equal(block.snapshot?.resolution?.by, 'user');
  assert.equal(store.getSnapshot().approvals['ev-5'], undefined);
});

test('approval.resolved 缺 decision（旧完整桥）时沿用已有结果，不误判为拒绝', () => {
  const { store, feed } = makeStore();
  feed('approval.requested', { approval: question('ev-6') });
  feed('approval.resolved', {
    sessionId: 'session-1',
    approvalId: 'ev-6',
    decision: 'approve',
    by: 'user',
    selected: ['瘫着'],
  });
  feed('approval.resolved', { sessionId: 'session-1', approvalId: 'ev-6' });
  const block = store
    .getSnapshot()
    .detail!.turns.flatMap((turn) => turn.blocks)
    .find((item) => item.kind === 'approval' && item.approvalId === 'ev-6');
  assert.ok(block && block.kind === 'approval');
  assert.equal(block.snapshot?.resolution?.decision, 'approve');
  assert.deepEqual(block.snapshot?.resolution?.selected, ['瘫着']);
});

test('device.paired 会记住设备密钥（下次不用再输配对码）', async () => {
  const { store, feed } = makeStore();
  feed('device.paired', { key: 'deadbeefdeadbeef' });
  assert.equal(store.getSnapshot().deviceKey, 'deadbeefdeadbeef');

  const { loadDeviceKey, clearDeviceKey } = await import('../app/src/lib/deviceKey');
  assert.equal(await loadDeviceKey(), 'deadbeefdeadbeef');
  await clearDeviceKey();
  assert.equal(await loadDeviceKey(), null);
});

test('extractPairCodeFromLogs 兼容旧格式与 launcher 带冒号格式，并取最后一次配对码', () => {
  assert.equal(extractPairCodeFromLogs(['[bridge]   配对码  123456   首次连要输']), '123456');
  assert.equal(
    extractPairCodeFromLogs(['[bridge]   配对码  : 654321   (首次局域网扫描/手动输入需填写，扫码自动带入)']),
    '654321',
  );
  assert.equal(
    extractPairCodeFromLogs([
      '[bridge]   配对码  : 111111   (首次局域网扫描/手动输入需填写)',
      '[bridge] 退出 code=1',
      '[bridge]   配对码  : 987654   (首次局域网扫描/手动输入需填写)',
    ]),
    '987654',
  );
  assert.equal(extractPairCodeFromLogs(['[bridge]   配对码  : 已关闭鉴权（仅限可信网络/调试）']), '');
});

test('本机完整引擎配对不受远程 deviceKey / 旧 pairCode 阻塞，且优先采用宿主 pairCode', async () => {
  const store = new Store({
    hostAvailable: true,
    hostStatus: async () => ({
      engine: 'ready',
      bridge: 'ready',
      port: 8788,
      error: null,
      since: Date.now(),
      pairCode: '654321',
    }),
  });
  (store as unknown as { patch: (n: unknown) => void }).patch({
    deviceKey: 'remote-pc-key',
    pairCode: '111111',
  });
  const priv = store as unknown as {
    ensurePairCode: () => Promise<string>;
    authEndpoint: (target: string, preferredPairCode?: string) => string;
  };
  const code = await priv.ensurePairCode();
  assert.equal(code, '654321');
  const localUrl = priv.authEndpoint('ws://127.0.0.1:8788/ws', code);
  assert.match(localUrl, /pair=654321/);
  assert.match(localUrl, /key=remote-pc-key/);
});

test('已有后续轮次的历史 ask_user_question 与已落盘答案在杀后台重载后不再可点击', () => {
  const snapshot = question('q-stale');
  const block: Extract<Block, { kind: 'approval' }> = {
    kind: 'approval',
    id: 'ap-q-stale',
    approvalId: 'q-stale',
    snapshot,
  };

  // 最新一轮未作答时仍可点，已有后续对话（isPastTurn: true）时收成只读
  assert.equal(approvalBlockView(block, {}, { isPastTurn: false })?.mode, 'interactive');
  const pastView = approvalBlockView(block, {}, { isPastTurn: true });
  assert.equal(pastView?.mode, 'readonly');

  // 即使服务端历史未持久化 resolution，本地 resolvedApprovalCache 也负责把它合并为只读
  const store = new Store();
  const priv = store as unknown as {
    resolvedApprovalCache: Record<string, { decision: 'approve'; selected?: string[]; by?: string; at?: number }>;
    applyResolvedApprovalsToTurns: (turns: SessionDetail['turns']) => SessionDetail['turns'];
  };
  priv.resolvedApprovalCache['q-stale'] = {
    decision: 'approve',
    selected: ['写代码'],
    by: 'user',
    at: 123456,
  };
  const merged = priv.applyResolvedApprovalsToTurns([
    {
      id: 't1',
      role: 'assistant',
      createdAt: 1000,
      status: 'done',
      blocks: [block],
    },
  ]);
  const mergedBlock = merged[0]!.blocks[0] as Extract<Block, { kind: 'approval' }>;
  assert.equal(approvalBlockView(mergedBlock, {}, { isPastTurn: false })?.mode, 'readonly');
});

test('block.snapshot 已有 resolution 时，即使 approvals map 里残存未决 live 对象也固定渲染为只读且保留 callId 映射', () => {
  const snapshot = {
    ...question('ev-100'),
    callId: 'call-100',
    resolution: {
      decision: 'approve' as const,
      selected: ['方案 A'],
      by: 'user',
      at: 999_999,
    },
  };
  const block: Extract<Block, { kind: 'approval' }> = {
    kind: 'approval',
    id: 'ap-call-100',
    approvalId: 'call-100',
    snapshot,
  };
  const staleLive = question('call-100');
  const view = approvalBlockView(block, { 'call-100': staleLive }, { isPastTurn: false });
  assert.equal(view?.mode, 'readonly');
  if (view?.mode === 'readonly') {
    assert.deepEqual(view.qa.selected, ['方案 A']);
  }

  // Store.markApprovalResolved 通过 eventId 作答后，也会按 callId 绑定缓存并过滤掉 approvals.list 里的旧条目
  const store = new Store();
  const priv = store as unknown as {
    approvals: Record<string, Approval>;
    patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
    markApprovalResolved: (id: string, res: { decision: 'approve'; selected?: string[]; by?: string; at?: number }) => void;
    filterUnresolvedApprovals: (list: Approval[], logicalId?: string, physicalId?: string) => Record<string, Approval>;
    applyResolvedApprovalsToTurns: (turns: SessionDetail['turns']) => SessionDetail['turns'];
  };
  priv.patch({
    approvals: {
      'ev-100': { ...question('ev-100'), callId: 'call-100', sessionId: 's1' },
    },
  });
  priv.markApprovalResolved('ev-100', { decision: 'approve', selected: ['方案 A'], by: 'user', at: 10 });
  const filtered = priv.filterUnresolvedApprovals(
    [
      { ...question('ev-100'), callId: 'call-100', sessionId: 's1' },
      { ...question('call-100'), sessionId: 's1' },
    ],
    undefined,
    's1',
  );
  assert.deepEqual(filtered, {});
  const resolvedTurns = priv.applyResolvedApprovalsToTurns([
    {
      id: 't1',
      role: 'assistant',
      createdAt: 1,
      status: 'done',
      blocks: [
        {
          kind: 'approval',
          id: 'ap-call-100',
          approvalId: 'call-100',
          snapshot: question('call-100'),
        },
      ],
    },
  ]);
  const b = resolvedTurns[0]!.blocks[0] as Extract<Block, { kind: 'approval' }>;
  assert.deepEqual(b.snapshot?.resolution?.selected, ['方案 A']);
});
