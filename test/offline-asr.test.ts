import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OfflineAsrStatus } from '../app/src/lib/audio';
import { Store, type VoiceDeps } from '../app/src/state/store';

function makeStatus(overrides: Partial<OfflineAsrStatus> = {}): OfflineAsrStatus {
  return {
    installed: false,
    enabled: false,
    readyForUse: false,
    downloading: false,
    progress: 0,
    bytesDownloaded: 0,
    totalBytes: 239_233_841,
    loaded: false,
    error: null,
    ...overrides,
  };
}

function createVoiceTestStore(opts: {
  offlineReady?: boolean;
  cloudSpeech?: { baseURL: string; apiKey: string; model?: string } | null;
  nativeSpeech?: boolean;
  dialogAvailable?: boolean;
}) {
  const calls: string[] = [];
  let offlineStatus = makeStatus({
    installed: Boolean(opts.offlineReady),
    enabled: Boolean(opts.offlineReady),
    readyForUse: Boolean(opts.offlineReady),
  });

  const voiceDeps: Partial<VoiceDeps> = {
    requestAudioPermission: async () => {
      calls.push('perm');
      return true;
    },
    startAudioRecord: async () => {
      calls.push('startRecord');
      return true;
    },
    stopAudioRecord: async () => {
      calls.push('stopRecord');
      return { uri: 'file:///tmp/rec.wav', bytes: 16_000, durationMs: 1200 };
    },
    cancelAudioRecord: async () => {
      calls.push('cancelRecord');
      return true;
    },
    getOfflineAsrStatus: async () => offlineStatus,
    downloadOfflineAsrModel: async () => {
      offlineStatus = makeStatus({
        installed: true,
        enabled: true,
        readyForUse: true,
        progress: 100,
      });
      return true;
    },
    cancelOfflineAsrDownload: async () => {
      offlineStatus = makeStatus({ downloading: false });
      return true;
    },
    deleteOfflineAsrModel: async () => {
      offlineStatus = makeStatus();
      return true;
    },
    setOfflineAsrEnabled: async (enabled) => {
      offlineStatus = makeStatus({
        installed: true,
        enabled,
        readyForUse: enabled,
      });
      return true;
    },
    transcribeOfflineAudio: async (uri) => {
      calls.push(`offlineDecode:${uri}`);
      return '离线识别测试文本';
    },
    isSpeechDialogAvailable: async () => {
      calls.push('checkDialog');
      return Boolean(opts.dialogAvailable);
    },
    launchSpeechDialog: async () => {
      calls.push('launchDialog');
      return { text: '弹窗文本', cancelled: false };
    },
    isNativeSpeechAvailable: async () => {
      calls.push('checkNativeSpeech');
      return Boolean(opts.nativeSpeech);
    },
    startSpeechRecognition: async () => {
      calls.push('startNativeSpeech');
      return true;
    },
    stopSpeechRecognition: async () => {
      calls.push('stopNativeSpeech');
      return { text: '系统识别文本' };
    },
    cancelSpeechRecognition: async () => {
      calls.push('cancelNativeSpeech');
      return true;
    },
    transcribeCloudAsr: async (_input, uri) => {
      calls.push(`cloudDecode:${uri}`);
      return '云端识别测试文本';
    },
  };

  const store = new Store(
    {
      loadLightConfig: async () => ({
        providerId: 'deepseek',
        baseURL: 'https://api.deepseek.com/v1',
        apiKey: '',
        authToken: 'dsh_oauth_tok',
        model: 'deepseek-chat',
      }),
    },
    {},
    voiceDeps,
  );

  // Skip real disk reads for speechSetup/deepSeekSpeechKey in unit tests.
  const internal = store as unknown as {
    speechSetup: { baseURL: string; apiKey: string; model: string } | null;
    deepSeekSpeechKey: string | null;
  };
  internal.speechSetup = opts.cloudSpeech
    ? {
        baseURL: opts.cloudSpeech.baseURL,
        apiKey: opts.cloudSpeech.apiKey,
        model: opts.cloudSpeech.model ?? '',
      }
    : { baseURL: '', apiKey: '', model: '' };
  internal.deepSeekSpeechKey = '';

  return { store, calls, setStatus: (s: OfflineAsrStatus) => { offlineStatus = s; } };
}

describe('P1-4 本地离线 ASR (sherpa-onnx SenseVoice) 路由与状态机', () => {
  it('未配云端 ASR Key 且离线模型已就绪时，按住说话优先走离线解码且不触发系统识别', async () => {
    const { store, calls } = createVoiceTestStore({
      offlineReady: true,
      nativeSpeech: true,
    });

    const started = await store.startHoldVoiceRecording();
    assert.equal(started, true);
    assert.equal(store.getSnapshot().recordingVoice, true);

    const text = await store.finishHoldVoiceRecording({ commitToDraft: true });
    assert.equal(text, '离线识别测试文本');
    assert.equal(store.getSnapshot().recordingVoice, false);
    assert.equal(store.getSnapshot().voiceResult?.text, '离线识别测试文本');
    assert.deepEqual(calls, ['perm', 'startRecord', 'stopRecord', 'offlineDecode:file:///tmp/rec.wav']);
  });

  it('同时配置了云端 ASR Key 与离线模型时，遵循 云端 ASR -> 离线 -> 系统 的优先级', async () => {
    const { store, calls } = createVoiceTestStore({
      offlineReady: true,
      cloudSpeech: {
        baseURL: 'https://api.siliconflow.cn/v1',
        apiKey: 'sk-sf-test',
        model: 'FunAudioLLM/SenseVoiceSmall',
      },
      nativeSpeech: true,
    });

    assert.equal(await store.startHoldVoiceRecording(), true);
    const text = await store.finishHoldVoiceRecording();
    assert.equal(text, '云端识别测试文本');
    assert.deepEqual(calls, ['perm', 'startRecord', 'stopRecord', 'cloudDecode:file:///tmp/rec.wav']);
  });

  it('离线模型录音中上滑取消时，正确清理原生录音文件且不清错为系统识别', async () => {
    const { store, calls } = createVoiceTestStore({ offlineReady: true });

    assert.equal(await store.startHoldVoiceRecording(), true);
    await store.cancelHoldVoiceRecording();
    assert.equal(store.getSnapshot().recordingVoice, false);
    assert.deepEqual(calls, ['perm', 'startRecord', 'cancelRecord']);
  });

  it('点按语音按钮 (toggleVoiceRecording) 在离线就绪时免系统弹窗完成录音与转写', async () => {
    const { store, calls } = createVoiceTestStore({
      offlineReady: true,
      dialogAvailable: true,
    });

    // 第一次点击：开始录音
    const startRet = await store.toggleVoiceRecording();
    assert.equal(startRet, null);
    assert.equal(store.getSnapshot().recordingVoice, true);

    // 第二次点击：停止录音并离线识别写入草稿
    const text = await store.toggleVoiceRecording();
    assert.equal(text, '离线识别测试文本');
    assert.equal(store.getSnapshot().voiceResult?.text, '离线识别测试文本');
    assert.deepEqual(calls, ['perm', 'startRecord', 'stopRecord', 'offlineDecode:file:///tmp/rec.wav']);
  });

  it('离线模型下载、开关切换与删除会同步刷新 Store 状态', async () => {
    const { store } = createVoiceTestStore({ offlineReady: false });

    const initial = await store.refreshOfflineAsrStatus();
    assert.equal(initial?.installed, false);

    assert.equal(await store.downloadOfflineAsrModel(), true);
    assert.equal(store.getSnapshot().offlineAsrStatus?.readyForUse, true);

    assert.equal(await store.setOfflineAsrEnabled(false), true);
    assert.equal(store.getSnapshot().offlineAsrStatus?.enabled, false);
    assert.equal(store.getSnapshot().offlineAsrStatus?.readyForUse, false);

    assert.equal(await store.deleteOfflineAsrModel(), true);
    assert.equal(store.getSnapshot().offlineAsrStatus?.installed, false);
  });
});
