import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  contrastRatio,
  isDarkResolvedTheme,
  isThemeMode,
  PALETTES,
  THEME_LABELS,
  THEME_MODE_ORDER,
  type ResolvedTheme,
} from '../app/src/ui/theme/presets';

describe('主题色板与碧海晴空校验', () => {
  it('所有预设主题支持枚举校验与中文展示名', () => {
    for (const mode of THEME_MODE_ORDER) {
      assert.equal(isThemeMode(mode), true);
      assert.ok(THEME_LABELS[mode].length > 0);
    }
    assert.equal(isThemeMode('unknown-theme'), false);
    assert.equal(isDarkResolvedTheme('seaside'), false);
    assert.equal(isDarkResolvedTheme('light'), false);
    assert.equal(isDarkResolvedTheme('deepy'), true);
    assert.equal(isDarkResolvedTheme('violet'), true);
    assert.equal(isDarkResolvedTheme('emerald'), true);
  });

  it('全部 6 套主题主正文对比度满足 WCAG AA (>= 4.5)', () => {
    const keys = Object.keys(PALETTES) as ResolvedTheme[];
    for (const key of keys) {
      const p = PALETTES[key];
      const textOnBg = contrastRatio(p.text, p.bg);
      const dimOnBg = contrastRatio(p.textDim, p.bg);
      assert.ok(textOnBg >= 7, `${key} 主文字在底色对比度应 >=7，实际 ${textOnBg.toFixed(2)}`);
      assert.ok(dimOnBg >= 4.5, `${key} 次级文字在底色对比度应 >=4.5，实际 ${dimOnBg.toFixed(2)}`);
    }
  });

  it('全部 6 套主题均有独立的按住说话 voiceHold 配色且提示文案可读', () => {
    const toHex = (color: string): string => {
      if (color.startsWith('#')) return color;
      const m = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      assert.ok(m, `unexpected color format: ${color}`);
      const h = (s: string): string => Number(s).toString(16).padStart(2, '0');
      return `#${h(m[1]!)}${h(m[2]!)}${h(m[3]!)}`;
    };

    const keys = Object.keys(PALETTES) as ResolvedTheme[];
    const signatures = new Set<string>();
    for (const key of keys) {
      const vh = PALETTES[key].voiceHold;
      assert.ok(vh, `${key} 缺少 voiceHold 色板`);
      const sig = `${vh.boxBg}|${vh.waveBar}|${vh.panelBg}|${vh.hint}`;
      assert.equal(signatures.has(sig), false, `${key} 的 voiceHold 配色与其他主题重复`);
      signatures.add(sig);

      const hintRatio = contrastRatio(vh.hint, toHex(vh.panelBg));
      const cancelHintRatio = contrastRatio(vh.cancelHint, toHex(vh.cancelPanelBg));
      assert.ok(hintRatio >= 4.5, `${key} voiceHold.hint 对比度应 >=4.5，实际 ${hintRatio.toFixed(2)}`);
      assert.ok(
        cancelHintRatio >= 4.5,
        `${key} voiceHold.cancelHint 对比度应 >=4.5，实际 ${cancelHintRatio.toFixed(2)}`,
      );
    }
    assert.equal(signatures.size, 6);
  });
});
