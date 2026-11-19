/**
 * 命令动作的 store/纯函数回归：
 *  - /compact 在完整引擎只给「自动压缩」提示，不 setError；
 *  - /export 用到的 transcriptExport 纯函数（Markdown / 文件名 / ZIP 内容 / web 回退）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildTranscriptFiles,
  buildTranscriptMarkdown,
  exportTranscriptZip,
  transcriptFileName,
} from '../app/src/lib/transcriptExport';
import { initialEngineState } from '../app/src/state/engineManager';
import { Store } from '../app/src/state/store';
import type { Capabilities, SessionDetail, SessionSummary } from '../app/src/protocol';

const SESSION_ID = 's_cmd_1';

const caps: Capabilities = {
  protocol: 1,
  host: { id: 'test', name: 'test', kind: 'phone', platform: 'test', engineVersion: '0' },
  events: [],
  actions: [],
  presets: [],
  workspaces: [],
  limits: { maxAttachmentMB: 20, maxFetchFileMB: 20 },
};

const summary: SessionSummary = {
  id: SESSION_ID,
  title: '导出测试',
  presetId: 'standard',
  workspaceId: 'ws',
  hostId: 'test',
  status: 'idle',
  updatedAt: 10,
  unread: 0,
  preview: '你好',
};

function detail(): SessionDetail {
  return {
    id: SESSION_ID,
    title: '导出测试',
    presetId: 'standard',
    workspaceId: 'ws',
    hostId: 'test',
    status: 'idle',
    updatedAt: 10,
    unread: 0,
    preview: '你好',
    turns: [
      {
        id: 'u1',
        role: 'user',
        createdAt: 1,
        status: 'done',
        blocks: [{ kind: 'text', id: 'ub', text: '帮我整理一下' }],
      },
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 2,
        status: 'done',
        blocks: [
          { kind: 'thinking', id: 'tb', text: '思考过程不导出' },
          { kind: 'text', id: 'ab', text: '好的，这是整理结果。' },
        ],
      },
    ],
    contract: { tools: [], net: 'allow' },
  };
}

function makeStore(engineKind: 'light' | 'proot', request: (method: string, params?: unknown) => Promise<unknown>) {
  const store = new Store(
    {
      hostAvailable: false,
      hostStatus: async () => null,
      startHost: async () => true,
      stopHost: async () => true,
      deviceConditions: async () => null,
      setRunActive: () => undefined,
      loadLightConfig: async () => null,
      now: () => 1_000,
    },
    { switchToFull: async () => false, switchToLight: async () => false, now: () => 1_000 },
  );
  const internals = store as unknown as {
    patch: (next: Record<string, unknown>) => void;
    client: unknown;
  };
  internals.patch({
    caps,
    sessions: [summary],
    currentId: SESSION_ID,
    detail: detail(),
    engineKind,
    engine: {
      ...initialEngineState,
      mode: engineKind === 'light' ? 'light' : 'full',
      target: engineKind === 'light' ? 'light' : 'full',
      link: engineKind === 'light' ? 'light' : 'proot',
      lightReady: true,
    },
    error: null,
    busy: false,
  });
  internals.client = { request };
  return store;
}

describe('/compact', () => {
  it('完整引擎：支持时走 sessions.compact；返回 unsupported 时回退「自动压缩」notice', async () => {
    const compacted = detail();
    const okStore = makeStore('proot', async (method) => {
      assert.equal(method, 'sessions.compact');
      return { session: compacted, compacted: true, removed: 0 };
    });
    assert.equal(await okStore.compactSession(), true);
    assert.equal(okStore.getSnapshot().inAppNotice?.title, '上下文已压缩');

    const unsupportedStore = makeStore('proot', async (method) => {
      assert.equal(method, 'sessions.compact');
      throw Object.assign(new Error('完整引擎不支持手动压缩'), { code: 'unsupported' });
    });
    assert.equal(await unsupportedStore.compactSession(), false);
    const snapshot = unsupportedStore.getSnapshot();
    assert.equal(snapshot.error, null);
    assert.equal(snapshot.inAppNotice?.title, '完整引擎自动压缩');
    assert.match(snapshot.inAppNotice?.body ?? '', /自动/);
    assert.equal(snapshot.inAppNotice?.engine, 'full');
  });

  it('轻引擎：仍然走 sessions.compact 并提示压缩结果', async () => {
    const compacted = detail();
    const store = makeStore('light', async (method) => {
      if (method !== 'sessions.compact') throw new Error(`unexpected ${method}`);
      return { session: compacted, compacted: true, removed: 3 };
    });
    assert.equal(await store.compactSession(), true);
    const snapshot = store.getSnapshot();
    assert.equal(snapshot.error, null);
    assert.equal(snapshot.inAppNotice?.title, '上下文已压缩');
    assert.match(snapshot.inAppNotice?.body ?? '', /3 条历史/);
    assert.equal(snapshot.inAppNotice?.engine, 'light');
  });
});

describe('/export 的 transcriptExport', () => {
  it('Markdown 只导出正文，不导出思考', () => {
    const at = new Date('2026-11-12T04:00:00.000Z');
    const markdown = buildTranscriptMarkdown({ title: '导出测试', turns: detail().turns }, at);
    assert.match(markdown, /^# 导出测试/);
    assert.match(markdown, /我/);
    assert.match(markdown, /助手/);
    assert.equal(markdown.includes('思考过程'), false);
  });

  it('ZIP 文件集包含 transcript.md / metadata.json / session.json', () => {
    const files = buildTranscriptFiles(detail(), new Date('2026-11-12T04:00:00.000Z'));
    assert.deepEqual(Object.keys(files).sort(), ['metadata.json', 'session.json', 'transcript.md']);
    const decode = (bytes: Uint8Array | undefined): string =>
      new TextDecoder().decode(bytes ?? new Uint8Array());
    assert.match(decode(files['transcript.md']), /好的，这是整理结果。/);
    const metadata = JSON.parse(decode(files['metadata.json'])) as {
      sessionId: string;
      turns: number;
    };
    assert.equal(metadata.sessionId, SESSION_ID);
    assert.equal(metadata.turns, 2);
    assert.equal(JSON.parse(decode(files['session.json'])).id, SESSION_ID);
  });

  it('文件名保留中文并清掉路径分隔符', () => {
    const at = new Date('2026-11-12T04:05:06.000Z');
    assert.equal(transcriptFileName('架构/评审:报告', at), '架构 评审 报告-2026-11-12T04-05-06.zip');
  });

  it('web / Expo Go 的 exportTranscriptZip 返回 text 回退，调用方据此分享文本', async () => {
    const result = await exportTranscriptZip(detail());
    assert.equal(result.ok, false);
    assert.equal(result.mode, 'text');
    assert.match(result.error ?? '', /回退为文本分享/);
  });
});
