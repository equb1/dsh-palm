import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { ShellRunner } from '../app/src/engine/shell/bash';
import {
  distillSessionMemoriesToWorkspace,
  isAutoMemoryCollectEnabled,
  MEMORY_AUTO_COLLECT_DISABLED_PATH,
  shouldTriggerAutoMemoryDistill,
} from '../app/src/engine/light/contextCompaction';
import { LightHost } from '../app/src/engine/light/host';
import type { StoredSession } from '../app/src/engine/light/types';
import {
  formatUserTurnPreview,
  parseUserBubbleAttachments,
} from '../app/src/lib/attachments/userBubbleAttachments';
import {
  buildMcpRouterAgentTools,
  formatMcpApprovalDetail,
  summarizeMcpApproval,
} from '../app/src/lib/mcpCore';
import { replacePendingSteerTurn, stripUnconfirmedSteers } from '../app/src/lib/steer';
import { qaViewFromApproval } from '../app/src/protocol/qa';
import { mergeNearbyTurns } from '../app/src/protocol/turns';
import type { Approval, Turn } from '../app/src/protocol';
import { reconcileTurns } from '../app/src/state/turnReconcile';

describe('Item 1: 审批卡摘要精简 + 参数详情折叠', () => {
  it('MCP 写入审批卡不再把长段 mdx 转义 JSON 塞进 summary，而是拆出紧凑摘要 + detail', () => {
    const longMdx = '# 《悲惨世界》：原著与2012年电影对照笔记\n\n> 一句话结论：' + '详细分析内容'.repeat(80);
    const args = {
      title: '《悲惨世界》：原著 vs 2012电影对照笔记',
      mdx: longMdx,
    };

    const summary = summarizeMcpApproval('腾讯文档 TENCENT DOCS', 'create_smartcanvas_by_mdx', args);
    assert.ok(summary.includes('腾讯文档 TENCENT DOCS'));
    assert.ok(summary.includes('create_smartcanvas_by_mdx'));
    assert.ok(summary.includes('《悲惨世界》'));
    assert.ok(!summary.includes('\\n\\n'), 'summary 不应包含原始转义换行 JSON');
    assert.ok(!summary.includes('"mdx"'), 'summary 不应直接倾倒 mdx 字段原文');
    assert.ok(summary.length < 140, `summary 过长: ${summary.length}`);

    const detail = formatMcpApprovalDetail(args);
    assert.ok(detail && detail.includes('"title"'));
    assert.ok(detail.includes('"mdx"'));

    const tools = buildMcpRouterAgentTools([
      {
        id: 'tdocs',
        name: '腾讯文档 TENCENT DOCS',
        url: 'https://docs.qq.com/mcp',
        transport: 'streamable-http',
        enabled: true,
        tools: [{ name: 'create_smartcanvas_by_mdx', description: 'create doc' }],
      },
    ]);
    const writeTool = tools.find((t) => t.name === 'mcp_call_tool');
    assert.ok(writeTool?.describeApproval);
    const desc = writeTool.describeApproval({
      server: '腾讯文档 TENCENT DOCS',
      tool: 'create_smartcanvas_by_mdx',
      arguments: args,
    });
    assert.ok(!desc.summary.includes('"mdx"'));
    assert.ok(desc.detail && desc.detail.includes('"mdx"'));

    const approval: Approval = {
      id: 'ap_1',
      sessionId: 's1',
      runId: 'r1',
      createdAt: 1,
      kind: 'approval',
      title: desc.title,
      command: desc.command,
      risk: desc.risk,
      summary: desc.summary,
      detail: desc.detail,
      actions: ['approve', 'reject'],
      resolution: { decision: 'approve', by: 'user', at: 2 },
    };
    const qa = qaViewFromApproval(approval);
    assert.ok(qa);
    assert.equal(qa.detail, desc.detail);
  });
});

describe('Item 2: 用户气泡上传图片与附件解析（剥离原始 [附件] 路径文本）', () => {
  it('纯多图上传：准确解析图片路径、可读文件名与大小，bodyText 为空', () => {
    const raw = [
      '[附件]',
      '- /workspace/uploads/3c4519219f2cb54b-4115.jpg (image/jpeg, 1.3 MB, 视觉输入)',
      '- /workspace/uploads/5854de80e14ce75-4111.jpg (image/jpeg, 1.5 MB, 视觉输入)',
    ].join('\n');

    const parsed = parseUserBubbleAttachments(raw);
    assert.equal(parsed.attachments.length, 2);
    assert.equal(parsed.bodyText, '');
    assert.equal(parsed.attachments[0]!.relPath, 'uploads/3c4519219f2cb54b-4115.jpg');
    assert.equal(parsed.attachments[0]!.displayName, '4115.jpg');
    assert.equal(parsed.attachments[0]!.isImage, true);
    assert.equal(parsed.attachments[0]!.sizeLabel, '1.3 MB');
    assert.equal(parsed.attachments[1]!.displayName, '4111.jpg');
    assert.equal(formatUserTurnPreview(raw), '[2张图片]');
  });

  it('图片 + 文档 + 正文 + 兼容 /root/work/uploads：正文纯净保留', () => {
    const raw = [
      '[附件]',
      '- /root/work/uploads/abcdef0123456789-photo.png (image/png, 420 KB, 视觉输入)',
      '- /workspace/uploads/report.pdf (application/pdf, 2.1 MB, 已云端解析)',
      '',
      '帮我对比这两份材料里的核心数据',
    ].join('\n');

    const parsed = parseUserBubbleAttachments(raw);
    assert.equal(parsed.attachments.length, 2);
    assert.equal(parsed.attachments[0]!.isImage, true);
    assert.equal(parsed.attachments[0]!.displayName, 'photo.png');
    assert.equal(parsed.attachments[1]!.isImage, false);
    assert.equal(parsed.attachments[1]!.displayName, 'report.pdf');
    assert.equal(parsed.bodyText, '帮我对比这两份材料里的核心数据');
    assert.equal(
      formatUserTurnPreview(raw),
      '[图片] [附件 report.pdf] 帮我对比这两份材料里的核心数据',
    );
  });

  it('无附件普通消息原样保留', () => {
    const parsed = parseUserBubbleAttachments('今天北京天气怎么样？');
    assert.equal(parsed.attachments.length, 0);
    assert.equal(parsed.bodyText, '今天北京天气怎么样？');
  });
});

describe('Item 3: AI 长期记忆每会话自动收集 + 消除 reasoning_effort=off 静默 400', () => {
  it('第 1 轮对话完成即触发自动记忆评估，并通过水位防重复触发', () => {
    const session: StoredSession = {
      id: 's_mem_1',
      title: '测试',
      presetId: 'standard',
      workspaceId: 'ws',
      permission: 'workspace-write',
      pinned: false,
      archived: false,
      createdAt: 1,
      updatedAt: 1,
      history: [],
      turns: [
        {
          id: 'u1',
          role: 'user',
          createdAt: 1,
          status: 'done',
          blocks: [{ kind: 'text', id: 'b1', text: '我在做一款叫 Crabstack 的 Android 应用' }],
        },
        {
          id: 'a1',
          role: 'assistant',
          createdAt: 2,
          status: 'done',
          blocks: [{ kind: 'text', id: 'b2', text: '收到，了解。' }],
        },
      ],
    };

    assert.equal(shouldTriggerAutoMemoryDistill(session), true);
    session.lastMemoryDistillUserCount = 1;
    assert.equal(shouldTriggerAutoMemoryDistill(session), false);
  });

  it('distillSessionMemoriesToWorkspace 剥离 reasoningEffort（绝不传 off）并清洗附件路径', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-v0236-mem-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: dir }) });
      assert.equal(await isAutoMemoryCollectEnabled(mount.workspace), true);
      await mount.workspace.writeFile(MEMORY_AUTO_COLLECT_DISABLED_PATH, '0');
      assert.equal(await isAutoMemoryCollectEnabled(mount.workspace), false);
      await rm(join(dir, '.dsh-memory-auto-off'), { force: true });

      const session: StoredSession = {
        id: 's_mem_2',
        title: '测试',
        presetId: 'standard',
        workspaceId: 'ws',
        permission: 'workspace-write',
        pinned: false,
        archived: false,
        createdAt: 1,
        updatedAt: 1,
        history: [],
        turns: [
          {
            id: 'u1',
            role: 'user',
            createdAt: 1,
            status: 'done',
            blocks: [
              {
                kind: 'text',
                id: 'b1',
                text: '[附件]\n- /workspace/uploads/1234567890abcdef-pic.jpg (image/jpeg, 1.2 MB, 视觉输入)\n\n我平时习惯周报按结论-进展-风险写',
              },
            ],
          },
        ],
      };

      let capturedEffort: string | undefined = 'sentinel';
      let capturedUserPrompt = '';
      const added = await distillSessionMemoriesToWorkspace({
        session,
        workspace: mount.workspace,
        model: {
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
          reasoningEffort: 'low',
        },
        summarize: async (cfg, msgs) => {
          capturedEffort = cfg.reasoningEffort;
          capturedUserPrompt = String(msgs[1]?.content ?? '');
          return '{"memories":[{"category":"style","text":"周报习惯按结论-进展-风险结构输出"}]}';
        },
      });

      assert.equal(capturedEffort, undefined, '不应传递 reasoningEffort=off 给下游接口');
      assert.ok(!capturedUserPrompt.includes('/workspace/uploads/'), '提炼输入应清洗原始附件路径');
      assert.equal(added, 1);
      const md = await mount.workspace.readFile('/MEMORY.md');
      assert.ok(md.includes('周报习惯按结论-进展-风险结构输出'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Item 4: 插话（steer）用户输入不消失且新旧回答独立分段不重合', () => {
  it('LightHost 端到端插话：前段助手回合收口为 stopped，插话用户气泡保留居中，插话新回答生成独立新 Turn', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-v0236-steer-'));
    try {
      const wsDir = join(dir, 'workspace');
      const dataDir = join(dir, 'data');
      await mkdir(wsDir, { recursive: true });
      await mkdir(dataDir, { recursive: true });
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
      const shell = new ShellRunner({ fs: mount.fs });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));

      let streamCall = 0;
      let firstStreamStarted!: () => void;
      const firstStreamReady = new Promise<void>((r) => {
        firstStreamStarted = r;
      });
      const capturedHistories: Array<Array<{ role: string; content: string | null }>> = [];

      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: {
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: 'sk-test',
          model: 'deepseek-chat',
        },
        stream: async (_cfg, req, cbs) => {
          streamCall += 1;
          capturedHistories.push(
            req.messages
              .filter((m) => m.role !== 'system')
              .map((m) => ({ role: m.role, content: m.content })),
          );
          if (streamCall === 1) {
            cbs?.onText?.('先按旧方案执行第一段…');
            firstStreamStarted();
            await new Promise<void>((_resolve, reject) => {
              const onAbort = () => reject(new Error('aborted'));
              if (req.signal?.aborted) onAbort();
              else req.signal?.addEventListener('abort', onAbort, { once: true });
            });
          }
          // 跳过后台自动记忆提炼调用（无 tools 且含提炼提示）
          if (String(req.messages[0]?.content ?? '').includes('个人长期记忆提炼器')) {
            return { text: '{"memories":[]}', thinking: '', toolCalls: [] };
          }
          cbs?.onText?.('好的，已立刻切换为新方案 B 的完整回答。');
          return {
            text: '好的，已立刻切换为新方案 B 的完整回答。',
            thinking: '',
            toolCalls: [],
          };
        },
      });
      await host.ready();

      const created = await host.request('sessions.create', { presetId: 'standard' });
      const sid = created.session.id;

      let finishedResolve!: () => void;
      const finished = new Promise<void>((r) => {
        finishedResolve = r;
      });
      const emittedTurns: Turn[] = [];
      host.onEvent((ev) => {
        if (ev.event === 'block.appended') {
          const t = (ev.data as { turn: Turn }).turn;
          emittedTurns.push(t);
        }
        if (ev.event === 'run.finished') {
          finishedResolve();
        }
      });

      await host.request('sessions.send', { sessionId: sid, text: '帮我做方案 A' });
      await firstStreamReady;
      await host.request('sessions.steer', { sessionId: sid, text: '别做 A 了，直接改做方案 B' });
      await finished;

      const got = await host.request('sessions.get', { sessionId: sid });
      const turns = got.session.turns;

      assert.equal(turns.length, 4, `期望 4 条回合，实际 ${turns.length}`);
      assert.deepEqual(
        turns.map((t) => t.role),
        ['user', 'assistant', 'user', 'assistant'],
      );
      assert.notEqual(turns[1]!.id, turns[3]!.id, '插话前后的两段助手回答必须拥有不同 turn.id');
      assert.equal(turns[1]!.status, 'stopped');
      assert.equal(turns[3]!.status, 'done');

      const textOf = (t: Turn) =>
        t.blocks
          .filter((b): b is Extract<Turn['blocks'][number], { kind: 'text' }> => b.kind === 'text')
          .map((b) => b.text)
          .join('');
      assert.equal(textOf(turns[0]!), '帮我做方案 A');
      assert.equal(textOf(turns[1]!), '先按旧方案执行第一段…');
      assert.equal(textOf(turns[2]!), '别做 A 了，直接改做方案 B');
      assert.equal(textOf(turns[3]!), '好的，已立刻切换为新方案 B 的完整回答。');

      // 验证第二次模型调用拿到的历史顺序严格为 user1 -> assistant(partial) -> user_steer
      const secondHistory = capturedHistories[1]!;
      assert.deepEqual(
        secondHistory.map((m) => m.role),
        ['user', 'assistant', 'user'],
      );
      assert.equal(secondHistory[2]!.content, '别做 A 了，直接改做方案 B');

      // 验证用客户端 mergeNearbyTurns 回放所有事件也不会产生重复 turn.id 或错位
      let clientTurns: Turn[] = [];
      for (const t of emittedTurns) {
        clientTurns = mergeNearbyTurns(clientTurns, t);
      }
      assert.equal(clientTurns.length, 4);
      assert.deepEqual(
        clientTurns.map((t) => t.id),
        turns.map((t) => t.id),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('带附件插话时 replacePendingSteerTurn 精确命中，run.finished 不误删用户插话气泡', () => {
    const optimistic: Turn = {
      id: 'local-steer-1',
      role: 'user',
      createdAt: 10,
      status: 'done',
      blocks: [{ kind: 'text', id: 'local-steer-1:text', text: '看看这张图再改' }],
      meta: { pending: true, steer: true },
    };
    const authoritative: Turn = {
      id: 'u_auth_2',
      role: 'user',
      createdAt: 11,
      status: 'done',
      blocks: [
        {
          kind: 'text',
          id: 'b_auth_2',
          text: '[附件]\n- /workspace/uploads/3c4519219f2cb54b-4115.jpg (image/jpeg, 1.3 MB, 视觉输入)\n\n看看这张图再改',
        },
      ],
    };

    const replaced = replacePendingSteerTurn([optimistic], authoritative);
    assert.equal(replaced.length, 1);
    assert.equal(replaced[0]!.id, 'u_auth_2');
    const afterFinish = stripUnconfirmedSteers(replaced);
    assert.equal(afterFinish.length, 1);
    assert.equal(afterFinish[0]!.id, 'u_auth_2');
  });

  it('reconcileTurns 在同一 runId 拆成两段助手回合时不把第一段复用给第二段', () => {
    const a1: Turn = {
      id: 't_1',
      runId: 'r_same',
      role: 'assistant',
      createdAt: 1,
      status: 'stopped',
      blocks: [{ kind: 'text', id: 'b1', text: '前段' }],
    };
    const u2: Turn = {
      id: 'u_2',
      role: 'user',
      createdAt: 2,
      status: 'done',
      blocks: [{ kind: 'text', id: 'b2', text: '插话' }],
    };
    const a2: Turn = {
      id: 't_2',
      runId: 'r_same',
      role: 'assistant',
      createdAt: 3,
      status: 'done',
      blocks: [{ kind: 'text', id: 'b3', text: '后段' }],
    };

    const out = reconcileTurns([a1, u2], [a1, u2, a2]);
    assert.equal(out.length, 3);
    assert.equal(out[0]!.id, 't_1');
    assert.equal(out[2]!.id, 't_2');
    assert.notEqual(out[0], out[2]);
  });
});
