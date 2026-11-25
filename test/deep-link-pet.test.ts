import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Store } from '../app/src/state/store';

describe('P1-2 · 桌宠悬浮窗深链路由（不误关活跃会话）', () => {
  it('action=resume / screenshot / voice 均保留活跃会话并触发对应焦点/附件/语音动作', async () => {
    const store = new Store();
    const attachedCalls: Array<Array<{ uri?: string; name?: string; mime?: string }>> = [];
    const internal = store as unknown as {
      patch: (next: Partial<ReturnType<Store['getSnapshot']>>) => void;
      attachFiles: (sources: Array<{ uri?: string; name?: string; mime?: string }>) => Promise<void>;
    };
    internal.attachFiles = async (sources) => {
      attachedCalls.push(sources);
    };
    internal.patch({
      view: 'settings',
      currentId: 'session-active-1',
      composerFocusNonce: 0,
      composerVoiceNonce: 0,
    });

    await store.handleWidgetDeepLink('dshpalm://session?source=pet_float&action=resume');
    assert.equal(store.getSnapshot().view, 'main');
    assert.equal(store.getSnapshot().currentId, 'session-active-1');

    await store.handleWidgetDeepLink(
      'dshpalm://session?source=pet_float&action=screenshot&file=file%3A%2F%2F%2Ftmp%2Fpet-shot-1.png',
    );
    assert.equal(store.getSnapshot().currentId, 'session-active-1');
    assert.equal(store.getSnapshot().composerFocusNonce, 1);
    assert.equal(attachedCalls.length, 1);
    assert.equal(attachedCalls[0]?.[0]?.uri, 'file:///tmp/pet-shot-1.png');

    await store.handleWidgetDeepLink('dshpalm://session?source=pet_float&action=voice');
    assert.equal(store.getSnapshot().currentId, 'session-active-1');
    assert.equal(store.getSnapshot().composerVoiceNonce, 1);

    await store.handleWidgetDeepLink('dshpalm://session?source=widget&newChat=true');
    assert.equal(store.getSnapshot().currentId, null);
    assert.equal(store.getSnapshot().composerFocusNonce, 2);
  });
});
