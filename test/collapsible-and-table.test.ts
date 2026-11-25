import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS,
  computeRevealDurationMs,
  initialCollapsiblePhase,
  isCollapsibleClipped,
  isCollapsibleMounted,
  isCollapsibleSteadyOpen,
  nextSuppressAutoScrollUntil,
  reduceCollapsibleOpen,
  shouldSuppressAutoScroll,
  shouldSyncLiveContent,
} from '../app/src/ui/chat/collapsibleMotion';
import { highlight, highlightLines } from '../app/src/ui/syntax';
import {
  computeColumnOffsets,
  computeColumnWidths,
  computeVisibleColumnRange,
} from '../app/src/ui/markdown/tableLayout';

describe('A2 · 折叠动画状态机与防追底抢滚动节流', () => {
  it('覆盖 closed -> measuring -> expanding -> open -> collapsing -> closed 及快速打断反向切换', () => {
    assert.equal(initialCollapsiblePhase(false), 'closed');
    assert.equal(initialCollapsiblePhase(true), 'open');

    const measuring = reduceCollapsibleOpen('closed', true, 0);
    assert.equal(measuring, 'measuring');
    assert.equal(isCollapsibleMounted(measuring), true);
    assert.equal(isCollapsibleClipped(measuring), true);
    assert.equal(isCollapsibleSteadyOpen(measuring), false);
    assert.equal(shouldSyncLiveContent(true, measuring), false);

    // 未完成测量时快速收起，直接回 closed 不残留挂载
    assert.equal(reduceCollapsibleOpen('measuring', false, 0), 'closed');

    // 稳态展开后允许实时同步流式思考文本，且收起时进 collapsing
    assert.equal(shouldSyncLiveContent(true, 'open'), true);
    const collapsing = reduceCollapsibleOpen('open', false, 240);
    assert.equal(collapsing, 'collapsing');
    assert.equal(isCollapsibleClipped(collapsing), true);

    // 收起动画途中断开重新点击展开 -> 立刻切回 expanding
    assert.equal(reduceCollapsibleOpen('collapsing', true, 240), 'expanding');
  });

  it('展开/收起动画时长限制在平滑区间且受高度比例调节', () => {
    const shortExpand = computeRevealDurationMs(60, 'expand');
    const tallExpand = computeRevealDurationMs(1200, 'expand');
    const shortCollapse = computeRevealDurationMs(60, 'collapse');
    const tallCollapse = computeRevealDurationMs(1200, 'collapse');

    assert.ok(shortExpand >= 180 && tallExpand <= 260);
    assert.ok(shortCollapse >= 160 && tallCollapse <= 220);
    assert.ok(tallExpand >= shortExpand);
  });

  it('手动展开/收起卡片期间抑制 FlatList 自动追底，仅 force 强制滚底不受限', () => {
    const t0 = 1_000_000;
    const suppressUntil = nextSuppressAutoScrollUntil(t0);
    assert.equal(suppressUntil, t0 + COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS);
    assert.equal(shouldSuppressAutoScroll(t0 + 100, suppressUntil, false), true);
    assert.equal(shouldSuppressAutoScroll(t0 + 100, suppressUntil, true), false);
    assert.equal(shouldSuppressAutoScroll(suppressUntil + 1, suppressUntil, false), false);
  });
});

describe('P1-3 · 代码逐行高亮拆行与宽表列宽/标尺布局', () => {
  it('highlight 与 highlightLines 支持 rust/kotlin/sql/diff 并保持跨行注释语法连续', () => {
    const rustToks = highlight('pub fn main() { let x = Some(42); }', 'rust');
    assert.ok(rustToks.some((t) => t.kind === 'keyword' && t.text === 'pub'));
    assert.ok(rustToks.some((t) => t.kind === 'literal' && t.text === 'Some'));

    const sqlToks = highlight("SELECT id FROM users WHERE name = 'alice'", 'sql');
    assert.ok(sqlToks.some((t) => t.kind === 'keyword' && t.text === 'SELECT'));
    assert.ok(sqlToks.some((t) => t.kind === 'string' && t.text === "'alice'"));

    const diffToks = highlight('@@ -1,2 +1,2 @@\n-old\n+new', 'diff');
    assert.ok(diffToks.some((t) => t.kind === 'tag' && t.text.startsWith('+new')));

    const multiline = highlightLines('/* line 1\nline 2 */\nconst ok = true;', 'ts');
    assert.equal(multiline.length, 3);
    assert.equal(multiline[0]?.[0]?.kind, 'comment');
    assert.equal(multiline[1]?.[0]?.kind, 'comment');
    assert.ok(multiline[2]?.some((t) => t.kind === 'keyword' && t.text === 'const'));
  });

  it('computeColumnWidths 与 computeVisibleColumnRange 按内容配比并精确追踪横向可视列段', () => {
    const header = ['状态', '模块说明', '耗时', '缓存命中率', '详细错误堆栈说明'];
    const rows = [
      ['成功', '轻量本地引擎消息分发层', '1.2s', '84.5%', '正常执行完成，无任何堆栈异常'],
      ['失败', '网关鉴权', '0.4s', '0%', 'Error: connection refused at 127.0.0.1:8788 /api/sessions/prompt'],
    ];
    const widths = computeColumnWidths(header, rows, 12);
    assert.equal(widths.length, 5);
    assert.ok(widths[4]! > widths[0]!);
    assert.ok(widths[0]! >= 76 && widths[4]! <= 256);

    const offsets = computeColumnOffsets(widths);
    assert.equal(offsets[0], 0);
    assert.equal(offsets[1], widths[0]);

    const startRange = computeVisibleColumnRange(0, 260, widths);
    assert.equal(startRange.startCol, 1);
    assert.equal(startRange.leftHidden, false);
    assert.equal(startRange.rightHidden, true);

    const endScroll = widths.reduce((a, b) => a + b, 0) - 260;
    const endRange = computeVisibleColumnRange(endScroll, 260, widths);
    assert.equal(endRange.endCol, 5);
    assert.equal(endRange.leftHidden, true);
    assert.equal(endRange.rightHidden, false);
    assert.equal(endRange.ratio, 1);
  });
});
