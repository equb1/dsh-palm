import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveSpeechSupported, Store } from '../app/src/state/store';

describe('全模式原生语音输入（SpeechRecognizer + ASR 兜底）', () => {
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
});
