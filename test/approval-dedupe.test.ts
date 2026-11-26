import assert from 'node:assert/strict';
import test from 'node:test';

import type { Approval, Turn } from '../app/src/protocol';
import {
  approvalNotifyKeys,
  approvalStableTag,
  dedupeTurnApprovalBlocks,
  isSameApproval,
  upsertApprovalBlockInTurns,
  upsertApprovalMap,
} from '../app/src/state/approvalDedupe';

function makeQuestion(overrides: Partial<Approval>): Approval {
  return {
    id: 'evt-1',
    sessionId: 'sess-1',
    runId: 'run-1',
    createdAt: 1000,
    kind: 'question',
    title: '选择方案',
    summary: '你希望用哪种实现方式？',
    risk: 'low',
    actions: [],
    options: [{ label: '方案 A' }, { label: '方案 B' }],
    questionId: 'q-1',
    ...overrides,
  };
}

test('isSameApproval matches replayed eventId via callId or questionId/summary', () => {
  const first = makeQuestion({ id: 'evt-1', callId: 'call-99' });
  const replayedSameCall = makeQuestion({ id: 'evt-2', callId: 'call-99' });
  const fromSeed = makeQuestion({ id: 'call-99', callId: undefined });
  const replayedNoCall = makeQuestion({ id: 'evt-3', callId: undefined, questionId: 'q-1' });
  const differentQuestion = makeQuestion({
    id: 'evt-4',
    callId: 'call-100',
    questionId: 'q-2',
    summary: '另一个问题？',
  });

  assert.equal(isSameApproval(first, replayedSameCall), true);
  assert.equal(isSameApproval(first, fromSeed), true);
  assert.equal(isSameApproval(first, replayedNoCall), true);
  assert.equal(isSameApproval(first, differentQuestion), false);
});

test('upsertApprovalBlockInTurns and upsertApprovalMap collapse duplicate background questions', () => {
  const first = makeQuestion({ id: 'evt-1', callId: 'call-99' });
  const second = makeQuestion({ id: 'evt-2', callId: 'call-99' });

  const baseTurns: Turn[] = [
    {
      id: 'turn-1',
      role: 'assistant',
      createdAt: 900,
      status: 'streaming',
      blocks: [{ kind: 'text', id: 'b-1', text: '我需要确认一下' }],
    },
  ];

  const afterFirst = upsertApprovalBlockInTurns(baseTurns, first);
  const afterSecond = upsertApprovalBlockInTurns(afterFirst, second);

  const approvalBlocks = afterSecond[0]!.blocks.filter((b) => b.kind === 'approval');
  assert.equal(approvalBlocks.length, 1);
  assert.equal(approvalBlocks[0]!.kind === 'approval' && approvalBlocks[0]!.approvalId, 'evt-2');

  const map1 = upsertApprovalMap({}, first);
  const map2 = upsertApprovalMap(map1, second);
  assert.deepEqual(Object.keys(map2), ['evt-2']);
});

test('approvalNotifyKeys and approvalStableTag deduplicate notification across replayed eventIds', () => {
  const first = makeQuestion({ id: 'evt-1', callId: 'call-99' });
  const second = makeQuestion({ id: 'evt-2', callId: 'call-99' });

  const notified = new Set<string>(approvalNotifyKeys(first));
  const secondKeys = approvalNotifyKeys(second);
  assert.equal(secondKeys.some((k) => notified.has(k)), true);
  assert.equal(approvalStableTag(first), approvalStableTag(second));
});

test('dedupeTurnApprovalBlocks removes duplicate unresolved question cards after recovery', () => {
  const first = makeQuestion({ id: 'call-99', callId: undefined });
  const second = makeQuestion({ id: 'evt-2', callId: 'call-99' });
  const turns: Turn[] = [
    {
      id: 'turn-1',
      role: 'assistant',
      createdAt: 900,
      status: 'streaming',
      blocks: [
        { kind: 'approval', id: 'ap-call-99', approvalId: 'call-99', snapshot: first },
        { kind: 'approval', id: 'ap-evt-2', approvalId: 'evt-2', snapshot: second },
      ],
    },
  ];
  const cleaned = dedupeTurnApprovalBlocks(turns);
  assert.equal(cleaned[0]!.blocks.length, 1);
  assert.equal(
    cleaned[0]!.blocks[0]!.kind === 'approval' && cleaned[0]!.blocks[0]!.approvalId,
    'evt-2',
  );
});
