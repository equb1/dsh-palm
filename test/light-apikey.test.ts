import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { NodeBackend } from '../app/src/engine/fs/nodeBackend';
import { createDataSandbox, createWorkspaceMount } from '../app/src/engine/fs/mount';
import { ShellRunner } from '../app/src/engine/shell/bash';
import { LightHost } from '../app/src/engine/light/host';
import { DEEPSEEK_DEFAULT } from '../app/src/engine/light/config';

describe('轻引擎 API Key 直接配置（无 M1 实验室死胡同）', () => {
  it('credentials.set / describe / unset 可直接读写 DEEPSEEK_API_KEY', async () => {
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-palm-key-ws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-palm-key-data-'));
    try {
      const mount = await createWorkspaceMount({ backend: new NodeBackend({ root: wsDir }) });
      const dataFs = await createDataSandbox(new NodeBackend({ root: dataDir }));
      const shell = new ShellRunner({ fs: mount.fs, beforeRun: () => mount.workspace.refreshIndex() });
      const host = new LightHost({
        workspace: mount.workspace,
        shell,
        dataFs,
        model: { ...DEEPSEEK_DEFAULT, apiKey: '' },
      });

      const before = await host.request('credentials.describe', { refs: ['DEEPSEEK_API_KEY'] });
      assert.deepEqual(before.credentials.DEEPSEEK_API_KEY, {
        configured: false,
        writable: true,
      });

      const saved = await host.request('credentials.set', {
        ref: 'DEEPSEEK_API_KEY',
        value: 'sk-light-direct-test',
      });
      assert.deepEqual(saved, { ok: true });

      const after = await host.request('credentials.describe', { refs: ['DEEPSEEK_API_KEY'] });
      assert.deepEqual(after.credentials.DEEPSEEK_API_KEY, {
        configured: true,
        writable: true,
      });

      await host.request('credentials.unset', { ref: 'DEEPSEEK_API_KEY' });
      const cleared = await host.request('credentials.describe', { refs: ['DEEPSEEK_API_KEY'] });
      assert.deepEqual(cleared.credentials.DEEPSEEK_API_KEY, {
        configured: false,
        writable: true,
      });
    } finally {
      await rm(wsDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
