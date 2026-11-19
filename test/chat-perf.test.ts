/**
 * 长会话/已有内容会话续聊性能改造回归单测：
 *  - buildChatTimelineMeta 单次 O(N) 计算邻接 userId/text、工具审批标记与 /plan 生命周期（与 resolvePlanTurnState 完全等价）；
 *  - Store.schedulePersistUiCache() 防抖合并高频更新，切后台 onAppBackground() 立即 flushPersistUiCache() 落盘；
 *  - splitStableMarkdown 正确切分已完成段落与末尾流式尾巴。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildChatTimelineMeta } from '../app/src/lib/chatTurnMeta';
import { PLAN_EXECUTE_PROMPT, resolvePlanTurnState } from '../app/src/lib/planMode';
import { splitStableMarkdown } from '../app/src/ui/markdown/split';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store } from '../app/src/state/store';
import type { Capabilities, SessionDetail, Turn } from '../app/src/protocol';

function makeTurn(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  options?: {
    status?: 'done' | 'streaming' | 'stopped' | 'error';
    tool?: boolean;
    meta?: Turn['meta'];
  },
): Turn {
  return {
    id,
    role,
    createdAt: 100,
    status: options?.status ?? 'done',
    blocks: [
      ...(options?.tool
        ? [
            {
              kind: 'tool' as const,
              id: `${id}-tool`,
              callId: `call-${id}`,
              name: 'read_file',
              summary: '读取文件',
              state: 'done' as const,
            },
          ]
        : []),
      { kind: 'text' as const, id: `${id}-text`, text },
    ],
    ...(options?.meta ? { meta: options.meta } : {}),
  };
}

describe('buildChatTimelineMeta O(N) precomputation', () => {
  it('与逐项 resolvePlanTurnState 结果一致，且正确标出邻接 user 与审批/工具标识', () => {
    const turns: Turn[] = [
      makeTurn('u1', 'user', '【计划模式】制定劳动仲裁方案'),
      makeTurn('a1', 'assistant', '计划 v1', { meta: { plan: true } }),
      makeTurn('u2', 'user', '【计划模式】按我的意见调整计划：补充证据清单'),
      makeTurn('a2', 'assistant', '计划 v2', { meta: { plan: true } }),
      makeTurn('u3', 'user', PLAN_EXECUTE_PROMPT),
      makeTurn('a3', 'assistant', '已生成 docs/在职仲裁方案与取舍.docx', { tool: true }),
      makeTurn('u4', 'user', '【计划模式】再补充通知书模板'),
      makeTurn('a4', 'assistant', '计划 v3', { meta: { plan: true } }),
    ];

    const timeline = buildChatTimelineMeta(turns);
    assert.equal(timeline.lastAssistantIndex, 7);
    assert.equal(timeline.latestPendingPlanTurnId, 'a4');

    for (let i = 0; i < turns.length; i += 1) {
      assert.equal(
        timeline.byIndex[i]?.planState ?? null,
        resolvePlanTurnState(turns, i),
        `index=${i} 状态不一致`,
      );
    }

    assert.equal(timeline.byIndex[1]?.previousUserTurnId, 'u1');
    assert.equal(timeline.byIndex[1]?.hasApprovalOrTool, false);
    assert.equal(timeline.byIndex[5]?.previousUserTurnId, 'u3');
    assert.equal(timeline.byIndex[5]?.hasApprovalOrTool, true);
    assert.equal(timeline.byIndex[7]?.previousUserTurnId, 'u4');
  });
});

describe('Store UI cache persistence debouncing', () => {
  it('schedulePersistUiCache 在切后台 onAppBackground 时立即 flush 落盘，且销毁定时不漏数据', async () => {
    const caps: Capabilities = {
      protocol: 1,
      host: { id: 'h1', name: 'test', kind: 'phone', platform: 'test', engineVersion: '0' },
      events: [],
      actions: [],
      presets: [],
      workspaces: [],
      limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
    };
    const detail: SessionDetail = {
      id: 's_perf_1',
      title: '长会话性能测试',
      presetId: 'standard',
      workspaceId: 'ws',
      hostId: 'h1',
      status: 'idle',
      updatedAt: 100,
      unread: 0,
      preview: 'ok',
      turns: [makeTurn('u1', 'user', '你好'), makeTurn('a1', 'assistant', '测试回复')],
      contract: { tools: [], net: 'allow' },
    };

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

    const internals = store as unknown as {
      patch: (next: Record<string, unknown>) => void;
      schedulePersistUiCache: (delayMs?: number) => void;
      uiCachePersistTimer: ReturnType<typeof setTimeout> | null;
      flushPersistUiCache: () => void;
    };
    internals.patch({
      caps,
      sessions: [
        {
          id: detail.id,
          title: detail.title,
          presetId: detail.presetId,
          workspaceId: detail.workspaceId,
          hostId: detail.hostId,
          status: 'idle',
          updatedAt: 100,
          unread: 0,
          preview: 'ok',
        },
      ],
      currentId: detail.id,
      detail,
      engineKind: 'light',
      engine: {
        ...initialEngineState,
        mode: 'light',
        target: 'light',
        link: 'light',
        lightReady: true,
      },
    });

    internals.schedulePersistUiCache(60_000);
    assert.notEqual(internals.uiCachePersistTimer, null);

    await store.onAppBackground();
    assert.equal(internals.uiCachePersistTimer, null);
  });
});

describe('splitStableMarkdown incremental stability', () => {
  it('仅在代码围栏外的空行处切割稳定段，保留前半段稳定内容', () => {
    const first = splitStableMarkdown('# 标题\n\n第一段完整内容\n\n第二段正在流');
    const second = splitStableMarkdown('# 标题\n\n第一段完整内容\n\n第二段正在流式补充完整');
    assert.equal(first.stable, '# 标题\n\n第一段完整内容');
    assert.equal(second.stable, first.stable);
    assert.equal(second.tail, '第二段正在流式补充完整');
  });
});
