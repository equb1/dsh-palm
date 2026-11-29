import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { splitStableMarkdown } from '../app/src/ui/markdown/split';
import { computeShareTableWeights } from '../app/src/ui/markdown/tableLayout';
import {
  appendFadeChunks,
  CHUNK_FADE_DURATION_MS,
  clearRevealedLedgerForTest,
  computeTailFadeSpans,
  lookupRevealedLength,
  nextRevealLength,
  recordRevealedText,
  safeMarkdownRevealIndex,
  safeRevealIndex,
  sliceTailFadeSpansFromEnd,
  splitFlowingTail,
  stepVelocityReveal,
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

  it('速度阻尼显影：首包突发平滑缓启不整段弹出，大积压平滑加速', () => {
    const first = stepVelocityReveal({ cursor: 0, velocity: 0 }, 120, 16);
    // 首帧缓启，不一次吐出整行
    assert.ok(first.cursor > 0 && first.cursor < 2);
    assert.ok(first.velocity > 0);

    // 连续多帧推进后速率逐步抬升追平积压
    let state = first;
    for (let i = 0; i < 12; i += 1) {
      state = stepVelocityReveal(state, 200, 16);
    }
    assert.ok(state.velocity > first.velocity);
    assert.ok(state.cursor > 10 && state.cursor < 200);

    // 超大积压安全跳至尾部附近
    const jumped = stepVelocityReveal({ cursor: 0, velocity: 40 }, 10_000, 16);
    assert.ok(jumped.cursor >= 9_750 && jumped.cursor <= 10_000);
  });

  it('前沿 3 段墨尖拆分无字符丢失且不切开 emoji 代理对', () => {
    const sample = '这是一段平稳流动的中文回复😀测试';
    const segs = splitFlowingTail(sample, 9);
    assert.equal(segs.body + segs.mid + segs.soft + segs.tip, sample);
    assert.ok(segs.mid.length > 0 && segs.soft.length > 0 && segs.tip.length > 0);
    assert.equal(withColorAlpha('#102030', 0.48), 'rgba(16, 32, 48, 0.48)');
    assert.equal(withColorAlpha('rgb(10, 20, 30)', 0.22), 'rgba(10, 20, 30, 0.22)');
  });

  it('回合已显影台账：穿插思考或 blockId 改名后不重播旧正文，新正文段照常流入', () => {
    clearRevealedLedgerForTest();
    const firstPart = '我先检查一下配置文件里的关键字段。';
    recordRevealedText('turn-1', 'run1:live:0:b0', firstPart);

    // 同 blockId 与改名后的 msg blockId 均命中已显影长度
    assert.equal(lookupRevealedLength('turn-1', 'run1:live:0:b0', firstPart), firstPart.length);
    assert.equal(lookupRevealedLength('turn-1', 'run1:msg:0:b0', firstPart), firstPart.length);

    // 思考结束后新输出的第二段正文不误命中，返回 null 以便正常平滑流入
    const secondPart = '检查完毕，现在开始修改入口文件。';
    assert.equal(lookupRevealedLength('turn-1', 'run1:live:1:b0', secondPart), null);
  });

  it('Antigravity 原地柔光淡入：新到达片段独立渐显、大突发柔和错峰、超过 360ms 自动并入实色', () => {
    const c1 = appendFadeChunks([], 0, 6, 1000);
    const c2 = appendFadeChunks(c1, 6, 12, 1080);

    // 1080ms 时第一段已在渐显中段，第二段刚起淡
    const mid = computeTailFadeSpans(c2, 0, 12, 1080, CHUNK_FADE_DURATION_MS);
    assert.equal(mid.solidEnd, 0);
    assert.equal(mid.tailSpans.length, 2);
    assert.ok(mid.tailSpans[0]!.alpha > mid.tailSpans[1]!.alpha);

    // 1360ms 时第一段满 360ms 并入实色，只剩第二段在收尾
    const half = computeTailFadeSpans(mid.chunks, mid.solidEnd, 12, 1360, CHUNK_FADE_DURATION_MS);
    assert.equal(half.solidEnd, 6);
    assert.equal(half.tailSpans.length, 1);

    // 1500ms 时全部实色定格，tailSpans 为空
    const done = computeTailFadeSpans(half.chunks, half.solidEnd, 12, 1500, CHUNK_FADE_DURATION_MS);
    assert.equal(done.solidEnd, 12);
    assert.equal(done.tailSpans.length, 0);

    // 60 字大突发自动拆为多段柔和错峰（总错峰 <= 180ms）
    const burst = appendFadeChunks([], 0, 60, 2000);
    assert.ok(burst.length >= 3);
    assert.ok(burst[burst.length - 1]!.bornAt - burst[0]!.bornAt <= 180);

    // 末尾跨块/跨 token 反向切片保持总字符数守恒
    const sliced = sliceTailFadeSpansFromEnd(
      [
        { length: 5, alpha: 0.7 },
        { length: 4, alpha: 0.2 },
      ],
      6,
    );
    assert.deepEqual(sliced.slice, [
      { length: 2, alpha: 0.7 },
      { length: 4, alpha: 0.2 },
    ]);
    assert.deepEqual(sliced.remaining, [{ length: 3, alpha: 0.7 }]);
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
