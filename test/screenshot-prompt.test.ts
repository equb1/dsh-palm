import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Store } from '../app/src/state/store';

describe('系统截屏感知与快捷附加状态流转', () => {
  it('noteScreenshotCaptured 记录截屏并支持手动忽略；attachRecentScreenshot 无 URI 时走相册降级', async () => {
    const store = new Store();
    store.noteScreenshotCaptured({ ts: 12345, name: 'Screenshot_1.png' });
    assert.equal(store.getSnapshot().recentScreenshot?.name, 'Screenshot_1.png');

    store.dismissScreenshotPrompt();
    assert.equal(store.getSnapshot().recentScreenshot, null);

    store.noteScreenshotCaptured({ ts: 22345 });
    const mode = await store.attachRecentScreenshot();
    assert.equal(mode, 'picker');
    assert.equal(store.getSnapshot().recentScreenshot, null);
  });
});
