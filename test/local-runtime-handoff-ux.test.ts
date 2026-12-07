import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type {
  Capabilities,
  EngineEvent,
  RequestParams,
  RequestResults,
  SessionDetail,
  SessionSummary,
  Turn,
} from '../app/src/protocol';
import { Store } from '../app/src/state/store';
import {
  buildHandoff,
  DEFERRED_SEED_USER_DELIMITER,
  filterAppendTurns,
  stripSeedTurns,
  unwrapDeferredSeedTurn,
} from '../app/src/lib/handoff';
import { initialEngineState } from '../app/src/state/engineManager';
import { COMMANDS, parseSlashCommand } from '../app/src/lib/commands';

const ROOT = join(__dirname, '..');

function makeTurn(id: string, role: 'user' | 'assistant', text: string, status: Turn['status'] = 'done'): Turn {
  return {
    id,
    role,
    status,
    createdAt: 1_700_000_000_000,
    blocks: [{ kind: 'text', id: `${id}:b1`, text, done: true }],
  };
}

class FakeFullClient {
  readonly sentTexts: string[] = [];
  private listeners: Array<(e: EngineEvent) => void> = [];
  private createdSeq = 0;
  private sessions = new Map<string, SessionDetail>();

  onEvent(fn: (e: EngineEvent) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== fn);
    };
  }

  emit(e: EngineEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  setSession(detail: SessionDetail): void {
    this.sessions.set(detail.id, detail);
  }

  async connect(): Promise<Capabilities> {
    return {
      protocol: 1,
      host: { id: 'proot', name: 'proot', kind: 'local', engineVersion: '1.0' },
      events: [],
      presets: [
        {
          id: 'standard',
          name: '标准',
          tagline: '标准',
          glyph: 'S',
          version: '1.0',
          builtin: true,
          contract: { tools: [], net: 'allow' },
          modelPolicy: {},
        },
      ],
      actions: ['stop', 'steer'],
    } as unknown as Capabilities;
  }

  close(): void {}

  async request<K extends keyof RequestParams & keyof RequestResults>(
    method: K,
    params: RequestParams[K],
  ): Promise<RequestResults[K]> {
    switch (method) {
      case 'models.list':
        return {
          models: [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek' }],
          default: { provider: 'deepseek', model: 'deepseek-chat' },
        } as RequestResults[K];
      case 'sessions.create': {
        this.createdSeq += 1;
        const p = params as RequestParams['sessions.create'];
        const id = `full_s_${this.createdSeq}`;
        const summary: SessionSummary = {
          id,
          title: p.title ?? '交接会话',
          presetId: p.presetId ?? 'standard',
          workspaceId: 'ws_proot',
          hostId: 'proot',
          status: 'idle',
          updatedAt: Date.now(),
          unread: 0,
          preview: '',
        };
        this.sessions.set(id, { ...summary, turns: [], contract: { tools: [], net: 'allow' } });
        return { session: summary } as RequestResults[K];
      }
      case 'sessions.rename':
      case 'sessions.setPermission':
      case 'sessions.setModel': {
        const sid = (params as { sessionId: string }).sessionId;
        const cur = this.sessions.get(sid);
        return { session: cur! } as RequestResults[K];
      }
      case 'sessions.send': {
        const p = params as RequestParams['sessions.send'];
        this.sentTexts.push(p.text);
        return { accepted: true, runId: `run_${this.sentTexts.length}` } as RequestResults[K];
      }
      case 'sessions.get': {
        const sid = (params as { sessionId: string }).sessionId;
        const cur = this.sessions.get(sid)!;
        return { session: cur } as RequestResults[K];
      }
      case 'sessions.list':
        return {
          sessions: [...this.sessions.values()].map(({ turns: _turns, contract: _contract, ...summary }) => summary),
        } as unknown as RequestResults[K];
      case 'approvals.list':
        return { approvals: [] } as unknown as RequestResults[K];
      case 'sessions.stop':
        return { accepted: true } as unknown as RequestResults[K];
      default:
        return {} as unknown as RequestResults[K];
    }
  }
}

describe('handoff 延迟注入 Seed 剥离与保留真实用户提问', () => {
  const marker = '[dsh-handoff:h_abc123]';

  it('纯自动交接 seed（无分隔符）整条过滤', () => {
    const pureSeed = makeTurn('t_seed', 'user', `${marker}\n这是一次从手机轻引擎到完整引擎的交接。`);
    assert.equal(unwrapDeferredSeedTurn(pureSeed, marker), null);
    assert.deepEqual(stripSeedTurns([pureSeed], marker), []);
    assert.deepEqual(filterAppendTurns([pureSeed], { seedMarker: marker }), []);
  });

  it('延迟注入 seed + 用户新提问：剥离前置上下文，只保留用户原文', () => {
    const deferred = makeTurn(
      't_user_new',
      'user',
      `${marker}\n## 摘要\n历史上下文${DEFERRED_SEED_USER_DELIMITER}帮我用 python 统计这列均值`,
    );
    const unwrapped = unwrapDeferredSeedTurn(deferred, marker);
    assert.ok(unwrapped);
    assert.equal(unwrapped.id, 't_user_new');
    assert.deepEqual(unwrapped.blocks, [
      { kind: 'text', id: 't_user_new:b1', text: '帮我用 python 统计这列均值', done: true },
    ]);

    const stripped = stripSeedTurns([deferred], marker);
    assert.equal(stripped.length, 1);
    assert.equal(
      stripped[0]!.blocks[0]!.kind === 'text' ? stripped[0]!.blocks[0]!.text : '',
      '帮我用 python 统计这列均值',
    );

    const appended = filterAppendTurns([deferred], { seedMarker: marker });
    assert.equal(appended.length, 1);
    assert.equal(
      appended[0]!.blocks[0]!.kind === 'text' ? appended[0]!.blocks[0]!.text : '',
      '帮我用 python 统计这列均值',
    );
  });
});

describe('Store 本地运行环境切换不自动执行 & 暂停后不误回切', () => {
  it('continueCurrentInFull 无新消息时走 deferSeed：绝不立即调用 sessions.send，下一条消息才拼入上下文并可无痛退出', async () => {
    const fullClient = new FakeFullClient();
    const sourceDetail: SessionDetail = {
      id: 'light_s_1',
      title: '测试会话',
      presetId: 'standard',
      workspaceId: 'ws_light',
      hostId: 'light',
      status: 'idle',
      updatedAt: 1_700_000_000_000,
      unread: 0,
      preview: '上一轮回答',
      turns: [
        makeTurn('u1', 'user', '上一轮已经答完的问题'),
        makeTurn('a1', 'assistant', '这是上一轮的完整回答'),
      ],
      contract: { tools: [], net: 'allow' },
    };

    const store = new Store(
      {
        hostAvailable: true,
        hostStatus: async () => null,
        startHost: async () => true,
        stopHost: async () => true,
        deviceConditions: async () => null,
        setRunActive: () => undefined,
        loadLightConfig: async () => null,
      },
      {
        requestLight: (async (method: string) => {
          if (method === 'sessions.handoff') {
            return buildHandoff({
              conversationId: 'light_s_1',
              reason: 'manual_switch',
              from: { engine: 'light', sessionId: 'light_s_1' },
              presetId: 'standard',
              permission: { source: 'workspace-write' },
              history: [
                { role: 'user', content: '上一轮已经答完的问题' },
                { role: 'assistant', content: '这是上一轮的完整回答' },
              ],
              turns: sourceDetail.turns,
            });
          }
          if (method === 'sessions.get') {
            return { session: sourceDetail };
          }
          return {};
        }) as unknown as NonNullable<ConstructorParameters<typeof Store>[1]>['requestLight'],
        switchToFull: async () => {
          (store as unknown as { client: FakeFullClient | null }).client = fullClient;
          (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
            engineKind: 'proot',
            conn: 'connected',
            engine: {
              ...initialEngineState,
              mode: 'full',
              target: 'full',
              link: 'proot',
              prootWarm: true,
              lightReady: true,
            },
          });
          return true;
        },
        switchToLight: async () => {
          (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
            engineKind: 'light',
            conn: 'connected',
            engine: {
              ...initialEngineState,
              mode: 'light',
              target: 'light',
              link: 'light',
              lightReady: true,
            },
          });
          return true;
        },
        requestFull: (m, p) => fullClient.request(m, p),
      },
    );

    const caps = await fullClient.connect();
    (store as unknown as { client: FakeFullClient | null }).client = fullClient;
    (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
      engineKind: 'light',
      conn: 'connected',
      currentId: 'light_s_1',
      detail: sourceDetail,
      caps,
      engine: {
        ...initialEngineState,
        mode: 'light',
        target: 'light',
        link: 'light',
        lightReady: true,
      },
    });

    // 1. 纯手动切换（无新 text）：必须成功建 link，但 sentTexts 必须为 0（绝不自动重跑上一轮）
    const outcome = await store.continueCurrentInFull();
    assert.equal(outcome.ok, true);
    assert.equal(outcome.stage, 'linked');
    assert.equal(fullClient.sentTexts.length, 0);
    assert.equal(store.getSnapshot().sessionPins['light_s_1'], 'full');
    assert.equal(store.getSnapshot().engine.mode, 'full');

    // 2. 尚未发新消息就点退出本地运行环境：无痛切回轻引擎，历史不变且不丢
    const exited = await store.exitLocalRuntimeForCurrent();
    assert.equal(exited, true);
    assert.equal(store.getSnapshot().engine.mode, 'light');
    assert.equal(store.getSnapshot().sessionPins['light_s_1'], undefined);
    assert.equal(store.getSnapshot().detail?.turns.length, 2);

    // 3. 再次切入后真正发送一条新消息：此时才合并 pendingFullSeeds 发出
    const reentered = await store.continueCurrentInFull();
    assert.equal(reentered.ok, true);
    assert.equal(fullClient.sentTexts.length, 0);

    const sent = await store.send('请帮我运行一下统计脚本');
    assert.equal(sent, true);
    assert.equal(fullClient.sentTexts.length, 1);
    assert.ok(fullClient.sentTexts[0]!.includes('[dsh-handoff:'));
    assert.ok(fullClient.sentTexts[0]!.includes(DEFERRED_SEED_USER_DELIMITER));
    assert.ok(fullClient.sentTexts[0]!.endsWith('请帮我运行一下统计脚本'));
    store.disconnect();
  });

  it('本地运行环境回合被暂停（stopped）后，重新打开会话不会静默回切轻引擎，保留本地运行环境状态', async () => {
    const fullClient = new FakeFullClient();
    let autoReturnCalled = false;
    const store = new Store(
      {
        hostAvailable: true,
        hostStatus: async () => null,
        startHost: async () => true,
        stopHost: async () => true,
        deviceConditions: async () => null,
        setRunActive: () => undefined,
        loadLightConfig: async () => null,
      },
      {
        switchToLight: async () => {
          autoReturnCalled = true;
          return true;
        },
        requestFull: (m, p) => fullClient.request(m, p),
      },
    );

    const fullDetail: SessionDetail = {
      id: 'full_s_paused',
      title: '暂停的本地会话',
      presetId: 'standard',
      workspaceId: 'ws_proot',
      hostId: 'proot',
      status: 'idle',
      updatedAt: 1_700_000_010_000,
      unread: 0,
      preview: '已暂停',
      turns: [
        makeTurn('u_new', 'user', '运行脚本'),
        makeTurn('a_stopped', 'assistant', '执行到一半被暂停', 'stopped'),
      ],
      contract: { tools: [], net: 'allow' },
    };
    fullClient.setSession(fullDetail);

    (store as unknown as { client: FakeFullClient | null }).client = fullClient;
    (store as unknown as { patch: (p: Record<string, unknown>) => void }).patch({
      engineKind: 'proot',
      conn: 'connected',
      engine: {
        ...store.getSnapshot().engine,
        mode: 'full',
        link: 'proot',
        prootWarm: true,
      },
      links: [
        {
          id: 'light_s_paused',
          lightSessionId: 'light_s_paused',
          fullSessionId: 'full_s_paused',
          title: '暂停的本地会话',
          presetId: 'standard',
          activeSide: 'full',
          status: 'active',
          handoffId: 'h_paused',
          seedMarker: '[dsh-handoff:h_paused]',
          handoffDirection: 'light_to_full',
          origin: 'light',
          lease: { state: 'running', attemptId: 'att_1', startedAt: 1_700_000_000_000, runId: 'r1' },
          updatedAt: 1_700_000_010_000,
        },
      ],
    });

    await store.openSession('light_s_paused');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(autoReturnCalled, false);
    assert.equal(store.getSnapshot().engine.mode, 'full');
    assert.equal(store.getSnapshot().links[0]?.activeSide, 'full');
    store.disconnect();
  });
});

describe('/local 命令与设置页下沉回归守卫', () => {
  it('/local 命令已注册并支持首页与聊天页解析', () => {
    assert.ok(COMMANDS.some((c) => c.id === 'local' && c.homeSupported === true));
    const parsed = parseSlashCommand('/local 运行脚本');
    assert.ok(parsed);
    assert.equal(parsed.command.id, 'local');
    assert.equal(parsed.args, '运行脚本');
  });

  it('SettingsScreen 已将本地运行环境从主组下沉到高级与关于，EngineScreen 重启不强切 full 模式', async () => {
    const settingsSrc = await readFile(join(ROOT, 'app/src/ui/SettingsScreen.tsx'), 'utf8');
    const engineSrc = await readFile(join(ROOT, 'app/src/ui/EngineScreen.tsx'), 'utf8');

    const advancedIdx = settingsSrc.indexOf("key: 'advanced-about'");
    const fullEngineIdx = settingsSrc.indexOf("id: 'full-engine'");
    assert.ok(advancedIdx > 0 && fullEngineIdx > advancedIdx, 'full-engine 必须位于 advanced-about 分组内');
    assert.match(settingsSrc, /高级运行环境（诊断）/);
    assert.doesNotMatch(engineSrc, /store\.switchEngine\('full'\)/);
  });
});
