import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createWorkspaceMount } from '../app/src/engine/fs/mount';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { ShellRunner } from '../app/src/engine/shell/bash';
import {
  buildWorkspaceMemorySystemBlock,
  compactHistoryWithSummary,
  distillSessionMemoriesToWorkspace,
  parseAutoMemoryJson,
  pruneStaleToolResults,
  shouldTriggerAutoMemoryDistill,
} from '../app/src/engine/light/contextCompaction';
import {
  formatDeepSeekModelDisplayName,
  supportsDeepSeekBuiltinWebTools,
} from '../app/src/engine/light/deepseekCaps';
import { saveMemoryTool } from '../app/src/engine/light/tools';
import type { ChatMessage, StoredSession } from '../app/src/engine/light/types';
import { selectVisionFiles } from '../app/src/engine/light/vision';
import { routeTurn } from '../app/src/state/router';
import { Store } from '../app/src/state/store';
import {
  buildCollapsedUserPreviewText,
  normalizeUserDisplayText,
} from '../app/src/ui/chat/userBubbleCollapse';

const ROOT = join(__dirname, '..');

describe('Item 1: 流式尾部去重（block.delta + block.appended / block.updated + seq）', () => {
  it('block.delta 缓冲未 flush 时收到完整 block.appended 与 run.finished，绝不重复拼接末尾句子', () => {
    const store = new Store();
    const internal = store as unknown as {
      patch: (p: Record<string, unknown>) => void;
      applyEvent: (event: string, data: Record<string, unknown>) => void;
    };
    const sid = 's_dedupe_1';
    internal.patch({
      currentId: sid,
      detail: {
        id: sid,
        title: '测试',
        presetId: 'standard',
        workspaceId: 'ws_light',
        hostId: 'light',
        status: 'running',
        updatedAt: Date.now(),
        unread: 0,
        preview: '',
        turns: [
          {
            id: 't_asst',
            runId: 'r1',
            role: 'assistant',
            status: 'streaming',
            createdAt: 1,
            blocks: [{ kind: 'text', id: 'b_text_1', text: '手里有案子的你，' }],
          },
        ],
      },
    });

    const tail = '和手里没案子的你，谈的是两个价。';
    // 1. 最后 56ms 内的 delta 进了 pendingDelta 尚未 flush
    internal.applyEvent('block.delta', {
      sessionId: sid,
      runId: 'r1',
      turnId: 't_asst',
      blockId: 'b_text_1',
      text: tail,
    });
    // 2. 引擎发权威 block.appended（已含完整正文）
    internal.applyEvent('block.appended', {
      sessionId: sid,
      runId: 'r1',
      turn: {
        id: 't_asst',
        runId: 'r1',
        role: 'assistant',
        status: 'streaming',
        createdAt: 1,
        blocks: [{ kind: 'text', id: 'b_text_1', text: `手里有案子的你，${tail}` }],
      },
    });
    // 3. 引擎发 run.finished 触发 flushDeltas()
    internal.applyEvent('run.finished', {
      sessionId: sid,
      runId: 'r1',
      reason: 'done',
    });

    const finalTurn = store.getSnapshot().detail?.turns[0];
    const finalBlock = finalTurn?.blocks[0];
    assert.equal(finalBlock?.kind, 'text');
    assert.equal(finalBlock?.text, `手里有案子的你，${tail}`);
  });

  it('block.updated 到达后立即清除对应 pendingDelta，run.finished 不二次拼接', () => {
    const store = new Store();
    const internal = store as unknown as {
      patch: (p: Record<string, unknown>) => void;
      applyEvent: (event: string, data: Record<string, unknown>) => void;
    };
    const sid = 's_dedupe_2';
    internal.patch({
      currentId: sid,
      detail: {
        id: sid,
        title: '测试2',
        presetId: 'standard',
        workspaceId: 'ws_light',
        hostId: 'light',
        status: 'running',
        updatedAt: Date.now(),
        unread: 0,
        preview: '',
        turns: [
          {
            id: 't_asst',
            runId: 'r2',
            role: 'assistant',
            status: 'streaming',
            createdAt: 1,
            blocks: [{ kind: 'text', id: 'b_text_2', text: '前半句' }],
          },
        ],
      },
    });

    internal.applyEvent('block.delta', {
      sessionId: sid,
      runId: 'r2',
      turnId: 't_asst',
      blockId: 'b_text_2',
      text: '后半句。',
    });
    internal.applyEvent('block.updated', {
      sessionId: sid,
      runId: 'r2',
      turnId: 't_asst',
      block: { kind: 'text', id: 'b_text_2', text: '前半句后半句。' },
    });
    internal.applyEvent('run.finished', {
      sessionId: sid,
      runId: 'r2',
      reason: 'done',
    });

    const finalBlock = store.getSnapshot().detail?.turns[0]?.blocks[0];
    assert.equal(finalBlock?.kind, 'text');
    assert.equal(finalBlock?.text, '前半句后半句。');
  });
});

describe('Item 2 & 4: 用户消息气泡规范化、折叠去空行与展开宽锁定', () => {
  it('normalizeUserDisplayText 清理 CRLF、零宽字符、行尾空格与多余空行', () => {
    assert.equal(normalizeUserDisplayText('第一行   \r\n第二行\u200B\r\n\r\n\r\n第三行\n\uFEFF'), '第一行\n第二行\n\n第三行');
    assert.equal(normalizeUserDisplayText('  你好世界 \n  '), '你好世界');
  });

  it('buildCollapsedUserPreviewText 在第 4 行为空行时裁掉尾空行', () => {
    const text = '第一行\n第二行\n第三行\n\n第五行\n第六行';
    assert.equal(buildCollapsedUserPreviewText(text), '第一行\n第二行\n第三行');
  });

  it('TurnView 锁定展开动画宽度并开启 Android includeFontPadding: false 与 textBreakStrategy', async () => {
    const src = await readFile(join(ROOT, 'app/src/ui/chat/TurnView.tsx'), 'utf8');
    assert.match(src, /lockedWidthRef/);
    assert.match(src, /includeFontPadding:\s*false/);
    assert.match(src, /textBreakStrategy="simple"/);
  });
});

describe('Item 3, 5, 6, 7, 8: 路由/识图/导航/弹层/着色器回归守卫', () => {
  it('标准高像素 JPEG 照片 (>10MB) 留在轻引擎识图，RAW .dng (>10MB) 按需进本地运行环境', () => {
    const jpegRoute = routeTurn({
      text: '帮我看看这张照片拍的是什么建筑',
      attachments: [{ name: 'IMG_50MP.jpg', mime: 'image/jpeg', bytes: 12 * 1024 * 1024, kind: 'image' }],
    });
    assert.equal(jpegRoute.target, 'light');

    const previewPrompt = routeTurn({
      text: '帮我把这张照片生成预览图看看构图',
      attachments: [{ name: 'photo.png', mime: 'image/png', bytes: 3 * 1024 * 1024, kind: 'image' }],
    });
    assert.notEqual(previewPrompt.target, 'blocked-unsupported');

    const dngRoute = routeTurn({
      text: '帮我裁切调色这张照片',
      attachments: [{ name: 'raw.dng', mime: 'image/x-adobe-dng', bytes: 18 * 1024 * 1024, kind: 'file' }],
    });
    assert.equal(dngRoute.target, 'full');

    const vision = selectVisionFiles(
      [{ name: 'IMG_50MP.jpg', path: '/workspace/uploads/IMG_50MP.jpg', relPath: 'uploads/IMG_50MP.jpg', mime: 'image/jpeg', bytes: 12 * 1024 * 1024 }],
      true,
    );
    assert.equal(vision.accepted.length, 1);
  });

  it('ChatScreen 具备加载更早消息偏移锚定、保留生成文件面板与单模式隐藏常驻胶囊', async () => {
    const chatSrc = await readFile(join(ROOT, 'app/src/ui/ChatScreen.tsx'), 'utf8');
    const filesSrc = await readFile(join(ROOT, 'app/src/ui/GeneratedFilesSheet.tsx'), 'utf8');
    assert.match(chatSrc, /prependAnchorRef/);
    assert.match(chatSrc, /scrollToOffset\(\{\s*offset:\s*targetOffset/);
    assert.match(chatSrc, /suspended=\{state\.htmlPreviewOpen \|\| fileViewerOpen\}/);
    assert.doesNotMatch(filesSrc, /openInAppFileViewer\(\{[\s\S]{0,120}\}\);\s*\n\s*onClose\(\)/);
  });

  it('SettingsScreen 使用 routeStack 并把四个 BottomSheet 置于 ScreenStack 外部', async () => {
    const src = await readFile(join(ROOT, 'app/src/ui/SettingsScreen.tsx'), 'utf8');
    assert.match(src, /const \[routeStack, setRouteStack\]/);
    assert.match(src, /openSettingsSheet\(/);
    assert.match(src, /<\/ScreenStack>\s*\n\s*\{sharedModals\}/);
    assert.match(src, /store\.openTerminal\(true, 'diagnostics'\)/);
  });

  it('SeasideShaderView 修复逆序 smoothstep 并启用硬件层防局部脏区撕裂', async () => {
    const kt = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/ui/SeasideShaderView.kt'),
      'utf8',
    );
    assert.match(kt, /setLayerType\(LAYER_TYPE_HARDWARE, null\)/);
    assert.match(kt, /paint\.shader = null/);
    assert.doesNotMatch(kt, /smoothstep\(0\.38,\s*0\.0/);
    assert.doesNotMatch(kt, /smoothstep\(1\.0,\s*0\.72/);
  });
});

describe('Item 9: 单会话工具精简/滚动摘要 + 自动长期记忆与 save_memory 工具', () => {
  it('pruneStaleToolResults 只精简 4 轮以前的冗长工具输出，保留近期 4 轮原文', () => {
    const bigOut = 'A'.repeat(3000);
    const history: ChatMessage[] = [];
    for (let i = 1; i <= 6; i += 1) {
      history.push({ role: 'user', content: `问题 ${i}` });
      history.push({ role: 'tool', name: 'read_file', tool_call_id: `tc_${i}`, content: bigOut });
      history.push({ role: 'assistant', content: `回答 ${i}` });
    }
    const pruned = pruneStaleToolResults(history);
    // 第 1、2 轮工具输出被精简
    assert.ok((pruned[1]?.content?.length ?? 0) < 1200);
    assert.match(pruned[1]?.content ?? '', /早期输出已自动精简/);
    // 第 3–6 轮（最近 4 轮）工具输出完整保留
    assert.equal(pruned[7]?.content, bigOut);
    assert.equal(pruned[16]?.content, bigOut);
  });

  it('compactHistoryWithSummary 保留最近 6 个完整用户轮次并调用模型生成摘要', async () => {
    const history: ChatMessage[] = [];
    for (let i = 1; i <= 9; i += 1) {
      history.push({ role: 'user', content: `轮次 ${i} 的需求` });
      history.push({ role: 'assistant', content: `轮次 ${i} 的回答` });
    }
    let called = false;
    const res = await compactHistoryWithSummary(history, {
      keepUserTurns: 6,
      model: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-flash' },
      summarize: async () => {
        called = true;
        return '核心目标：测试滚动摘要。已完成轮次 1-3。';
      },
    });
    assert.equal(called, true);
    assert.equal(res.compacted, true);
    assert.equal(res.removed, 6); // 前 3 轮 = 6 条消息
    assert.equal(res.history[0]?.role, 'system');
    assert.match(res.history[0]?.content ?? '', /测试滚动摘要/);
    assert.equal(res.history[1]?.role, 'user');
    assert.equal(res.history[1]?.content, '轮次 4 的需求');
  });

  it('save_memory 工具与会话后自动提炼写入 /workspace/MEMORY.md 并注入 System Prompt', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-mem-auto-'));
    try {
      await mkdir(dir, { recursive: true });
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: dir }) });
      const bash = new ShellRunner({ fs: mount.fs });

      const out1 = await saveMemoryTool.execute(
        { category: 'style', text: '回答尽量精炼，先给结论再给细节' },
        {
          fs: mount.workspace,
          bash,
          permission: 'workspace-write',
          requestApproval: async () => 'approve',
          askUser: async () => ({ id: 'q', selected: [] }),
          signal: new AbortController().signal,
        },
      );
      assert.match(out1, /已保存到个人长期记忆/);

      const dup = await saveMemoryTool.execute(
        { category: 'style', text: '回答尽量精炼，先给结论再给细节' },
        {
          fs: mount.workspace,
          bash,
          permission: 'workspace-write',
          requestApproval: async () => 'approve',
          askUser: async () => ({ id: 'q', selected: [] }),
          signal: new AbortController().signal,
        },
      );
      assert.match(dup, /已存在/);

      const fakeSession = {
        id: 's_mem',
        title: '测试记忆',
        presetId: 'standard',
        workspaceId: 'ws_light',
        createdAt: 1,
        updatedAt: 2,
        pinned: false,
        archived: false,
        permission: 'workspace-write' as const,
        turns: [
          {
            id: 'u1',
            role: 'user' as const,
            status: 'done' as const,
            createdAt: 1,
            blocks: [{ kind: 'text' as const, id: 'b1', text: '记住我目前在开发 Android React Native 应用 dsh-palm' }],
          },
          {
            id: 'a1',
            role: 'assistant' as const,
            status: 'done' as const,
            createdAt: 2,
            blocks: [{ kind: 'text' as const, id: 'b2', text: '好的，我记住了。' }],
          },
        ],
        history: [],
      } satisfies StoredSession;

      assert.equal(shouldTriggerAutoMemoryDistill(fakeSession), true);
      assert.equal(parseAutoMemoryJson('```json\n{"memories":[{"category":"project","text":"正在开发 dsh-palm"}]}\n```').length, 1);

      const added = await distillSessionMemoriesToWorkspace({
        session: fakeSession,
        workspace: mount.workspace,
        model: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-flash' },
        summarize: async () =>
          '{"memories":[{"category":"project","text":"正在开发 Android React Native 应用 dsh-palm"}]}',
      });
      assert.equal(added, 1);

      const sysBlock = await buildWorkspaceMemorySystemBlock(mount.workspace);
      assert.match(sysBlock, /回答尽量精炼/);
      assert.match(sysBlock, /dsh-palm/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Item 10 & 11: DeepSeek V4.1-Flash-1214 展示与方案 A 无损瘦身配置', () => {
  it('官方 deepseek-flash 展示补齐 -1214 后缀，保留未来服务端日期后缀并放宽内置联网工具正则', () => {
    assert.equal(
      formatDeepSeekModelDisplayName('deepseek-flash', 'DeepSeek-V4.1-Flash', 'https://api.deepseek.com/v1'),
      'DeepSeek-V4.1-Flash-1214',
    );
    assert.equal(
      formatDeepSeekModelDisplayName('deepseek-flash', 'DeepSeek-V4.1-Flash-0215', 'https://api.deepseek.com/v1'),
      'DeepSeek-V4.1-Flash-0215',
    );
    assert.equal(
      formatDeepSeekModelDisplayName('gpt-4o', 'GPT-4o', 'https://api.openai.com/v1'),
      'GPT-4o',
    );
    const base = { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-1' };
    assert.equal(supportsDeepSeekBuiltinWebTools({ ...base, model: 'deepseek-flash' }), true);
    assert.equal(supportsDeepSeekBuiltinWebTools({ ...base, model: 'deepseek-flash-1214' }), true);
    assert.equal(supportsDeepSeekBuiltinWebTools({ ...base, model: 'deepseek-v4.1-flash-1214' }), true);
  });

  it('方案 A 瘦身配置：单 arm64-v8a 架构、shrinkResources、zstd 解压器与 JNI ProGuard 规则已就位', async () => {
    const props = await readFile(join(ROOT, 'app/android/gradle.properties'), 'utf8');
    const gradle = await readFile(join(ROOT, 'app/android/app/build.gradle'), 'utf8');
    const proguard = await readFile(join(ROOT, 'app/android/app/proguard-rules.pro'), 'utf8');
    const tar = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/TarExtractor.kt'),
      'utf8',
    );
    assert.match(props, /reactNativeArchitectures=arm64-v8a/);
    assert.match(props, /android\.enableShrinkResourcesInReleaseBuilds=true/);
    assert.match(gradle, /abiFilters 'arm64-v8a'/);
    assert.match(gradle, /zstd-jni/);
    assert.match(proguard, /-keep class com\.github\.luben\.zstd\.\*\* \{ \*; \}/);
    assert.match(tar, /ZstdInputStream/);
  });
});
