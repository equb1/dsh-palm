/**
 * 计划回合时间线保序分段 & dsh-Go 从容步骤接棒动效单元测试：
 *  - segmentCompletedTurnBlocks: 普通回合保持单段默认折叠；
 *  - segmentCompletedTurnBlocks: 执行到一半/完成/重开的计划回合严格按 PlanCard 锚点分段（规划过程 → PlanCard → 执行过程），
 *    展开思考时绝不会把 PlanCard 顶到执行工具最底部；
 *  - segmentCompletedTurnBlocks: 多轮修订计划回合逐段保序；
 *  - computeStepRelayTiming: 思考 → 工具 → 下一段思考具备从容错峰延迟与柔和时长；
 *  - 守卫：CardEntrance 源码不再包含易抽搐的离流 position:absolute 测高与 JS heightAnim 撑高。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import type { Approval, Block } from '../app/src/protocol';
import {
  CHAT_MOTION_DURATION,
  computeStepRelayTiming,
} from '../app/src/ui/chat/chatMotionLogic';
import { segmentCompletedTurnBlocks } from '../app/src/ui/chat/turnSegments';

function makePlanApproval(id: string, approved: boolean, kept = false): Approval {
  return {
    id,
    callId: `call_${id}`,
    sessionId: 's_seg_1',
    runId: 'run_1',
    createdAt: 100,
    kind: 'question',
    title: 'Plan Review',
    summary: '实施计划',
    detail: '# 改造计划\n1. 步骤一\n2. 步骤二',
    risk: 'low',
    actions: [],
    questionId: 'plan-review',
    intent: { kind: 'plan-review', approve: 'Approve', callId: `call_${id}` },
    resolution: approved
      ? { decision: 'approve', selected: ['Approve'], by: 'user', at: 200 }
      : kept
        ? { decision: 'reject', custom: 'plan_kept', by: 'user', at: 200 }
        : { decision: 'reject', selected: ['Keep planning'], custom: '补充回滚', by: 'user', at: 200 },
  };
}

describe('segmentCompletedTurnBlocks 计划回合时间线保序分段', () => {
  it('普通回合（无 plan-review）归并为单一 default 过程段，保持原结构不变', () => {
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '先看一下目录结构' },
      { kind: 'tool', id: 'tl1', name: 'read_file', summary: '读 package.json', state: 'done' },
      { kind: 'tool', id: 'tl2', name: 'grep', summary: '搜导出', state: 'done' },
      { kind: 'text', id: 'tx1', text: '分析完成。', done: true },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, false);
    assert.equal(res.segments.length, 1);
    assert.equal(res.segments[0]?.kind, 'process');
    if (res.segments[0]?.kind === 'process') {
      assert.equal(res.segments[0].phase, 'default');
      assert.equal(res.segments[0].stepCount, 3);
      // 2 个相邻 tool 合并为一个 tools group
      assert.equal(res.segments[0].entries.length, 2);
      assert.equal(res.segments[0].entries[1]?.kind, 'tools');
    }
  });

  it('执行到一半重开的计划回合：规划过程在 PlanCard 上方，执行过程在 PlanCard 下方，绝不倒置', () => {
    const approvedPlan = makePlanApproval('p1', true);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th_plan', text: '评估改动影响模块' },
      { kind: 'tool', id: 'tl_read', name: 'read_file', summary: '读 TurnView.tsx', state: 'done' },
      { kind: 'approval', id: 'ap_p1', approvalId: approvedPlan.id, snapshot: approvedPlan },
      { kind: 'thinking', id: 'th_exec', text: '开始按计划修改文件' },
      { kind: 'tool', id: 'tl_edit', name: 'edit_file', summary: '改 chatMotion.tsx', state: 'done' },
      { kind: 'tool', id: 'tl_test', name: 'bash', summary: 'npm run verify', state: 'done' },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.equal(res.segments.length, 3);

    const [seg0, seg1, seg2] = res.segments;
    assert.equal(seg0?.kind, 'process');
    if (seg0?.kind === 'process') {
      assert.equal(seg0.phase, 'planning');
      assert.equal(seg0.label, '规划过程');
      assert.equal(seg0.stepCount, 2);
    }

    assert.equal(seg1?.kind, 'notice');
    if (seg1?.kind === 'notice') {
      assert.equal(seg1.block.kind, 'approval');
      assert.equal(seg1.block.approvalId, approvedPlan.id);
    }

    assert.equal(seg2?.kind, 'process');
    if (seg2?.kind === 'process') {
      assert.equal(seg2.phase, 'execution');
      assert.equal(seg2.label, '执行过程');
      assert.equal(seg2.stepCount, 3);
    }
  });

  it('多轮修订后再批准执行的计划回合：每版计划卡都锚定在各自思考之后，批准后切入执行过程', () => {
    const v1 = makePlanApproval('p1', false, false);
    const v2 = makePlanApproval('p2', true, false);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '初版分析' },
      { kind: 'approval', id: 'ap1', approvalId: v1.id, snapshot: v1 },
      { kind: 'thinking', id: 'th2', text: '补充回滚步骤' },
      { kind: 'approval', id: 'ap2', approvalId: v2.id, snapshot: v2 },
      { kind: 'thinking', id: 'th3', text: '开始落实代码' },
      { kind: 'tool', id: 'tl1', name: 'edit_file', summary: '改文件', state: 'done' },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.deepEqual(
      res.segments.map((s) => (s.kind === 'process' ? `process:${s.phase}` : `notice:${s.block.id}`)),
      ['process:planning', 'notice:ap1', 'process:planning', 'notice:ap2', 'process:execution'],
    );
  });

  it('仅保留未执行的计划回合：只有上方规划过程与 PlanCard，不产生多余执行段', () => {
    const keptPlan = makePlanApproval('p_kept', false, true);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '分析影响范围' },
      { kind: 'approval', id: 'ap1', approvalId: keptPlan.id, snapshot: keptPlan },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.deepEqual(
      res.segments.map((s) => (s.kind === 'process' ? `process:${s.phase}` : 'notice')),
      ['process:planning', 'notice'],
    );
  });
});

describe('dsh-Go 从容步骤接棒节拍 & CardEntrance 防抽搐守卫', () => {
  it('computeStepRelayTiming 对思考↔工具切换给出从容留白延迟与柔和时长', () => {
    const thinkToTool = computeStepRelayTiming('thinking', 'tool');
    assert.ok(thinkToTool.delayMs >= 100, 'thinking → tool 应有呼吸感留白停顿');
    assert.ok(thinkToTool.durationMs >= 260, 'thinking → tool 入场应从容不急促');

    const toolToThink = computeStepRelayTiming('tool', 'thinking');
    assert.ok(toolToThink.delayMs >= 90, 'tool → thinking 应等工具 ✓ 落定再浮现');
    assert.ok(toolToThink.durationMs >= 260);

    const toolToTool = computeStepRelayTiming('tool', 'tool');
    assert.ok(toolToTool.delayMs > 0 && toolToTool.delayMs < thinkToTool.delayMs);

    assert.ok(CHAT_MOTION_DURATION.thinkingDwell >= 220, '思考结束应保留留白缓冲期');
    assert.ok(CHAT_MOTION_DURATION.toolSettle >= 220, '工具完成定格应柔和不闪烁');
  });

  it('CardEntrance 采用纯 GPU 淡入轻浮，不包含易抽搐的离流 heightAnim 测高裁剪', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'app/src/ui/chat/chatMotion.tsx'),
      'utf8',
    );
    const start = src.indexOf('export const CardEntrance =');
    assert.ok(start >= 0);
    const end = src.indexOf('export function AnimatedBannerSlot', start);
    const cardEntranceSrc = src.slice(start, end > start ? end : undefined);
    assert.equal(cardEntranceSrc.includes('heightAnim'), false);
    assert.equal(cardEntranceSrc.includes('measuringHidden'), false);
    assert.equal(cardEntranceSrc.includes('useNativeDriver: true'), true);
  });
});
