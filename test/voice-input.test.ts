import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildMultipartAudioBody,
  encodeUint32LE,
  inspectWavHeader,
  repairWavHeaderBytes,
  resolveCloudAsrTarget,
  resolveDeepSeekTtsTarget,
  SPEECH_PROVIDER_PRESETS,
  synthesizeSpeechWithDeepSeek,
  transcribeAudioWithCloudAsr,
} from '../app/src/engine/light/speech';
import { resolveSpeechSupported, Store } from '../app/src/state/store';

describe('全模式原生语音输入（系统弹窗默认 + 自用 API Key 转写）', () => {
  it('resolveSpeechSupported 只要原生音频能力可用即在轻/完整/账号/远程全部放行', () => {
    assert.equal(resolveSpeechSupported(true), true);
    assert.equal(resolveSpeechSupported(false), false);
  });

  it('commitVoiceText 会递增 voiceResult 序号并清空 partial 预览', () => {
    const store = new Store();
    const internal = store as unknown as {
      commitVoiceText: (text: string) => string | null;
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
    };
    internal.patch({ voicePartialText: '今天帮我' });
    const text = internal.commitVoiceText(' 今天帮我总结周报 ');
    assert.equal(text, '今天帮我总结周报');
    const snap = store.getSnapshot();
    assert.equal(snap.voicePartialText, '');
    assert.equal(snap.voiceResult?.seq, 1);
    assert.equal(snap.voiceResult?.text, '今天帮我总结周报');
    assert.equal(internal.commitVoiceText('   '), null);
  });

  it('resolveCloudAsrTarget：未配 Key（或仅账号 token）时返回 null 以启用系统语音弹窗；独立配置优先覆盖主渠道', () => {
    assert.equal(
      resolveCloudAsrTarget({ baseURL: 'https://api.deepseek.com/v1', authToken: 'dsh_tok' }),
      null,
    );
    assert.equal(
      resolveCloudAsrTarget({ baseURL: 'https://api.moonshot.cn/v1', apiKey: 'sk-kimi' }),
      null,
    );

    const sfTarget = resolveCloudAsrTarget({
      baseURL: 'https://api.deepseek.com/v1',
      authToken: 'dsh_tok',
      asrBaseURL: 'https://api.siliconflow.cn/v1',
      asrApiKey: 'sk-sf',
    });
    assert.deepEqual(sfTarget, {
      kind: 'openai-stt',
      baseURL: 'https://api.siliconflow.cn/v1',
      apiKey: 'sk-sf',
      model: 'FunAudioLLM/SenseVoiceSmall',
    });

    const groqTarget = resolveCloudAsrTarget({
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-123',
    });
    assert.deepEqual(groqTarget, {
      kind: 'openai-stt',
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-123',
      model: 'whisper-large-v3-turbo',
    });

    const dsTarget = resolveCloudAsrTarget({
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds',
    });
    assert.deepEqual(dsTarget, {
      kind: 'deepseek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds',
    });
  });

  it('transcribeAudioWithCloudAsr 对硅基流动发送 /audio/transcriptions 并解析 text', async () => {
    let calledUrl = '';
    let authHeader = '';
    const text = await transcribeAudioWithCloudAsr(
      {
        asrBaseURL: SPEECH_PROVIDER_PRESETS[0]!.baseURL,
        asrApiKey: 'sk-test-sf',
        asrModel: SPEECH_PROVIDER_PRESETS[0]!.model,
      },
      '/tmp/test.wav',
      {
        bytes: new Uint8Array([1, 2, 3, 4]),
        fetchImpl: (async (url, init) => {
          calledUrl = String(url);
          authHeader = String((init?.headers as Record<string, string>)?.Authorization ?? '');
          return new Response(JSON.stringify({ text: ' 硅基流动识别成功 ' }), { status: 200 });
        }) as typeof fetch,
      },
    );
    assert.equal(calledUrl, 'https://api.siliconflow.cn/v1/audio/transcriptions');
    assert.equal(authHeader, 'Bearer sk-test-sf');
    assert.equal(text, '硅基流动识别成功');
  });

  it('maybeShowVoiceApiHint 仅在无自用 Key 时展示一次且可手动关闭', () => {
    const store = new Store();
    const internal = store as unknown as {
      maybeShowVoiceApiHint: () => void;
    };
    internal.maybeShowVoiceApiHint();
    assert.ok(store.getSnapshot().voiceHint?.includes('API Key'));
    store.dismissVoiceHint();
    assert.equal(store.getSnapshot().voiceHint, null);
    internal.maybeShowVoiceApiHint();
    assert.equal(store.getSnapshot().voiceHint, null);
  });

  it('buildMultipartAudioBody 生成合法 RFC-7578 multipart 字节流，规避 RN FormDataPart 异常', () => {
    const { contentType, body } = buildMultipartAudioBody({
      fileBytes: new Uint8Array([82, 73, 70, 70]), // "RIFF"
      fileName: 'rec.wav',
      mimeType: 'audio/wav',
      model: 'FunAudioLLM/SenseVoiceSmall',
      boundary: '----TestBound',
    });
    assert.equal(contentType, 'multipart/form-data; boundary=----TestBound');
    const text = new TextDecoder().decode(body);
    assert.ok(text.includes('name="file"; filename="rec.wav"'));
    assert.ok(text.includes('Content-Type: audio/wav'));
    assert.ok(text.includes('RIFF'));
    assert.ok(text.includes('name="model"\r\n\r\nFunAudioLLM/SenseVoiceSmall'));
    assert.ok(text.endsWith('\r\n------TestBound--\r\n'));
  });

  it('transcribeAudioWithCloudAsr 在 Android 原生上传通道可用时直走 nativeUpload（跳过 FormData）', async () => {
    let capturedEndpoint = '';
    let capturedAuth = '';
    let capturedUri = '';
    const text = await transcribeAudioWithCloudAsr(
      { deepSeekApiKey: 'sk-full-mode-key' },
      'file:///cache/asr/rec-1.wav',
      {
        nativeUpload: async (params) => {
          capturedEndpoint = params.endpoint;
          capturedAuth = params.authHeader ?? '';
          capturedUri = params.fileUri;
          return JSON.stringify({ text: ' 完整模式语音识别成功 ' });
        },
      },
    );
    assert.equal(capturedEndpoint, 'https://api.deepseek.com/v1/tools/asr');
    assert.equal(capturedAuth, 'Bearer sk-full-mode-key');
    assert.equal(capturedUri, 'file:///cache/asr/rec-1.wav');
    assert.equal(text, '完整模式语音识别成功');
  });

  it('resolveDeepSeekTtsTarget 与 synthesizeSpeechWithDeepSeek 支持完整模式 DeepSeek API Key 且始终用 Bearer 鉴权', async () => {
    assert.deepEqual(
      resolveDeepSeekTtsTarget({
        baseURL: 'https://api.deepseek.com/v1',
        authToken: 'dsh_oauth_tok',
        asrBaseURL: 'https://api.deepseek.com/v1',
        asrApiKey: 'sk-speech-ds',
      }),
      { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-speech-ds' },
    );
    assert.deepEqual(
      resolveDeepSeekTtsTarget({
        deepSeekApiKey: 'sk-cred-ds',
      }),
      { baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-cred-ds' },
    );

    let sentAuth = '';
    let sentBody = '';
    const wav = await synthesizeSpeechWithDeepSeek(
      {
        baseURL: 'https://api.deepseek.com/v1',
        authToken: 'dsh_oauth_tok',
        deepSeekApiKey: 'sk-cred-ds',
      },
      '你好 **世界**',
      {
        fetchImpl: (async (_url, init) => {
          sentAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
          sentBody = String(init?.body ?? '');
          return new Response(new Uint8Array([82, 73, 70, 70, 0, 0]), { status: 200 });
        }) as typeof fetch,
      },
    );
    assert.equal(sentAuth, 'Bearer sk-cred-ds');
    assert.ok(sentBody.includes('"voice_id":"stella"'));
    assert.ok(sentBody.includes('"format":"wav"'));
    assert.equal(wav.byteLength, 6);
  });

  it('inspectWavHeader 与 repairWavHeaderBytes 自动修复流式 WAV 占位长度（规避 Android status=0x1）', () => {
    const makeWav = (opts: {
      riffSize: number;
      dataSize: number;
      payloadLen: number;
      extraChunk?: { id: string; body: Uint8Array };
    }): Uint8Array => {
      const enc = new TextEncoder();
      const extraPad = opts.extraChunk ? (opts.extraChunk.body.byteLength & 1) : 0;
      const extraTotal = opts.extraChunk ? 8 + opts.extraChunk.body.byteLength + extraPad : 0;
      const total = 12 + 24 + extraTotal + 8 + opts.payloadLen;
      const buf = new Uint8Array(total);
      let off = 0;
      buf.set(enc.encode('RIFF'), off);
      buf.set(encodeUint32LE(opts.riffSize), off + 4);
      buf.set(enc.encode('WAVE'), off + 8);
      off = 12;
      // fmt chunk (16 bytes)
      buf.set(enc.encode('fmt '), off);
      buf.set(encodeUint32LE(16), off + 4);
      buf[off + 8] = 1; // PCM
      buf[off + 10] = 1; // mono
      buf.set(encodeUint32LE(24_000), off + 12);
      buf.set(encodeUint32LE(48_000), off + 16);
      buf[off + 20] = 2;
      buf[off + 22] = 16;
      off += 24;
      if (opts.extraChunk) {
        buf.set(enc.encode(opts.extraChunk.id), off);
        buf.set(encodeUint32LE(opts.extraChunk.body.byteLength), off + 4);
        buf.set(opts.extraChunk.body, off + 8);
        off += 8 + opts.extraChunk.body.byteLength + extraPad;
      }
      buf.set(enc.encode('data'), off);
      buf.set(encodeUint32LE(opts.dataSize), off + 4);
      for (let i = 0; i < opts.payloadLen; i += 1) {
        buf[off + 8 + i] = (i * 7) & 0xff;
      }
      return buf;
    };

    const readU32 = (b: Uint8Array, o: number): number =>
      ((b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0);

    // 1. 0xFFFFFFFF 占位长度（典型 HTTP 流式 WAV）
    const streaming = makeWav({ riffSize: 0xffffffff, dataSize: 0xffffffff, payloadLen: 320 });
    const insp1 = inspectWavHeader(streaming, streaming.byteLength);
    assert.equal(insp1.kind, 'wav');
    if (insp1.kind === 'wav') {
      assert.equal(insp1.needsPatch, true);
      assert.equal(insp1.expectedRiffSize, streaming.byteLength - 8);
      assert.equal(insp1.expectedDataSize, 320);
    }
    const fixed1 = repairWavHeaderBytes(streaming);
    assert.equal(readU32(fixed1, 4), streaming.byteLength - 8);
    assert.equal(readU32(fixed1, 40), 320);
    assert.deepEqual(fixed1.slice(44), streaming.slice(44));

    // 2. 0 占位 + 前置奇数长度 LIST chunk（校验 RIFF 偶字节对齐）
    const withList = makeWav({
      riffSize: 0,
      dataSize: 0x7fffffff,
      payloadLen: 128,
      extraChunk: { id: 'LIST', body: new Uint8Array([1, 2, 3, 4, 5]) },
    });
    const fixed2 = repairWavHeaderBytes(withList);
    const insp2 = inspectWavHeader(fixed2, fixed2.byteLength);
    assert.equal(insp2.kind, 'wav');
    if (insp2.kind === 'wav') {
      assert.equal(insp2.needsPatch, false);
      assert.equal(readU32(fixed2, 4), fixed2.byteLength - 8);
      assert.equal(readU32(fixed2, insp2.dataSizeOffset), 128);
    }

    // 3. 已经合法的 WAV 保持原样不复制
    const valid = makeWav({ riffSize: 36 + 64, dataSize: 64, payloadLen: 64 });
    assert.equal(repairWavHeaderBytes(valid), valid);

    // 4. 识别 200 响应体里误带的 JSON 错误
    const jsonBytes = new TextEncoder().encode('  {"error":{"message":"quota exceeded"}}');
    assert.deepEqual(inspectWavHeader(jsonBytes, jsonBytes.byteLength), { kind: 'json' });
  });
});
