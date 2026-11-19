import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  attachmentBadgeColor,
  attachmentFormatLabel,
  attachmentImageUri,
  formatByteSize,
} from '../app/src/lib/attachments/preview';

describe('附件缩略图与文件卡片辅助函数', () => {
  it('规范化本地绝对路径、file:// 与 content:// 为可加载 URI', () => {
    assert.equal(attachmentImageUri('/data/user/0/app/files/workspace/uploads/a.jpg'), 'file:///data/user/0/app/files/workspace/uploads/a.jpg');
    assert.equal(attachmentImageUri('file:///tmp/b.png'), 'file:///tmp/b.png');
    assert.equal(attachmentImageUri('content://media/external/images/1'), 'content://media/external/images/1');
    assert.equal(attachmentImageUri('relative/path.png'), undefined);
    assert.equal(attachmentImageUri('   '), undefined);
  });

  it('识别常用文档格式并返回稳定标签与尺寸文案', () => {
    assert.equal(attachmentFormatLabel('1.申请书.doc'), 'word');
    assert.equal(attachmentFormatLabel('budget.xlsx'), '表格');
    assert.equal(attachmentFormatLabel('slides.pptx'), '演示');
    assert.equal(attachmentFormatLabel('contract.pdf'), 'pdf');
    assert.equal(attachmentFormatLabel('notes.md'), 'markdown');
    assert.equal(attachmentFormatLabel('untitled', 'application/msword', 'document'), 'word');
    assert.equal(attachmentFormatLabel('unknown', undefined, 'audio'), '音频');

    assert.equal(formatByteSize(512), '512B');
    assert.equal(formatByteSize(48128), '47KB');
    assert.equal(formatByteSize(1572864), '1.5MB');
    assert.equal(formatByteSize(undefined), undefined);

    assert.equal(attachmentBadgeColor('word', '#000'), '#2563EB');
    assert.equal(attachmentBadgeColor('markdown', '#3B82F6'), '#3B82F6');
  });
});
