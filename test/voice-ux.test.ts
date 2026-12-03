import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildTtsCacheKey,
  computeVoiceReadiness,
  DEEPSEEK_TTS_VOICES,
  deepSeekVoiceLabel,
  synthesizeSpeechWithDeepSeek,
} from '../app/src/engine/light/speech';
import { classifyVoiceError } from '../app/src/lib/voiceErrors';
import { Store } from '../app/src/state/store';

describe('语音朗读 / 离线模型 / 统一 Key 体验打磨', () => {
  it('classifyVoiceError 将英文 Socket、SHA-256 与 HTTP 状态码转换为结构化人话卡片', () => {
    const offlineNet = classifyVoiceError(
      'failed to connect to huggingface.co/104.244.46.21 (port 443) from /192.168.110.143 (port 37522) after 20000ms',
      'offline-download',
    );
    assert.equal(offlineNet.tone, 'warn');
    assert.equal(offlineNet.actionKind, 'retry-offline-download');
    assert.ok(offlineNet.title.includes('离线语音包'));
    assert.ok(offlineNet.technicalDetail?.includes('huggingface.co'));

    const offlineSha = classifyVoiceError('SHA-256 校验失败（预期 c71f0ce00bec）', 'offline-download');
    assert.equal(offlineSha.tone, 'warn');
    assert.ok(offlineSha.title.includes('校验'));
    assert.equal(offlineSha.actionKind, 'retry-offline-download');

    const tts401 = classifyVoiceError('语音合成失败（HTTP 401）：invalid_api_key', 'tts');
    assert.equal(tts401.tone, 'warn');
    assert.equal(tts401.actionKind, 'open-tts-key');

    const tts402 = classifyVoiceError('HTTP 402 Insufficient Balance', 'tts');
    assert.equal(tts402.tone, 'warn');
    assert.ok(tts402.title.includes('余额'));
    assert.equal(tts402.actionKind, 'open-tts-key');

    const asrShort = classifyVoiceError('说话时间太短，请按住再说一次', 'asr');
    assert.equal(asrShort.tone, 'info');
    assert.equal(asrShort.technicalDetail, undefined);

    const asrPerm = classifyVoiceError('需要麦克风权限才能按住说话', 'asr');
    assert.equal(asrPerm.tone, 'warn');
    assert.equal(asrPerm.actionKind, 'open-app-settings');
  });

  it('DEEPSEEK_TTS_VOICES / buildTtsCacheKey / computeVoiceReadiness 正确计算音色与生效链路', () => {
    assert.equal(DEEPSEEK_TTS_VOICES.length, 2);
    assert.equal(deepSeekVoiceLabel('stella'), '女声');
    assert.equal(deepSeekVoiceLabel('tide'), '男声');
    assert.notEqual(buildTtsCacheKey('stella', '你好世界'), buildTtsCacheKey('tide', '你好世界'));
    assert.equal(buildTtsCacheKey('stella', '你好世界'), buildTtsCacheKey('stella', '你好世界'));

    const sysOnly = computeVoiceReadiness({}, null, 'stella');
    assert.equal(sysOnly.asr.mode, 'system');
    assert.equal(sysOnly.tts.ready, false);

    const offlineAsrWithDs = computeVoiceReadiness(
      { deepSeekApiKey: 'sk-unified' },
      { installed: true, enabled: true, readyForUse: true },
      'tide',
    );
    assert.equal(offlineAsrWithDs.asr.mode, 'cloud-deepseek');
    assert.equal(offlineAsrWithDs.tts.ready, true);
    assert.equal(offlineAsrWithDs.tts.source, 'shared');
    assert.ok(offlineAsrWithDs.tts.label.includes('男声'));

    const offlineOnly = computeVoiceReadiness(
      { baseURL: 'https://api.deepseek.com/v1', authToken: 'dsh_oauth' },
      { installed: true, enabled: true, readyForUse: true },
      'stella',
    );
    assert.equal(offlineOnly.asr.mode, 'offline');
    assert.equal(offlineOnly.tts.ready, false);
  });

  it('synthesizeSpeechWithDeepSeek 请求体携带 filter_markdown: true 与选定音色', async () => {
    let bodyText = '';
    await synthesizeSpeechWithDeepSeek(
      { deepSeekApiKey: 'sk-ds-test' },
      '第一段 **加粗**',
      {
        voiceId: 'tide',
        fetchImpl: (async (_url, init) => {
          bodyText = String(init?.body ?? '');
          return new Response(new Uint8Array([82, 73, 70, 70, 0, 0]), { status: 200 });
        }) as typeof fetch,
      },
    );
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    assert.equal(parsed.voice_id, 'tide');
    assert.equal(parsed.filter_markdown, true);
  });

  it('未配置 DeepSeek Key 时点朗读弹出温和引导弹窗而非红字报错', async () => {
    const store = new Store(
      { loadLightConfig: async () => null },
      {},
      { stopAudioPlayback: async () => true },
    );
    await store.toggleSpeakTurn('turn-no-key', '你好世界');
    const snap = store.getSnapshot();
    assert.equal(snap.ttsSetupModalOpen, true);
    assert.equal(snap.error, null);
    assert.equal(snap.voiceFeedback, null);
    assert.equal(snap.speakingPhase, 'idle');

    store.openTtsKeySettings();
    const afterNav = store.getSnapshot();
    assert.equal(afterNav.ttsSetupModalOpen, false);
    assert.equal(afterNav.view, 'settings');
    assert.equal(afterNav.settingsRoute, 'providers');

    store.openVoiceApiSettings();
    const afterVoiceNav = store.getSnapshot();
    assert.equal(afterVoiceNav.view, 'settings');
    assert.equal(afterVoiceNav.settingsRoute, 'voice');
  });

  it('配置统一 DeepSeek Key 后全模式复用且解锁音色切换与三态流式朗读（idle -> loading -> playing -> idle）', async () => {
    let resolveStream!: (v: boolean) => void;
    let markStreamStarted!: () => void;
    const streamStarted = new Promise<void>((resolve) => {
      markStreamStarted = resolve;
    });
    let capturedVoiceId = '';
    let capturedCacheKey = '';
    let stopCalls = 0;

    const store = new Store(
      { loadLightConfig: async () => null },
      {},
      {
        nativeStreamingTtsAvailable: true,
        streamTtsAndPlay: async (params) => {
          capturedVoiceId = params.voiceId ?? '';
          capturedCacheKey = params.cacheKey;
          markStreamStarted();
          return new Promise<boolean>((resolve) => {
            resolveStream = resolve;
          });
        },
        stopAudioPlayback: async () => {
          stopCalls += 1;
          return true;
        },
      },
    );

    // 1. 通过统一 saveCredential 保存 DeepSeek Key（即使未连宿主也不丢失）
    const ok = await store.saveCredential('DEEPSEEK_API_KEY', 'sk-unified-123');
    assert.equal(ok, true);
    assert.equal(store.getSnapshot().hasDeepSeekKey, true);
    assert.equal(store.getSnapshot().voiceReadiness.tts.ready, true);

    // 2. 切换二级音色选项为 男声 (tide)
    await store.setTtsVoice('tide');
    assert.equal(store.getSnapshot().ttsVoice, 'tide');

    // 3. 点击朗读：立即进入 loading 态（不是直接显示停止/播放中）
    const playPromise = store.toggleSpeakTurn('turn-1', '测试流式朗读');
    await streamStarted;
    assert.equal(store.getSnapshot().speakingTurnId, 'turn-1');
    assert.equal(store.getSnapshot().speakingPhase, 'loading');
    assert.equal(capturedVoiceId, 'tide');
    assert.ok(capturedCacheKey.startsWith('tide_'));

    // 4. 流式首包出声后转入 playing 态
    resolveStream(true);
    await playPromise;
    assert.equal(store.getSnapshot().speakingPhase, 'playing');

    // 5. 再次点击停止：立即回退 idle 并中止原生播放
    await store.toggleSpeakTurn('turn-1', '测试流式朗读');
    assert.equal(store.getSnapshot().speakingTurnId, null);
    assert.equal(store.getSnapshot().speakingPhase, 'idle');
    assert.ok(stopCalls >= 2);
  });

  it('在 loading 阶段再次点击朗读立即取消请求，旧异常不再弹出错误提示', async () => {
    let rejectStream!: (err: Error) => void;
    let markStreamStarted!: () => void;
    const streamStarted = new Promise<void>((resolve) => {
      markStreamStarted = resolve;
    });
    const store = new Store(
      { loadLightConfig: async () => null },
      {},
      {
        nativeStreamingTtsAvailable: true,
        streamTtsAndPlay: async () => {
          markStreamStarted();
          return new Promise<boolean>((_resolve, reject) => {
            rejectStream = reject;
          });
        },
        stopAudioPlayback: async () => true,
      },
    );

    await store.saveCredential('DEEPSEEK_API_KEY', 'sk-cancel-test');
    const pending = store.toggleSpeakTurn('turn-cancel', '一段很长的回答');
    await streamStarted;
    assert.equal(store.getSnapshot().speakingPhase, 'loading');

    // 加载中再次点击取消
    await store.toggleSpeakTurn('turn-cancel', '一段很长的回答');
    assert.equal(store.getSnapshot().speakingPhase, 'idle');
    assert.equal(store.getSnapshot().speakingTurnId, null);

    // 被中断的旧连接抛出异常时不应弹出报错
    rejectStream(new Error('Socket closed'));
    await pending;
    assert.equal(store.getSnapshot().voiceFeedback, null);
    assert.equal(store.getSnapshot().error, null);
  });

  it('在语音配置页保存 DeepSeek 官方 Key 会自动同步到统一密钥池', async () => {
    const store = new Store({ loadLightConfig: async () => null });
    await store.saveSpeechConfig({
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-from-voice-page',
      model: '',
    });
    const snap = store.getSnapshot();
    assert.equal(snap.hasDeepSeekKey, true);
    assert.equal(snap.credentials.DEEPSEEK_API_KEY?.configured, true);
    assert.equal(snap.voiceReadiness.tts.ready, true);
  });
});
