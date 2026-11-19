import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Preset } from '../app/src/protocol';
import { shouldShowComposerPresets } from '../app/src/ui/composerPresets';

const SAMPLE: Preset[] = [
  {
    id: 'standard',
    version: '1.0',
    name: '标准',
    glyph: '●',
    tagline: '默认助手',
    builtin: true,
    contract: { tools: [], net: 'allow' },
    modelPolicy: { prefer: 'standard' },
  },
];

describe('输入栏预设胶囊显示控制', () => {
  it('轻模式下固定隐藏冗余的「预设 · 轻引擎」按钮', () => {
    assert.equal(shouldShowComposerPresets('light', SAMPLE), false);
    assert.equal(shouldShowComposerPresets('light', []), false);
  });

  it('完整与远程电脑模式下在有预设时正常显示', () => {
    assert.equal(shouldShowComposerPresets('proot', SAMPLE), true);
    assert.equal(shouldShowComposerPresets('remote', SAMPLE), true);
    assert.equal(shouldShowComposerPresets('proot', []), false);
  });
});
