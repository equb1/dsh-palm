import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  estimateVisualUnits,
  shouldCollapseUserText,
  USER_BUBBLE_COLLAPSE_LINES,
} from '../app/src/ui/chat/userBubbleCollapse';

describe('长用户消息气泡默认折叠判定', () => {
  it('短消息（1–4 行）保持完整展开，不显示折叠按钮', () => {
    assert.equal(USER_BUBBLE_COLLAPSE_LINES, 4);
    assert.equal(shouldCollapseUserText('你好，帮我查一下今天的天气'), false);
    assert.equal(shouldCollapseUserText('第一行\n第二行\n第三行\n第四行'), false);
    assert.equal(shouldCollapseUserText('Short English prompt for testing'), false);
  });

  it('超过 4 行的多行输入或长段落自动折叠', () => {
    assert.equal(shouldCollapseUserText('1\n2\n3\n4\n5'), true);
    const longChinese =
      '这是一段非常长的用户输入需求描述，包含多个步骤与背景上下文信息，用户在手机端粘贴或者通过语音输入了一大段话，如果不默认折叠会占据整屏甚至两屏高度，严重影响往下翻看助手回复的效率。';
    assert.ok(estimateVisualUnits(longChinese) > 156);
    assert.equal(shouldCollapseUserText(longChinese), true);

    const longEnglish =
      'Please analyze the attached architecture diagram and refactor the entire keyboard avoidance state machine, smooth scroll throttling, and long-session memory handling across Android Fabric without introducing any layout shift.';
    assert.equal(shouldCollapseUserText(longEnglish), true);
  });
});
