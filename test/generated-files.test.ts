/**
 * 生成文件面板解析（P0 1.5）：从工具结果里拿 relPath/name/mime/kind，
 * 去重、跳过失败/被截断的结果，中文/空格/#/% 路径都要能认。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Block, Turn } from '../app/src/protocol';
import {
  collectGeneratedFiles,
  generatedFilesFromWorkspace,
  looksLikeWorkspaceFileRef,
  normalizeWorkspaceRelPath,
} from '../app/src/lib/generatedFiles';

type ToolBlock = Extract<Block, { kind: 'tool' }>;

let blockSeq = 0;

function tool(name: string, detail: string | undefined, state: ToolBlock['state'] = 'done'): ToolBlock {
  blockSeq += 1;
  return {
    kind: 'tool',
    id: `tool-${blockSeq}`,
    name,
    summary: name,
    state,
    ...(detail !== undefined ? { detail } : {}),
  };
}

function turn(blocks: Block[]): Turn {
  return {
    id: `turn-${blockSeq}`,
    role: 'assistant',
    createdAt: blockSeq,
    status: 'done',
    blocks,
  };
}

describe('collectGeneratedFiles', () => {
  it('解析 docx / xlsx / image / write_file，保留中文/空格/#/% 路径', () => {
    const files = collectGeneratedFiles([
      turn([
        tool(
          'create_docx',
          '已生成 Word 文档 /workspace/docs/会议 纪要 _1 100_.docx（3 个块，2.1 KB）',
        ),
        tool(
          'create_xlsx',
          '已生成 Excel /workspace/docs/报销 单 #2 50%.xlsx（1 个工作表，3 行，4.0 KB）',
        ),
        tool(
          'generate_image',
          '已生成图片 /workspace/images/猫 图 #1 90%.jpg（512×512，12.5 KB；渠道改写后的 prompt：a cat）',
        ),
        tool('write_file', '已写入 /workspace/notes/会议 记录 #1 100%.md（120 字符）'),
      ]),
    ]);

    assert.deepEqual(
      files.map((file) => [file.relPath, file.kind]),
      [
        ['docs/会议 纪要 _1 100_.docx', 'docx'],
        ['docs/报销 单 #2 50%.xlsx', 'xlsx'],
        ['images/猫 图 #1 90%.jpg', 'image'],
        ['notes/会议 记录 #1 100%.md', 'file'],
      ],
    );
    assert.equal(files[0]?.name, '会议 纪要 _1 100_.docx');
    assert.equal(files[0]?.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.equal(files[2]?.mime, 'image/jpeg');
    assert.equal(files[3]?.mime, 'text/markdown');
  });

  it('同一路径只留一次（后生成的覆盖前一条）', () => {
    const files = collectGeneratedFiles([
      turn([
        tool('create_docx', '已生成 Word 文档 /workspace/docs/周报.docx（1 个块，1.0 KB）'),
        tool('create_docx', '已生成 Word 文档 /workspace/docs/周报.docx（2 个块，1.5 KB）'),
      ]),
      turn([
        tool('create_docx', '已生成 Word 文档 /workspace/docs/周报.docx（3 个块，2.0 KB）'),
      ]),
    ]);
    assert.equal(files.length, 1);
    assert.equal(files[0]?.relPath, 'docs/周报.docx');
  });

  it('失败 / 被拒绝的工具块跳过', () => {
    const files = collectGeneratedFiles([
      turn([
        tool('create_docx', '[错误] blocks 为空', 'error'),
        tool('generate_image', '[已拒绝] 用户拒绝了这次操作', 'error'),
        tool('create_xlsx', '已生成 Excel /workspace/docs/好.xlsx（1 个工作表，1 行，2 KB）', 'running'),
        tool('create_xlsx', '已生成 Excel /workspace/docs/成功.xlsx（1 个工作表，1 行，2 KB）'),
      ]),
    ]);
    assert.deepEqual(files.map((file) => file.relPath), ['docs/成功.xlsx']);
  });

  it('结果被 clip 且路径不完整时跳过（没有 `（` 边界）', () => {
    const clipped = `已生成 Word 文档 /workspace/docs/${'很长的文件名'.repeat(30)}…`;
    const files = collectGeneratedFiles([
      turn([tool('create_docx', clipped)]),
      turn([
        // detail 被截断，但路径在 `（` 之前完整：仍可保留
        tool(
          'create_xlsx',
          `已生成 Excel /workspace/docs/完整.xlsx（1 个工作表，${'数据'.repeat(200)}…`,
        ),
      ]),
    ]);
    assert.deepEqual(files.map((file) => file.relPath), ['docs/完整.xlsx']);
  });

  it('忽略非生成工具、缺 detail 和越界路径', () => {
    const files = collectGeneratedFiles([
      turn([
        tool('bash', '已写入 /workspace/evil.txt（1 字符）'),
        tool('create_docx', undefined),
        tool('create_docx', '已生成 Word 文档 /workspace/../evil.docx（1 个块）'),
        tool('create_docx', '已生成 Word 文档 /tmp/outside.docx（1 个块）'),
      ]),
    ]);
    assert.deepEqual(files, []);
  });

  it('完整引擎 /root/work 与 full tool 名称也能识别', () => {
    const files = collectGeneratedFiles([
      turn([
        tool('write', 'Wrote file /root/work/docs/完整 报告 #1.docx'),
        tool('edit', 'updated /root/work/src/app.ts'),
        tool('create_pptx', '已生成 PPT /root/work/deck/汇报.pptx'),
      ]),
    ]);
    assert.deepEqual(
      files.map((file) => [file.relPath, file.kind]),
      [
        ['docs/完整 报告 #1.docx', 'docx'],
        ['src/app.ts', 'file'],
        ['deck/汇报.pptx', 'pptx'],
      ],
    );
  });

  it('normalizeWorkspaceRelPath：三种根、scheme 与相对路径统一，拒绝越界与外链', () => {
    assert.equal(normalizeWorkspaceRelPath('/workspace/a/b.docx'), 'a/b.docx');
    assert.equal(normalizeWorkspaceRelPath('/root/work/a/b.docx'), 'a/b.docx');
    assert.equal(normalizeWorkspaceRelPath('files/workspace/a/b.docx'), 'a/b.docx');
    assert.equal(normalizeWorkspaceRelPath('workspace/a/b.docx'), 'a/b.docx');
    assert.equal(normalizeWorkspaceRelPath('./a/b.docx'), 'a/b.docx');
    assert.equal(normalizeWorkspaceRelPath('file:///workspace/docs/方案.docx'), 'docs/方案.docx');
    assert.equal(normalizeWorkspaceRelPath('sandbox:/root/work/docs/方案.docx?download=1'), 'docs/方案.docx');
    assert.equal(normalizeWorkspaceRelPath('dshfile://docs/%E6%B5%8B%E8%AF%95.xlsx'), 'docs/测试.xlsx');
    assert.equal(normalizeWorkspaceRelPath('https://example.com/a/b.docx'), null);
    assert.equal(normalizeWorkspaceRelPath('/workspace/../evil.docx'), null);
    assert.equal(normalizeWorkspaceRelPath('/workspace/a//b.docx'), null);
    assert.equal(normalizeWorkspaceRelPath('/tmp/outside.docx'), null);
  });

  it('looksLikeWorkspaceFileRef：识别正文工作区文档路径，排除代码符号', () => {
    assert.equal(
      looksLikeWorkspaceFileRef('docs/在职仲裁方案与取舍.docx'),
      'docs/在职仲裁方案与取舍.docx',
    );
    assert.equal(
      looksLikeWorkspaceFileRef('/workspace/docs/解除劳动合同通知书_模板.docx'),
      'docs/解除劳动合同通知书_模板.docx',
    );
    assert.equal(looksLikeWorkspaceFileRef('report.xlsx'), 'report.xlsx');
    assert.equal(looksLikeWorkspaceFileRef('package.json'), null);
    assert.equal(looksLikeWorkspaceFileRef('user.name'), null);
    assert.equal(looksLikeWorkspaceFileRef('foo.ts'), null);
  });

  it('工作区列表兜底：只取文件，按 mtime 最新优先', () => {
    const files = generatedFilesFromWorkspace(
      '/docs',
      [
        { name: 'old.md', kind: 'file', size: 10, mtime: 100 },
        { name: 'new.png', kind: 'file', size: 20, mtime: 300 },
        { name: 'sub', kind: 'dir', size: 0, mtime: 400 },
      ],
    );
    assert.deepEqual(
      files.map((file) => [file.relPath, file.kind, file.name]),
      [
        ['docs/new.png', 'image', 'new.png'],
        ['docs/old.md', 'file', 'old.md'],
      ],
    );
  });

  it('normalizeWorkspaceRelPath 解码无协议前缀的中文 URL 编码路径并剥离 hash/query', () => {
    assert.equal(
      normalizeWorkspaceRelPath('docs/%E6%82%B2%E6%83%A8%E4%B8%96%E7%95%8C_%E8%B5%84%E6%96%99%E6%B1%87%E7%BC%96.md#intro'),
      'docs/悲惨世界_资料汇编.md',
    );
    assert.equal(
      normalizeWorkspaceRelPath('./%E6%82%B2%E6%83%A8%E4%B8%96%E7%95%8C_%E8%B5%84%E6%96%99%E6%B1%87%E7%BC%96.docx?v=1'),
      '悲惨世界_资料汇编.docx',
    );
    assert.equal(
      normalizeWorkspaceRelPath('file://localhost/root/work/docs/a%20b.docx'),
      'docs/a b.docx',
    );
  });
});
