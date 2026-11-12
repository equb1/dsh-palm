import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { splitStableMarkdown } from '../app/src/ui/markdown/split';
import { nextRevealLength, safeRevealIndex } from '../app/src/ui/streaming/reveal';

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
});
