import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import { LocalEngineClient } from '../app/src/engine/light/localClient';
import { Store } from '../app/src/state/store';
import { resolveComposerFocusTransition } from '../app/src/ui/composerFocusLogic';

const ROOT = join(__dirname, '..');

describe('resolveComposerFocusTransition', () => {
  it('挂载时若已带非零 focusSignal（与基线相同），绝不自动弹出键盘', () => {
    assert.deepEqual(resolveComposerFocusTransition(1, 1, true), {
      nextLastSignal: 1,
      shouldFocus: false,
    });
    assert.deepEqual(resolveComposerFocusTransition(3, 3, true), {
      nextLastSignal: 3,
      shouldFocus: false,
    });
  });

  it('页面处于非激活态时递增不触发聚焦，并同步推进基线防止返回后补弹', () => {
    const hidden = resolveComposerFocusTransition(0, 1, false);
    assert.deepEqual(hidden, { nextLastSignal: 1, shouldFocus: false });

    const resumed = resolveComposerFocusTransition(hidden.nextLastSignal, 1, true);
    assert.deepEqual(resumed, { nextLastSignal: 1, shouldFocus: false });
  });

  it('仅在激活态收到新的正向递增信号时才触发聚焦', () => {
    assert.deepEqual(resolveComposerFocusTransition(0, 1, true), {
      nextLastSignal: 1,
      shouldFocus: true,
    });
    assert.deepEqual(resolveComposerFocusTransition(1, 2, true), {
      nextLastSignal: 2,
      shouldFocus: true,
    });
    assert.deepEqual(resolveComposerFocusTransition(2, 0, true), {
      nextLastSignal: 0,
      shouldFocus: false,
    });
  });
});

describe('finishVaultRestore 磁盘重载与列表即时刷新', () => {
  it('外部直接向磁盘写入还原的会话文件后，Store.finishVaultRestore 立即重载并刷新 sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-vault-restore-'));
    try {
      const workDir = join(dir, 'work');
      const dataDir = join(dir, 'data');
      await mkdir(workDir, { recursive: true });
      await mkdir(dataDir, { recursive: true });

      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: workDir }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));
      const shell = new ShellRunner({
        fs: mount.fs,
        beforeRun: () => mount.workspace.refreshIndex(),
      });
      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { baseURL: 'http://127.0.0.1:1/v1', apiKey: 'test-key', model: 'deepseek-chat' },
      });
      await host.ready();

      const client = new LocalEngineClient(host);
      const caps = await client.connect();
      const store = new Store();
      (store as unknown as { lightHost: LightHost | null }).lightHost = host;
      (store as unknown as { client: LocalEngineClient | null }).client = client;
      await (
        store as unknown as {
          attach: (c: LocalEngineClient, k: 'light', o: 'light', caps: unknown) => Promise<boolean>;
        }
      ).attach(client, 'light', 'light', caps);

      assert.equal(store.getSnapshot().sessions.length, 0);

      // 模拟 vaultSync.native.ts 直接把恢复的 .json 会话写到磁盘
      const sessionsDir = join(dataDir, 'sessions');
      await mkdir(sessionsDir, { recursive: true });
      const restoredSession = {
        id: 's_restored_1',
        title: '导入的历史会话',
        presetId: 'standard',
        workspaceId: 'ws_light',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_005_000,
        turns: [
          {
            id: 't1',
            role: 'user',
            status: 'done',
            text: '你好，这是备份恢复的会话',
            blocks: [],
            createdAt: 1_700_000_000_000,
          },
        ],
        history: [{ role: 'user', content: '你好，这是备份恢复的会话' }],
      };
      await writeFile(
        join(sessionsDir, `${restoredSession.id}.json`),
        JSON.stringify(restoredSession),
        'utf8',
      );

      // 即使 meta 为 undefined，也必须触发 syncDiskSessions 并立刻在列表中显示
      await store.finishVaultRestore(undefined);
      const afterNoMeta = store.getSnapshot().sessions;
      assert.equal(afterNoMeta.length, 1);
      assert.equal(afterNoMeta[0]?.id, 's_restored_1');
      assert.equal(afterNoMeta[0]?.title, '导入的历史会话');

      // 带 meta 时同时合并文件夹/置顶元数据并保留会话列表
      await store.finishVaultRestore({
        sessionFolders: { s_restored_1: '工作' },
      });
      assert.equal(store.getSnapshot().sessionFolders['s_restored_1'], '工作');
      assert.equal(store.getSnapshot().sessions.length, 1);

      client.close();
      host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('UI 源码回归守卫（键盘弹出与会话导入刷新）', () => {
  it('Composer 必须使用 lastFocusSignalRef + resolveComposerFocusTransition 守卫 focusSignal', async () => {
    const src = await readFile(join(ROOT, 'app/src/ui/Composer.tsx'), 'utf8');
    assert.match(src, /lastFocusSignalRef\s*=\s*React\.useRef\(focusSignal \?\? 0\)/);
    assert.match(src, /resolveComposerFocusTransition\(/);
  });

  it('ChatScreen 进入/切换会话时主动收起键盘，且 HomeScreen/ChatScreen 传入 focusActive', async () => {
    const chatSrc = await readFile(join(ROOT, 'app/src/ui/ChatScreen.tsx'), 'utf8');
    const homeSrc = await readFile(join(ROOT, 'app/src/ui/HomeScreen.tsx'), 'utf8');
    const drawerSrc = await readFile(join(ROOT, 'app/src/ui/SessionDrawer.tsx'), 'utf8');
    assert.match(chatSrc, /Keyboard\.dismiss\(\);\s*\n\s*\},\s*\[session\.id\]\)/);
    assert.match(chatSrc, /focusActive=\{state\.view === 'main'\}/);
    assert.match(homeSrc, /focusActive=\{!state\.currentId && state\.view === 'main' && !drawer\}/);
    assert.match(drawerSrc, /Keyboard\.dismiss\(\);\s*\n\s*onClose\(\);\s*\n\s*void store\.openSessionRow/);
  });

  it('VaultScreen 导入/还原与 store.pullPhoneVaultFromRemote 统一走 finishVaultRestore', async () => {
    const vaultSrc = await readFile(join(ROOT, 'app/src/ui/settings/VaultScreen.tsx'), 'utf8');
    const storeSrc = await readFile(join(ROOT, 'app/src/state/store.ts'), 'utf8');
    const matches = vaultSrc.match(/store\.finishVaultRestore\(res\.meta\)/g) ?? [];
    assert.equal(matches.length, 2);
    assert.match(storeSrc, /await this\.finishVaultRestore\(res\.meta\)/);
  });
});
