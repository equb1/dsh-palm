import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Approval, SessionDetail } from '../app/src/protocol';
import { Store } from '../app/src/state/store';
import {
  CHAT_MOTION_DURATION,
  computeCardEntranceDurationMs,
  computeMorphDurationMs,
  normalizeEngineProgress,
  shouldTransitionTickerLine,
} from '../app/src/ui/chat/chatMotionLogic';
import {
  computeSendScrollPlan,
  shouldUpdateJumpIndicator,
} from '../app/src/ui/chat/sendMotion';
import {
  fluidTickerText,
  THINKING_FLUID_CUT_STEP,
  THINKING_LIVE_SOFT_MAX_CHARS,
} from '../app/src/ui/chat/thinkingTickerLogic';
import {
  CHUNK_FADE_DURATION_MS,
  safeMarkdownRevealIndex,
  stepVelocityReveal,
} from '../app/src/ui/streaming/reveal';

describe('会话详情页统一交互动效（Antigravity / Codex 对齐）', () => {
  it('shouldTransitionTickerLine：同行增量追加不触发切行动画，换句或切换思路行才触发垂直滑移', () => {
    assert.equal(shouldTransitionTickerLine('', '正在读取配置'), false);
    assert.equal(shouldTransitionTickerLine('正在读取配置', ''), false);
    assert.equal(shouldTransitionTickerLine('正在分析文件', '正在分析文件结构与依赖'), false);
    assert.equal(shouldTransitionTickerLine('正在分析文件结构与依赖', '正在分析文件结构'), false);
    // 截断或尾部标点微调（前 10 字一致）视为同行续写
    assert.equal(
      shouldTransitionTickerLine('检查 app/src/ui/ChatScreen.tsx 的', '检查 app/src/ui/ChatScreen.tsx 的布局'),
      false,
    );
    // 明显切入下一行思路 -> 触发 180ms 垂直轻滑
    assert.equal(
      shouldTransitionTickerLine('先排查审批卡 key 卸载问题', '接下来合并 store 的连续两次 patch'),
      true,
    );
  });

  it('computeMorphDurationMs 与 normalizeEngineProgress 落在平滑安全区间且时长常量统一', () => {
    assert.equal(CHUNK_FADE_DURATION_MS, CHAT_MOTION_DURATION.streamFade);
    const small = computeMorphDurationMs(180, 150);
    const large = computeMorphDurationMs(420, 110);
    assert.ok(small >= 180 && large <= 260);
    assert.ok(large > small);

    const smallCard = computeCardEntranceDurationMs(90);
    const tallCard = computeCardEntranceDurationMs(420);
    assert.ok(smallCard >= 220 && tallCard <= 300);
    assert.ok(tallCard > smallCard);

    assert.deepEqual(normalizeEngineProgress(0), { ratio: 0.24, indeterminate: true });
    assert.deepEqual(normalizeEngineProgress(-5), { ratio: 0.24, indeterminate: true });
    assert.deepEqual(normalizeEngineProgress(50), { ratio: 0.5, indeterminate: false });
    assert.deepEqual(normalizeEngineProgress(100), { ratio: 1, indeterminate: false });
  });

  it('computeSendScrollPlan 与 shouldUpdateJumpIndicator：远距先无感跃迁再单次滑落，程序滚底期不闪回回底按钮', () => {
    const near = computeSendScrollPlan({
      distance: 420,
      viewportHeight: 700,
      contentHeight: 2400,
    });
    assert.equal(near.shouldPreJump, false);
    assert.equal(near.preJumpOffset, null);
    assert.equal(near.finalOffset, 1700);

    const far = computeSendScrollPlan({
      distance: 3200,
      viewportHeight: 700,
      contentHeight: 6000,
    });
    assert.equal(far.shouldPreJump, true);
    assert.equal(far.finalOffset, 5300);
    assert.ok(far.preJumpOffset !== null && far.preJumpOffset > 4500 && far.preJumpOffset < 5300);

    // 程序滚底期内抑制 showJump 闪回 true，防止触发整页重渲染
    assert.equal(shouldUpdateJumpIndicator(true, 1000, 1500), false);
    assert.equal(shouldUpdateJumpIndicator(false, 1000, 1500), true);
    assert.equal(shouldUpdateJumpIndicator(true, 1600, 1500), true);
  });

  it('同意审批合并为单次原子 patch，且服务端 approval.resolved 回执幂等跳过零额外重渲染', async () => {
    const store = new Store();
    const approval: Approval = {
      id: 'ap-flash-1',
      callId: 'call-flash-1',
      sessionId: 'sess-1',
      runId: 'run-1',
      createdAt: 1_700_000_000_000,
      kind: 'approval',
      title: '执行命令',
      summary: 'npm test',
      command: 'npm test',
      risk: 'medium',
      actions: ['approve', 'reject'],
    };
    const detail: SessionDetail = {
      id: 'sess-1',
      title: '审批无闪屏测试',
      presetId: 'standard',
      workspaceId: 'ws',
      hostId: 'host',
      status: 'waiting_approval',
      updatedAt: 1_700_000_000_000,
      unread: 0,
      preview: '',
      contract: { tools: [], net: 'allow' },
      turns: [
        {
          id: 't-1',
          role: 'assistant',
          status: 'streaming',
          createdAt: 1_700_000_000_000,
          blocks: [
            {
              id: 'b-ap-1',
              kind: 'approval',
              approvalId: approval.id,
              snapshot: approval,
            },
          ],
        },
      ],
    };

    const internal = store as unknown as {
      client: {
        request: (method: string, params: unknown) => Promise<unknown>;
      };
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
      applyEvent: (name: string, data: Record<string, unknown>) => void;
    };

    internal.client = {
      request: async () => ({ ok: true }),
    };
    internal.patch({
      currentId: detail.id,
      engineKind: 'light',
      detail,
      approvals: { [approval.id]: approval },
      busy: true,
    });

    let patchCount = 0;
    const unsub = store.subscribe(() => {
      patchCount += 1;
    });

    await store.resolveApproval(approval.id, 'approve');
    assert.equal(patchCount, 1, 'resolveApproval 应合并为单次原子 patch');

    const afterLocal = store.getSnapshot();
    assert.equal(afterLocal.approvals[approval.id], undefined);
    assert.equal(afterLocal.detail?.status, 'running');
    const block = afterLocal.detail?.turns[0]?.blocks[0];
    assert.equal(block?.kind, 'approval');
    if (block?.kind === 'approval') {
      assert.equal(block.snapshot?.resolution?.decision, 'approve');
    }

    // 紧随其后服务端推送 approval.resolved，应幂等跳过不再触发二次渲染
    internal.applyEvent('approval.resolved', {
      approvalId: approval.id,
      decision: 'approve',
      by: 'user',
      at: Date.now(),
    });
    assert.equal(patchCount, 1, '重复的 approval.resolved 回执不应触发额外重渲染');
    unsub();
  });

  it('stepVelocityReveal 对突发大块正文平稳节拍释放，绝不 1 帧砸出全文，并支持 Markdown 边界防闪', () => {
    const burst = '这是一段突发到达的较长正文回复。'.repeat(25); // ~400 字
    let state = { cursor: 0, velocity: 0 };
    const cursors: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      state = stepVelocityReveal(state, burst.length, 16, {
        lagSec: 0.30,
        minRate: 48,
        maxRate: 460,
        sourceText: burst,
      });
      cursors.push(state.cursor);
    }
    // 首帧亚字符平滑起步且远未在 1 帧内全吐，6 帧内持续柔和递增
    assert.ok(cursors[0]! > 0 && cursors[0]! < 20, `首帧释放异常: ${cursors[0]}`);
    assert.ok(Math.floor(cursors[5]!) > 0 && cursors[5]! > cursors[0]! && cursors[5]! < burst.length);
    // 避开孤立半截 Markdown 标记
    const mdText = 'hello **world**';
    assert.equal(safeMarkdownRevealIndex(mdText, 7, 0), 6);
  });

  it('长思考 fluidTickerText 保持 O(1) 有界窗口，20000 字长思考不膨胀重排', () => {
    const longThinking = Array.from({ length: 800 }, (_, i) => `第 ${i + 1} 步分析模块依赖与边界条件`).join('\n');
    assert.ok(longThinking.length > 14000);
    const windowed = fluidTickerText(longThinking, THINKING_LIVE_SOFT_MAX_CHARS);
    assert.ok(
      windowed.length <= THINKING_LIVE_SOFT_MAX_CHARS + THINKING_FLUID_CUT_STEP,
      `窗口超限: ${windowed.length}`,
    );
    assert.ok(windowed.includes('第 800 步'));
  });
});
