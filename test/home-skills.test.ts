import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  findHomeCapability,
  HOME_CAPABILITIES,
  visibleHomeCapabilities,
} from '../app/src/lib/homeSkills';

describe('首页能力胶囊注册表（WorkBuddy 风格）', () => {
  it('每个能力都有非空标签和提示词列表', () => {
    assert.ok(HOME_CAPABILITIES.length >= 4);
    const seenIds = new Set<string>();
    for (const cap of HOME_CAPABILITIES) {
      assert.ok(cap.id.length > 0);
      assert.ok(!seenIds.has(cap.id));
      seenIds.add(cap.id);
      assert.ok(cap.label.length > 0);
      assert.ok(cap.prompts.length >= 3);
      assert.equal(findHomeCapability(cap.id)?.id, cap.id);
    }
  });

  it('换一换分页窗口在总数非整倍时循环补齐且本页无重复', () => {
    const page0 = visibleHomeCapabilities(0, 4);
    const page1 = visibleHomeCapabilities(1, 4);
    assert.equal(page0.length, 4);
    assert.equal(page1.length, 4);
    assert.equal(new Set(page1.map((x) => x.id)).size, 4);
    assert.notDeepEqual(
      page0.map((x) => x.id),
      page1.map((x) => x.id),
    );
  });
});
