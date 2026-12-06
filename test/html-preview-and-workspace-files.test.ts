import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import type { WorkspaceEntry } from '../app/src/protocol';
import {
  extractHtmlTitle,
  isHtmlFilePath,
  looksLikeHtmlCodeBlock,
  suggestHtmlSaveName,
} from '../app/src/lib/htmlPreview';
import { generatedFileFromRelPath, generatedFileLabel } from '../app/src/lib/generatedFiles';
import {
  classifyWorkspaceEntry,
  filterAndSortWorkspaceEntries,
  friendlyDirTitle,
  isSystemOrHiddenEntry,
  parentWorkspacePath,
} from '../app/src/lib/workspaceFilesLogic';

describe('应用内 HTML 预览 · 识别与标题提取', () => {
  it('准确识别 HTML 文件路径、代码块并提取中文 <title>', () => {
    assert.equal(isHtmlFilePath('docs/mahjong.html'), true);
    assert.equal(isHtmlFilePath('/workspace/card.HTM?v=1'), true);
    assert.equal(isHtmlFilePath('notes.md'), false);
    assert.equal(isHtmlFilePath('index.html.bak'), false);

    const sampleHtml = '<!DOCTYPE html><html lang="zh-CN"><head><title>北京麻将规则卡</title></head><body><h1>规则</h1></body></html>';
    assert.equal(looksLikeHtmlCodeBlock('html', sampleHtml), true);
    assert.equal(looksLikeHtmlCodeBlock('', sampleHtml), true);
    assert.equal(looksLikeHtmlCodeBlock('ts', 'const a = 1;'), false);
    assert.equal(extractHtmlTitle(sampleHtml, 'fallback'), '北京麻将规则卡');
    assert.equal(extractHtmlTitle('<div>无标题</div>', 'card.html'), 'card.html');
    assert.equal(suggestHtmlSaveName('北京麻将规则卡'), '北京麻将规则卡.html');
    assert.equal(suggestHtmlSaveName('a/b:c*d.html'), 'a_b_c_d.html');

    const generated = generatedFileFromRelPath('/workspace/docs/北京麻将规则卡.html');
    assert.ok(generated);
    assert.equal(generated.kind, 'html');
    assert.equal(generatedFileLabel(generated.kind), 'HTML');
  });

  it('源码守卫：App、MarkdownView、GeneratedFilesSheet、FilesScreen 均已接入应用内 HTML 预览', () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'app/App.tsx'), 'utf8');
    assert.ok(
      appSrc.includes('<InAppHtmlModal />') && appSrc.includes('htmlPreviewOpen'),
      'App.tsx 必须挂载 InAppHtmlModal 并接入返回键优先关闭',
    );

    const mdSrc = readFileSync(resolve(process.cwd(), 'app/src/ui/MarkdownView.tsx'), 'utf8');
    assert.ok(
      mdSrc.includes('looksLikeHtmlCodeBlock') &&
        mdSrc.includes('store.openHtmlPreview(') &&
        mdSrc.includes('store.openWorkspaceHtml('),
      'MarkdownView 必须支持 HTML 代码块一键预览及工作区 HTML 链接应用内预览',
    );

    const sheetSrc = readFileSync(resolve(process.cwd(), 'app/src/ui/GeneratedFilesSheet.tsx'), 'utf8');
    assert.ok(
      sheetSrc.includes('store.openWorkspaceHtml('),
      'GeneratedFilesSheet 点击 HTML 文件必须直接在应用内预览',
    );
  });
});

describe('工作区文件管理 · 杂乱治理、逐级回退与平滑交互', () => {
  it('parentWorkspacePath 逐级向上回退，根目录返回 null', () => {
    assert.equal(parentWorkspacePath('/docs/reports/2026'), '/docs/reports');
    assert.equal(parentWorkspacePath('/docs/reports'), '/docs');
    assert.equal(parentWorkspacePath('/docs'), '/');
    assert.equal(parentWorkspacePath('/'), null);
  });

  it('默认隐藏系统/缓存项，根目录按语义整理且 uploads 降权排后', () => {
    const entries: WorkspaceEntry[] = [
      { name: '.dsh', kind: 'dir', size: 0, mtime: 500 },
      { name: 'node_modules', kind: 'dir', size: 0, mtime: 600 },
      { name: 'uploads', kind: 'dir', size: 0, mtime: 900 },
      { name: 'docs', kind: 'dir', size: 0, mtime: 400 },
      { name: 'my-project', kind: 'dir', size: 0, mtime: 700 },
      { name: 'old.txt', kind: 'file', size: 120, mtime: 100 },
      { name: '北京麻将规则卡.html', kind: 'file', size: 5400, mtime: 800 },
    ];

    assert.equal(isSystemOrHiddenEntry('.git'), true);
    assert.equal(isSystemOrHiddenEntry('node_modules'), true);
    assert.equal(isSystemOrHiddenEntry('docs'), false);

    const hidden = filterAndSortWorkspaceEntries(entries, {
      query: '',
      showSystem: false,
      sortMode: 'recent',
      currentPath: '/',
    });
    assert.equal(hidden.hiddenSystemCount, 2);
    assert.deepEqual(
      hidden.visible.map((e) => e.name),
      ['docs', 'my-project', 'uploads', '北京麻将规则卡.html', 'old.txt'],
    );

    const shown = filterAndSortWorkspaceEntries(entries, {
      query: '',
      showSystem: true,
      sortMode: 'recent',
      currentPath: '/',
    });
    assert.equal(shown.hiddenSystemCount, 0);
    assert.equal(shown.visible.length, entries.length);

    assert.equal(friendlyDirTitle('/docs'), 'docs · 生成文档与网页');
    assert.equal(classifyWorkspaceEntry(entries[6]!, '/').inAppHtml, true);
  });

  it('FilesScreen 源码守卫：常驻搜索框、下拉刷新、逐级 BackHandler 与目录切换动画', () => {
    const filesSrc = readFileSync(resolve(process.cwd(), 'app/src/ui/FilesScreen.tsx'), 'utf8');
    assert.ok(filesSrc.includes('BackHandler.addEventListener'), 'FilesScreen 必须接管返回键实现逐级回退');
    assert.ok(filesSrc.includes('RefreshControl'), 'FilesScreen 必须支持下拉刷新替代顶栏刷新按钮');
    assert.ok(filesSrc.includes('playDirTransition') && filesSrc.includes('Animated.View'), 'FilesScreen 切换目录必须具备平滑原生动画');
    assert.ok(filesSrc.includes('store.openWorkspaceHtml('), 'FilesScreen 点击 HTML 文件必须应用内预览');
    assert.equal(filesSrc.includes('searchOpen'), false, 'FilesScreen 搜索框应直接常驻展示，不再藏在顶栏搜索图标后面');
  });
});

describe('Android 4×1 桌面搜索栏小组件 · 真实高清预览图与尺寸标签守卫', () => {
  it('使用高清 PNG 真实预览图，删除旧灰色骨架 XML，且标题包含 4×1', () => {
    const pngPath = resolve(
      process.cwd(),
      'app/android/app/src/main/res/drawable-nodpi/dsh_widget_preview.png',
    );
    const oldSkeletonPath = resolve(
      process.cwd(),
      'app/android/app/src/main/res/drawable/dsh_widget_preview.xml',
    );
    assert.equal(existsSync(pngPath), true, '必须存在高清真实预览图 drawable-nodpi/dsh_widget_preview.png');
    assert.equal(existsSync(oldSkeletonPath), false, '必须删除旧版蓝圆点+灰条骨架占位图 drawable/dsh_widget_preview.xml');

    const stringsXml = readFileSync(
      resolve(process.cwd(), 'app/android/app/src/main/res/values/strings.xml'),
      'utf8',
    );
    assert.ok(stringsXml.includes('4×1'), '小组件标题 strings.xml 必须包含 4×1 尺寸标识');
    assert.equal(stringsXml.includes('快速模式'), false, 'strings.xml 不得残留旧版「快速模式」文案');

    const providerKt = readFileSync(
      resolve(process.cwd(), 'app/android/app/src/main/java/cool/cnb/dshpalm/system/DshWidgetProvider.kt'),
      'utf8',
    );
    assert.equal(providerKt.includes('快速模式'), false, 'DshWidgetProvider.kt 不得残留旧版「快速模式」文案');
  });
});
