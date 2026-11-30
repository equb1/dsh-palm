import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Approval, SessionDetail } from '../app/src/protocol';
import { Store } from '../app/src/state/store';
import {
  CHAT_MOTION_DURATION,
  computeMorphDurationMs,
  normalizeEngineProgress,
  shouldTransitionTickerLine,
} from '../app/src/ui/chat/chatMotionLogic';
import { CHUNK_FADE_DURATION_MS } from '../app/src/ui/streaming/reveal';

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

    assert.deepEqual(normalizeEngineProgress(0), { ratio: 0.24, indeterminate: true });
    assert.deepEqual(normalizeEngineProgress(-5), { ratio: 0.24, indeterminate: true });
    assert.deepEqual(normalizeEngineProgress(50), { ratio: 0.5, indeterminate: false });
    assert.deepEqual(normalizeEngineProgress(100), { ratio: 1, indeterminate: false });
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
});
