import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { WebSocket } from 'ws';

import { EngineClient, type WebSocketCtor } from '../app/src/lib/client';
import { resetBackgroundRecoveryForTests } from '../app/src/lib/backgroundRecovery';
import { DEEPSEEK_DEFAULT } from '../app/src/engine/light/config';
import type { StreamHandlers, StreamOptions, StreamResult } from '../app/src/engine/light/provider';
import type { LightModelConfig } from '../app/src/engine/light/types';
import { startLightDaemonServer } from '../engine/src/light/server';

const NodeWs = WebSocket as unknown as WebSocketCtor;

describe('快速模式独立 Node 守护进程（dsh-light-daemon）', () => {
  it('鉴权保护：错误 token 拒绝 /configure 与 /ws，正确 token 正常握手', async () => {
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-ld-auth-ws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-ld-auth-data-'));
    const daemon = await startLightDaemonServer({
      port: 0,
      secret: 'secret-token-123456',
      workspaceRoot: wsDir,
      dataRoot: dataDir,
      onLog: () => undefined,
    });

    try {
      const badCfg = await fetch(`http://127.0.0.1:${daemon.port}/configure`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-light-token': 'wrong' },
        body: JSON.stringify({ ...DEEPSEEK_DEFAULT, apiKey: 'sk-1' }),
      });
      assert.equal(badCfg.status, 401);

      const okCfg = await fetch(`http://127.0.0.1:${daemon.port}/configure`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dsh-light-token': 'secret-token-123456',
        },
        body: JSON.stringify({ ...DEEPSEEK_DEFAULT, apiKey: 'sk-ok', model: 'deepseek-chat' }),
      });
      assert.equal(okCfg.status, 200);

      const badClient = new EngineClient({
        url: `ws://127.0.0.1:${daemon.port}/ws?token=wrong`,
        webSocketImpl: NodeWs,
        autoReconnect: false,
      });
      await assert.rejects(() => badClient.connect());
      badClient.close();

      const goodClient = new EngineClient({
        url: `ws://127.0.0.1:${daemon.port}/ws?token=secret-token-123456`,
        webSocketImpl: NodeWs,
        autoReconnect: false,
      });
      const caps = await goodClient.connect();
      assert.equal(caps.host.id, 'light-local');
      goodClient.close();
    } finally {
      resetBackgroundRecoveryForTests();
      await daemon.close();
      await rm(wsDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('主界面断连/被系统冻结期间，守护进程仍在后台跑完 bash 循环与流式生成，重连后完整取回结果', async () => {
    const wsDir = await mkdtemp(join(tmpdir(), 'dsh-ld-bg-ws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-ld-bg-data-'));
    const daemon = await startLightDaemonServer({
      port: 0,
      secret: 'bg-secret-999',
      workspaceRoot: wsDir,
      dataRoot: dataDir,
      initialSetup: { ...DEEPSEEK_DEFAULT, apiKey: 'sk-test' },
      onLog: () => undefined,
    });

    // 注入确定性多步假模型：第 1 步发起 bash（含 1200 次循环 + sleep），第 2 步汇总答案
    let stepCalls = 0;
    const fakeStream = async (
      _cfg: LightModelConfig,
      _opts: StreamOptions,
      handlers: StreamHandlers,
    ): Promise<StreamResult> => {
      stepCalls += 1;
      if (stepCalls === 1) {
        handlers.onThinking?.('正在测试后台 bash 1200 次循环…');
        await new Promise((r) => setTimeout(r, 80));
        return {
          text: '',
          thinking: '正在测试后台 bash 1200 次循环…',
          toolCalls: [
            {
              id: 'call_bash_1200',
              type: 'function',
              function: {
                name: 'bash',
                arguments: JSON.stringify({
                  command: 'count=0; for i in $(seq 1 1200); do count=$((count+1)); done; sleep 0.05; echo "LOOP_DONE=$count"',
                }),
              },
            },
          ],
        };
      }
      await new Promise((r) => setTimeout(r, 60));
      const finalReply = '后台子进程已完成 1200 次循环测试，结果正常。';
      handlers.onText?.(finalReply);
      return { text: finalReply, thinking: '', toolCalls: [] };
    };
    (daemon.host as unknown as { agent: { stream: typeof fakeStream } }).agent.stream = fakeStream;

    try {
      const wsUrl = `ws://127.0.0.1:${daemon.port}/ws?token=bg-secret-999`;
      const client1 = new EngineClient({
        url: wsUrl,
        webSocketImpl: NodeWs,
        autoReconnect: false,
      });
      await client1.connect();

      const { session } = await client1.request('sessions.create', {
        presetId: 'light',
        title: '后台防墓碑冻结测试',
      });
      // 开启免审批模拟自动批准或完整权限下后台跑工具
      await client1.request('sessions.setPermission', {
        sessionId: session.id,
        preset: 'danger-full-access',
      });

      await client1.request('sessions.send', {
        sessionId: session.id,
        text: '测试 for 1200 循环',
      });

      // 模拟切后台 20ms 后主界面进程被 ROM 冰封 / WebSocket 中断
      await new Promise((r) => setTimeout(r, 20));
      client1.close();

      // 等待独立守护进程自己在后台跑完整个多步任务
      for (let i = 0; i < 40; i += 1) {
        if (!daemon.host.hasActiveRuns()) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(daemon.host.hasActiveRuns(), false, '守护进程应在无 UI 连接情况下独立完成回合');

      // 模拟用户切回前台，主界面解冻重连并拉取最新会话状态
      const client2 = new EngineClient({
        url: wsUrl,
        webSocketImpl: NodeWs,
        autoReconnect: false,
      });
      await client2.connect();
      const { session: synced } = await client2.request('sessions.get', { sessionId: session.id });
      assert.equal(synced.status, 'idle');
      const allText = synced.turns
        .flatMap((t) => t.blocks)
        .map((b) => (b.kind === 'text' ? b.text : b.kind === 'tool' ? `${b.summary} ${b.detail ?? ''}` : ''))
        .join('\n');
      assert.match(allText, /LOOP_DONE=1200/);
      assert.match(allText, /后台子进程已完成 1200 次循环测试/);
      client2.close();
    } finally {
      resetBackgroundRecoveryForTests();
      await daemon.close();
      await rm(wsDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
