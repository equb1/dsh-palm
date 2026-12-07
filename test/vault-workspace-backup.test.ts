import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { Turn } from '../app/src/protocol';
import {
  decodeSafWorkspaceFileName,
  encodeSafWorkspaceFileName,
  extractSessionWorkspacePaths,
  extractWorkspacePathsFromLightSessionJsons,
  extractZipWorkspaceRelPath,
  isSafeWorkspaceRelPath,
  isUtf8WorkspacePath,
  selectWorkspaceEntriesWithBudget,
  shouldSkipWorkspaceSegment,
} from '../app/src/lib/vaultWorkspaceCore';

const ROOT = join(__dirname, '..');

describe('vaultWorkspaceCore · 工作区文件提取、安全校验与体积预算', () => {
  it('从工具块、Markdown 超链接与行内代码提取去重的工作区路径', () => {
    const turns: Turn[] = [
      {
        id: 't1',
        role: 'assistant',
        status: 'done',
        createdAt: 1_700_000_000_000,
        blocks: [
          {
            kind: 'tool',
            id: 'b1',
            name: 'create_docx',
            state: 'done',
            summary: '生成文档',
            detail: '已生成 Word 文档 /workspace/docs/会议纪要.docx（3 个块，4.2 KB）',
          },
          {
            kind: 'text',
            id: 'b2',
            text:
              '已为你准备好 [报告](docs/会议纪要.docx)、[图表](/root/work/output/趋势.html) ' +
              '以及 `images/封面.png`，外部链接 [百度](https://baidu.com) 应被忽略。',
          },
        ],
      },
    ];

    const paths = extractSessionWorkspacePaths(turns);
    assert.deepEqual(paths.sort(), [
      'docs/会议纪要.docx',
      'images/封面.png',
      'output/趋势.html',
    ]);

    const fromJsons = extractWorkspacePathsFromLightSessionJsons([
      JSON.stringify({ id: 's1', turns }),
      '{bad-json',
    ]);
    assert.equal(fromJsons.has('docs/会议纪要.docx'), true);
    assert.equal(fromJsons.has('output/趋势.html'), true);
    assert.equal(fromJsons.has('images/封面.png'), true);
  });

  it('严格拒绝路径穿越、绝对路径与黑名单依赖/缓存目录', () => {
    assert.equal(isSafeWorkspaceRelPath('../secret.txt'), null);
    assert.equal(isSafeWorkspaceRelPath('docs/../../etc/passwd'), null);
    assert.equal(isSafeWorkspaceRelPath('node_modules/pkg/index.js'), null);
    assert.equal(isSafeWorkspaceRelPath('.git/config'), null);
    assert.equal(isSafeWorkspaceRelPath('project/__pycache__/a.pyc'), null);
    assert.equal(isSafeWorkspaceRelPath('backups/old.zip'), null);
    assert.equal(isSafeWorkspaceRelPath('docs/正常报告.docx'), 'docs/正常报告.docx');
    assert.equal(shouldSkipWorkspaceSegment('.hidden'), true);
    assert.equal(shouldSkipWorkspaceSegment('docs'), false);
  });

  it('按会话引用优先 + mtime 降序筛选，超单文件或总预算的如实记入 skipped', () => {
    const res = selectWorkspaceEntriesWithBudget(
      [
        { relPath: 'output/unreferenced-new.bin', size: 60, mtime: 500, referenced: false },
        { relPath: 'docs/referenced-old.docx', size: 50, mtime: 100, referenced: true },
        { relPath: 'docs/huge.mp4', size: 200, mtime: 900, referenced: true },
        { relPath: 'output/unreferenced-small.txt', size: 40, mtime: 300, referenced: false },
      ],
      { maxSingleBytes: 100, maxTotalBytes: 100 },
    );

    assert.deepEqual(
      res.selected.map((item) => item.relPath),
      ['docs/referenced-old.docx', 'output/unreferenced-small.txt'],
    );
    assert.equal(res.totalBytes, 90);
    assert.deepEqual(res.skipped, [
      { relPath: 'docs/huge.mp4', size: 200, reason: 'too-large' },
      { relPath: 'output/unreferenced-new.bin', size: 60, reason: 'budget-exceeded' },
    ]);
  });

  it('SAF 工作区文件名双向编解码支持中文与多级子目录，并防御非法输入', () => {
    const encoded = encodeSafWorkspaceFileName('docs/2026 年度总结 & 计划.docx');
    assert.ok(encoded && encoded.startsWith('ws__'));
    assert.equal(decodeSafWorkspaceFileName(encoded), 'docs/2026 年度总结 & 计划.docx');
    assert.equal(decodeSafWorkspaceFileName('ws__..%2Fevil.txt'), null);
    assert.equal(decodeSafWorkspaceFileName('light_abc.json'), null);
    assert.equal(extractZipWorkspaceRelPath('workspace/docs/报告.docx'), 'docs/报告.docx');
    assert.equal(extractZipWorkspaceRelPath('workspace/../evil.docx'), null);
    assert.equal(isUtf8WorkspacePath('output/report.html'), true);
    assert.equal(isUtf8WorkspacePath('docs/report.docx'), false);
  });
});

describe('备份链路源码守卫', () => {
  it('vaultSync.native.ts 不得对 ./vaultSync 做 runtime 值导入（防 Metro 循环白屏）', async () => {
    const src = await readFile(join(ROOT, 'app/src/lib/vaultSync.native.ts'), 'utf8');
    assert.doesNotMatch(src, /^import\s+\{[^}]*\}\s+from\s+['"]\.\/vaultSync['"]/m);
    assert.match(src, /from\s+['"]\.\/vaultWorkspaceCore['"]/);
  });

  it('store.ts hydrateRestoredLightCacheFromDisk 兼容 light/ 与 light_ 前缀', async () => {
    const src = await readFile(join(ROOT, 'app/src/state/store.ts'), 'utf8');
    assert.match(src, /!key\.startsWith\('light\/'\)\s*&&\s*!key\.startsWith\('light_'\)/);
  });

  it('VaultScreen 提供包含生成文件开关，GeneratedFilesSheet 显示文件缺失文案', async () => {
    const vaultSrc = await readFile(join(ROOT, 'app/src/ui/settings/VaultScreen.tsx'), 'utf8');
    const sheetSrc = await readFile(join(ROOT, 'app/src/ui/GeneratedFilesSheet.tsx'), 'utf8');
    assert.match(vaultSrc, /包含会话生成的文件/);
    assert.match(vaultSrc, /includeWorkspaceFiles/);
    assert.match(sheetSrc, /文件缺失/);
  });
});
