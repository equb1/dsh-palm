import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  computeBehindDecay,
  extractThinkingFirstLine,
  fluidTickerText,
  stepMonotonicScrollY,
  StreamPacer,
  THINKING_FLUID_CUT_STEP,
  THINKING_TICKER_MAX_CHARS,
  THINKING_TICKER_ROWS,
  updateAdaptiveSettle,
} from '../app/src/ui/chat/thinkingTickerLogic';

describe('dsh-Go 风格 3 行连续滚动思考窗纯逻辑（thinkingTickerLogic）', () => {
  it('StreamPacer：把突发大块 SSE 文本平滑化为匀速流并在 MAX_LAG 内追平', () => {
    const pacer = new StreamPacer(0);
    assert.equal(pacer.shown, 0);
    assert.equal(pacer.caughtUp(120), false);

    // 模拟 120 字符一次突发到达，按 60fps 推进
    const steps: number[] = [];
    for (let i = 0; i < 60; i++) {
      pacer.advance(1 / 60, 120);
      steps.push(pacer.shown);
    }

    // 第一帧不会一口气瞬跳到 120，而是平滑推进
    assert.ok(steps[0]! > 0 && steps[0]! < 20, `首帧推进应平滑，实际为 ${steps[0]}`);
    // 单调递增且 1 秒内（远超 MAX_LAG=0.35s）必然追平
    for (let i = 1; i < steps.length; i++) {
      assert.ok(steps[i]! >= steps[i - 1]!);
    }
    assert.equal(pacer.caughtUp(120), true);
    assert.equal(pacer.shown, 120);
  });

  it('StreamPacer：维持 MIN_RATE 最低流速且支持 reset 与目标缩短保护', () => {
    const pacer = new StreamPacer(10);
    // 慢模型只多来了 5 个字符，按 0.1s 步进至少以 MIN_RATE (24 chars/s) 推进 -> >= 2 字符
    pacer.advance(0.1, 15);
    assert.ok(pacer.shown >= 12);
    pacer.advance(0.5, 15);
    assert.equal(pacer.shown, 15);

    // 文本重置变短时正确回退
    pacer.reset(3);
    assert.equal(pacer.shown, 3);
    assert.equal(pacer.caughtUp(3), true);
  });

  it('fluidTickerText：清洗加粗、末尾孤立星号与连续空行，超限按 600 字步长换行对齐粘性截断', () => {
    assert.equal(THINKING_TICKER_ROWS, 3);
    const cleaned = fluidTickerText('  **步骤一**\n\n\n  检查配置  \n\n步骤二 *');
    assert.equal(cleaned, '步骤一\n检查配置  \n步骤二 ');

    // 构造超过 2000 字符的多行长思考，验证相邻追加字数落入同一 600 字步长时截断起点完全稳定
    const line = '分析当前会话详情页滚动与思考渲染链路。\n';
    let longText = '';
    let idx = 0;
    while (longText.length <= THINKING_TICKER_MAX_CHARS + 120) {
      longText += `${idx++}: ${line}`;
    }
    const baseWindow = fluidTickerText(longText);
    const grownWindow = fluidTickerText(`${longText}新增尾部十个字`);

    assert.ok(baseWindow.length < longText.length);
    assert.ok(baseWindow.length >= THINKING_TICKER_MAX_CHARS - THINKING_FLUID_CUT_STEP);
    // 同一步长内追加字符时，头部前缀保持一字不差（避免末尾 3 行反复重折行）
    assert.equal(grownWindow, `${baseWindow}\n新增尾部十个字`);
  });

  it('extractThinkingFirstLine：提取首条非空有效行并去掉粗体星号与超长截断', () => {
    assert.equal(extractThinkingFirstLine('\n\n  **定位渲染瓶颈** \n第二行'), '定位渲染瓶颈');
    assert.equal(extractThinkingFirstLine('   \n  \t '), '');
    const longLine = 'A'.repeat(200);
    assert.equal(extractThinkingFirstLine(longLine, 50).length, 50);
  });

  it('updateAdaptiveSettle 与 computeBehindDecay：自适应时间常数被钳制在 [0.09, 0.45] 且平滑归零', () => {
    // 极快连续换行 -> 逼近下限 0.09s
    let fast = 0.22;
    for (let i = 0; i < 10; i++) fast = updateAdaptiveSettle(fast, 0.05);
    assert.ok(fast >= 0.09 && fast <= 0.11);

    // 极慢思考 -> 钳制上限 0.45s
    let slow = 0.22;
    for (let i = 0; i < 10; i++) slow = updateAdaptiveSettle(slow, 3.0);
    assert.equal(slow, 0.45);

    // 指数衰减单调收敛且低于 0.25px 干净归零
    let behind = 19;
    const prev = behind;
    behind = computeBehindDecay(behind, 0.05, 0.22);
    assert.ok(behind < prev && behind > 0);
    assert.equal(computeBehindDecay(0.24, 0.016, 0.22), 0);
    assert.equal(computeBehindDecay(19, 3.0, 0.22), 0);
  });

  it('stepMonotonicScrollY：top-anchored 滚动位移严格单调递减（只向上滑、绝不回拽抽搐）', () => {
    let y = 0;
    // 连续新增多行：targetY 从 -19 逐步推进到 -38、-57
    const targets = [-19, -19, -19, -38, -38, -57, -57, -57, -57, -57];
    for (const target of targets) {
      const next = stepMonotonicScrollY(y, target, 1 / 60, 0.22, 57);
      assert.ok(next <= y, `位移只能单调向上（<= ${y}），不能回拽到 ${next}`);
      assert.ok(next >= target, `位移不能越过目标 ${target}，实际 ${next}`);
      y = next;
    }
    // 大块突发一次落后 200px：先钳制滞后在 57px 内再单向滑向目标
    const burst = stepMonotonicScrollY(-57, -260, 1 / 60, 0.22, 57);
    assert.ok(burst < -57 && burst >= -260 && -burst >= 260 - 57);
  });
});
