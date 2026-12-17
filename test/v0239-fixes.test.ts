import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { LightHost } from '../app/src/engine/light/host';
import { LocalEngineClient } from '../app/src/engine/light/localClient';
import type { StreamResult } from '../app/src/engine/light/provider';
import { isReadOnlyBashCommand, toolByName } from '../app/src/engine/light/tools';
import type { ChatMessage } from '../app/src/engine/light/types';
import { normalizeVisionMime, selectVisionFiles, visionPreviewPath } from '../app/src/engine/light/vision';
import { ShellRunner } from '../app/src/engine/shell/bash';
import {
  shouldAutoFollowContentResize,
  shouldDisengageFollowOnScroll,
} from '../app/src/ui/chat/sendMotion';

describe('v0.2.39 修复回归：图片视觉读取、快滑回弹与工作区审批粒度', () => {
  it('1. 视觉读取：支持 >10MB 原图读取、优先读 .vision 轻量预览、MIME 后缀兜底与失败显式提示', async () => {
    assert.equal(normalizeVisionMime('application/octet-stream', 'photo.JPG'), 'image/jpeg');
    assert.equal(normalizeVisionMime('', 'uploads/pic.webp'), 'image/webp');
    assert.equal(normalizeVisionMime('image/*', 'shot.png'), 'image/png');
    assert.equal(normalizeVisionMime('text/plain', 'a.jpg'), undefined);

    assert.equal(visionPreviewPath('/uploads/83d790da-4133.jpg'), '/uploads/.vision/83d790da-4133.jpg.jpg');
    assert.equal(visionPreviewPath('/uploads/.vision/a.jpg'), null);
    assert.equal(visionPreviewPath('/docs/a.jpg'), null);

    const sel = selectVisionFiles(
      [
        {
          path: '/tmp/83d790da-4133.jpg',
          relPath: 'uploads/83d790da-4133.jpg',
          name: '83d790da-4133.jpg',
          mime: 'application/octet-stream',
          bytes: 11 * 1024 * 1024,
        },
      ],
      true,
    );
    assert.equal(sel.accepted.length, 1);

    const root = await mkdtemp(join(tmpdir(), 'dsh-v0239-vision-'));
    try {
      const workspaceRoot = join(root, 'workspace');
      const dataRoot = join(root, 'data');
      await mkdir(join(workspaceRoot, 'uploads', '.vision'), { recursive: true });
      // 11MB 原图（旧版 SandboxFs 10MB 默认上限会抛 EFBIG 并被静默吞掉）
      await writeFile(join(workspaceRoot, 'uploads', 'big-photo.jpg'), Buffer.alloc(11 * 1024 * 1024, 0xaa));
      // 另一张带轻量预览图
      await writeFile(join(workspaceRoot, 'uploads', 'with-preview.jpg'), Buffer.alloc(6 * 1024 * 1024, 0xbb));
      await writeFile(
        join(workspaceRoot, 'uploads', '.vision', 'with-preview.jpg.jpg'),
        Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      );

      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workspaceRoot }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataRoot }));
      const shell = new ShellRunner({ fs: mount.fs });
      const seenMessages: ChatMessage[][] = [];

      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'test', model: 'deepseek-flash' },
        stream: async (_cfg, opts): Promise<StreamResult> => {
          // 忽略后台自动记忆提炼调用，仅记录主对话请求
          const isMainChat = opts.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('[附件]'));
          if (isMainChat) seenMessages.push(opts.messages);
          return { text: '看清了', thinking: '', toolCalls: [] };
        },
      });
      const client = new LocalEngineClient(host);
      await client.connect();
      const { session } = await client.request('sessions.create', { presetId: 'light' });

      // 场景 A：11MB 原图能完整读出并附加 image_url
      const done1 = new Promise<void>((resolve) => {
        const off = host.onEvent((ev) => {
          if (ev.event === 'run.finished') {
            off();
            resolve();
          }
        });
      });
      await client.request('sessions.send', {
        sessionId: session.id,
        text: '看看这道菜',
        files: [
          {
            path: join(workspaceRoot, 'uploads', 'big-photo.jpg'),
            relPath: 'uploads/big-photo.jpg',
            name: 'big-photo.jpg',
            mime: 'image/jpeg',
            bytes: 11 * 1024 * 1024,
          },
        ],
      });
      await done1;
      const userMsg1 = seenMessages[0]?.find((m) => m.role === 'user');
      assert.equal(userMsg1?.images?.length, 1);
      assert.ok(userMsg1?.images?.[0]?.startsWith('data:image/jpeg;base64,'));

      // 场景 B：有 .vision 轻量预览时优先发预览图（极小 data URL）
      const done2 = new Promise<void>((resolve) => {
        const off = host.onEvent((ev) => {
          if (ev.event === 'run.finished') {
            off();
            resolve();
          }
        });
      });
      await client.request('sessions.send', {
        sessionId: session.id,
        text: '再看第二张',
        files: [
          {
            path: join(workspaceRoot, 'uploads', 'with-preview.jpg'),
            relPath: 'uploads/with-preview.jpg',
            name: 'with-preview.jpg',
            mime: 'image/jpeg',
            bytes: 6 * 1024 * 1024,
          },
        ],
      });
      await done2;
      const userMsg2 = seenMessages[1]?.filter((m) => m.role === 'user').at(-1);
      assert.equal(userMsg2?.images?.length, 1);
      assert.equal(userMsg2?.images?.[0], 'data:image/jpeg;base64,/9j/2Q==');

      // 场景 C：文件缺失时不再静默吞错，消息显式附上读取失败提示
      const done3 = new Promise<void>((resolve) => {
        const off = host.onEvent((ev) => {
          if (ev.event === 'run.finished') {
            off();
            resolve();
          }
        });
      });
      await client.request('sessions.send', {
        sessionId: session.id,
        text: '看不存在的图',
        files: [
          {
            path: join(workspaceRoot, 'uploads', 'missing.jpg'),
            relPath: 'uploads/missing.jpg',
            name: 'missing.jpg',
            mime: 'image/jpeg',
            bytes: 1024,
          },
        ],
      });
      await done3;
      const userMsg3 = seenMessages[2]?.filter((m) => m.role === 'user').at(-1);
      assert.equal(userMsg3?.images, undefined);
      assert.match(userMsg3?.content ?? '', /未能附带图像像素/);

      client.close();
      host.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('2. 快速上滑防回弹：惯性滑离底部立刻解除追底，空闲态虚拟化审批卡挂载不拉回底部', () => {
    // 快速甩动：手指已抬起 (userDragging=false)，但非程序滚动期间向上位移且离底 > 24px
    assert.equal(
      shouldDisengageFollowOnScroll({
        now: 1000,
        programmaticUntil: 0,
        userDragging: false,
        distanceFromBottom: 32,
        prevOffsetY: 1200,
        offsetY: 1150,
      }),
      true,
    );
    // 非程序滚动且已离底 > 48px，即使没有 prevOffsetY 递减也解除追底
    assert.equal(
      shouldDisengageFollowOnScroll({
        now: 1000,
        programmaticUntil: 0,
        userDragging: false,
        distanceFromBottom: 180,
        prevOffsetY: 1000,
        offsetY: 1000,
      }),
      true,
    );
    // 程序滚底窗口内不误解除
    assert.equal(
      shouldDisengageFollowOnScroll({
        now: 1000,
        programmaticUntil: 1500,
        userDragging: false,
        distanceFromBottom: 200,
        prevOffsetY: 1200,
        offsetY: 900,
      }),
      false,
    );
    // 对话已结束 (!running) 且用户已翻离底部，审批卡挂载触发 onContentSizeChange 绝不强拉回底部
    assert.equal(
      shouldAutoFollowContentResize({
        running: false,
        following: true,
        distanceFromBottom: 80,
        userDragging: false,
      }),
      false,
    );
    // 对话运行中且处于追底态，允许继续追底
    assert.equal(
      shouldAutoFollowContentResize({
        running: true,
        following: true,
        distanceFromBottom: 80,
        userDragging: false,
      }),
      true,
    );
  });

  it('3. 工作区审批粒度：只读 bash 与工作区写/生成文档自动放行，修改/删除 bash 仍需审批', async () => {
    // 纯只读命令白名单
    assert.equal(isReadOnlyBashCommand('ls -la /workspace'), true);
    assert.equal(isReadOnlyBashCommand('cat notes.md | grep -i todo | head -n 20'), true);
    assert.equal(isReadOnlyBashCommand('find . -name "*.md" | wc -l'), true);
    assert.equal(isReadOnlyBashCommand('sed -n "1,20p" report.txt'), true);
    assert.equal(isReadOnlyBashCommand('pwd && ls uploads'), true);

    // 写改 / 破坏 / 重定向 / 命令替换仍拦截
    assert.equal(isReadOnlyBashCommand('rm -rf out'), false);
    assert.equal(isReadOnlyBashCommand('echo hi > a.txt'), false);
    assert.equal(isReadOnlyBashCommand('mkdir -p out && echo hi > out/a.txt'), false);
    assert.equal(isReadOnlyBashCommand('sed -i "s/a/b/g" file.txt'), false);
    assert.equal(isReadOnlyBashCommand('find . -name "*.tmp" -delete'), false);
    assert.equal(isReadOnlyBashCommand('echo $(rm -f a.txt)'), false);
    assert.equal(isReadOnlyBashCommand('mv a.txt b.txt'), false);

    // 工作区文件写入/生成工具在 workspace-write 下免审
    assert.equal(toolByName('write_file')?.needsApproval, false);
    assert.equal(toolByName('create_docx')?.needsApproval, false);
    assert.equal(toolByName('create_xlsx')?.needsApproval, false);
    assert.equal(toolByName('generate_image')?.needsApproval, false);

    // 端到端验证：只读 bash + write_file 无审批直接完成
    const root = await mkdtemp(join(tmpdir(), 'dsh-v0239-approval-'));
    try {
      const workspaceRoot = join(root, 'workspace');
      const dataRoot = join(root, 'data');
      await mkdir(workspaceRoot, { recursive: true });
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workspaceRoot }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataRoot }));
      const shell = new ShellRunner({ fs: mount.fs });

      let step = 0;
      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { baseURL: 'https://api.deepseek.com/v1', apiKey: 'test', model: 'deepseek-flash' },
        stream: async (): Promise<StreamResult> => {
          step += 1;
          if (step === 1) {
            return {
              text: '',
              thinking: '',
              toolCalls: [
                {
                  id: 'c1',
                  type: 'function',
                  function: { name: 'write_file', arguments: JSON.stringify({ path: 'hello.txt', content: 'world' }) },
                },
                {
                  id: 'c2',
                  type: 'function',
                  function: { name: 'bash', arguments: JSON.stringify({ command: 'cat hello.txt' }) },
                },
              ],
            };
          }
          return { text: '全部免审完成了', thinking: '', toolCalls: [] };
        },
      });
      const client = new LocalEngineClient(host);
      await client.connect();
      const { session } = await client.request('sessions.create', { presetId: 'light' });

      let approvalCount = 0;
      const finished = new Promise<void>((resolve) => {
        const off = host.onEvent((ev) => {
          if (ev.event === 'approval.requested') approvalCount += 1;
          if (ev.event === 'run.finished') {
            off();
            resolve();
          }
        });
      });
      await client.request('sessions.send', { sessionId: session.id, text: '写文件并查看' });
      await finished;
      assert.equal(approvalCount, 0);
      assert.equal(await mount.workspace.readFile('/hello.txt'), 'world');

      client.close();
      host.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
