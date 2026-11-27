import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { splitStableMarkdown } from '../app/src/ui/markdown/split';
import { computeShareTableWeights } from '../app/src/ui/markdown/tableLayout';
import {
  easeOutCubic,
  nextRevealLength,
  nextWaveBoundary,
  safeMarkdownRevealIndex,
  safeRevealIndex,
  sliceTextWithWaves,
  splitFlowingTail,
  withColorAlpha,
} from '../app/src/ui/streaming/reveal';

describe('流式 Markdown · stable/tail', () => {
  it('没有空行时全部是 tail', () => {
    assert.deepEqual(splitStableMarkdown('第一段\n还在写'), { stable: '', tail: '第一段\n还在写' });
  });

  it('最后一个空行之后是 tail，stable 只保留已稳定块', () => {
    const text = '# 标题\n\n第一段\n\n第二段正在写';
    assert.deepEqual(splitStableMarkdown(text), {
      stable: '# 标题\n\n第一段',
      tail: '第二段正在写',
    });
  });

  it('code fence 里的空行不切', () => {
    const text = '前言\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n尾部';
    const result = splitStableMarkdown(text);
    assert.equal(result.tail, '尾部');
    assert.ok(result.stable.includes('const b = 2;'));
  });

  it('未闭合的 fence 不切', () => {
    const text = '前言\n\n```ts\nconst a = 1;\n\nconst b = 2;';
    assert.deepEqual(splitStableMarkdown(text), {
      stable: '前言',
      tail: '```ts\nconst a = 1;\n\nconst b = 2;',
    });
  });
});

describe('流式 Markdown · reveal', () => {
  it('正常积压按帧推进，至少 1 字符', () => {
    assert.ok(nextRevealLength(0, 5, 16) >= 1);
    assert.ok(nextRevealLength(0, 100, 16) > 1);
  });

  it('积压越大追赶越快', () => {
    const slow = nextRevealLength(0, 20, 16);
    const fast = nextRevealLength(0, 500, 16);
    assert.ok(fast > slow);
  });

  it('超大积压跳到尾部附近，不无限拖尾', () => {
    const next = nextRevealLength(0, 10_000, 16);
    assert.ok(next >= 9_760);
    assert.ok(next <= 10_000);
  });

  it('target 变短（replace）立即对齐', () => {
    assert.equal(nextRevealLength(500, 10, 16), 10);
  });

  it('UTF-16 代理对不被切开', () => {
    const text = 'a😀b';
    // 😀 占两个 code unit；切在它中间时退回到 a
    assert.equal(safeRevealIndex(text, 2), 1);
    assert.equal(safeRevealIndex(text, 3), 3);
  });

  it('流式揭示尾部避开孤立的半截 Markdown 符号，并保证不倒退停滞', () => {
    const text = '查看 **重点** 内容';
    // index=5 落在第二个 '*' 上，回退避开连续 '**' 前缀，减少星号闪现
    assert.equal(safeMarkdownRevealIndex(text, 5, 0), 3);
    // 若已推进到星号之后且无可回退空间，直接向前推进防止卡死
    assert.equal(safeMarkdownRevealIndex(text, 5, 4), 5);
  });

  it('splitFlowingTail 安全拆分流动前沿且不切裂代理对', () => {
    const { body, mid, tip } = splitFlowingTail('你好世界这是一段正在流式输出的文字😀结尾', 10);
    assert.equal(body + mid + tip, '你好世界这是一段正在流式输出的文字😀结尾');
    assert.ok(body.length > 0 && mid.length > 0 && tip.length > 0);
    // 零渐变时全归入 body
    assert.deepEqual(splitFlowingTail('完整文本', 0), { body: '完整文本', mid: '', tip: '' });
  });

  it('withColorAlpha 支持 hex / rgb / rgba 透明度转换', () => {
    assert.equal(withColorAlpha('#102030', 0.5), 'rgba(16, 32, 48, 0.50)');
    assert.equal(withColorAlpha('#abc', 0.3), 'rgba(170, 187, 204, 0.30)');
    assert.equal(withColorAlpha('rgb(10, 20, 30)', 0.68), 'rgba(10, 20, 30, 0.68)');
  });

  it('nextWaveBoundary 与 sliceTextWithWaves 按词组自然断句并无损拆分渐显波段', () => {
    const sample = 'Hello world streaming animation 测试自然断句，然后继续流畅输出！';
    const b1 = nextWaveBoundary(sample, 0);
    assert.ok(b1 > 4 && b1 <= sample.length);
    // 英文单词中间不会硬切
    const wordSample = 'internationalization works smoothly';
    const wb = nextWaveBoundary(wordSample, 0);
    assert.ok(wb >= 'internationalization'.length);

    const { solid, slices } = sliceTextWithWaves('一二三四五六七八九十', [
      { len: 3, alpha: 0.8 },
      { len: 2, alpha: 0.3 },
    ]);
    assert.equal(solid, '一二三四五');
    assert.deepEqual(slices, [
      { text: '六七八', alpha: 0.8 },
      { text: '九十', alpha: 0.3 },
    ]);
    assert.equal(easeOutCubic(0), 0);
    assert.equal(easeOutCubic(1), 1);
    assert.ok(easeOutCubic(0.5) > 0.8);
  });
});

describe('分享长图表格列宽权重 · computeShareTableWeights', () => {
  it('窄列与长正文列按视觉宽度比例分配且保留合理下限', () => {
    const weights = computeShareTableWeights(
      ['日期', '在职期间主张什么'],
      [
        ['9/25 法定节假日', '钱，1103 元（300%），当月工资一并发放，不以补休替代。'],
        ['9/26-27 休息日', '假，2 天补休，公司应优先安排倒休并在年底前兑现。'],
      ],
    );
    assert.equal(weights.length, 2);
    assert.ok(weights[0]! >= 10 && weights[0]! < weights[1]!);
    assert.ok(weights[1]! >= 30);
  });

  it('空表返回非零均分权重', () => {
    assert.deepEqual(computeShareTableWeights(['A', 'B', 'C'], []), [6, 6, 6]);
    assert.deepEqual(computeShareTableWeights(['单列'], [['x']]), [1]);
  });
});
