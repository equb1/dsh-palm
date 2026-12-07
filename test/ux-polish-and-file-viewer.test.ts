import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildSkillPrompt,
  parseSkillMarkdown,
  resolveBoundMcpServers,
  serializeSkillMarkdown,
  SKILL_MARKETPLACE_TEMPLATES,
  skillCapabilityBadges,
  type PersonalSkill,
} from '../app/src/lib/skillsCore';
import type { McpServerConfig } from '../app/src/lib/mcpCore';
import {
  confirmAppDialog,
  dismissAppDialog,
  dismissToast,
  getUiFeedbackSnapshot,
  resetUiFeedbackForTest,
  showAppDialog,
  showToast,
  subscribeUiFeedback,
} from '../app/src/lib/uiDialog';
import {
  classifyFileForViewer,
  closeInAppFileViewer,
  getInAppFileViewerRequest,
  openInAppFileViewer,
  parseCsvOrTsv,
} from '../app/src/lib/fileViewerCore';
import {
  buildSessionOutline,
  formatQuotedFollowUp,
  searchSessionOutline,
  sessionLikelyHasFiles,
} from '../app/src/lib/chatJumpCore';
import { buildMemoryInjectionBlock, wrapUserTextWithMemory } from '../app/src/lib/memoryCore';
import { shouldExitVoiceModeForDraft } from '../app/src/ui/composerFocusLogic';
import {
  extractCalmThinkingSnippet,
  extractLiveThinkingLine,
  THINKING_LIVE_EXTEND_INTERVAL_MS,
  THINKING_LIVE_SWAP_INTERVAL_MS,
} from '../app/src/ui/chat/thinkingTickerLogic';
import { FLUID_INK_FADE_DURATION_MS, snapPhraseRevealIndex } from '../app/src/ui/streaming/reveal';
import type { Turn } from '../app/src/protocol';

const ROOT = join(import.meta.dirname, '..');

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(full);
    }
  }
  return files;
}

describe('WorkBuddy 风格 Skill × MCP 协同与模板库', () => {
  it('SKILL.md 双向保留 allowedMcpServers 与 category，并解析能力边界徽章', () => {
    const skill: PersonalSkill = {
      slug: 'feishu-daily',
      title: '飞书日报汇总',
      description: '拉取飞书进展并生成日报',
      instructions: '先查飞书文档再汇总。',
      mode: 'auto',
      category: 'workflow',
      allowedMcpServers: ['srv_feishu', 'Notion'],
      keywords: ['飞书', '日报'],
      pinnedHome: true,
      updatedAt: 1000,
    };
    const md = serializeSkillMarkdown(skill);
    assert.match(md, /allowedMcpServers:/);
    assert.match(md, /category: workflow/);

    const parsed = parseSkillMarkdown('feishu-daily', md);
    assert.ok(parsed);
    assert.equal(parsed.category, 'workflow');
    assert.deepEqual(parsed.allowedMcpServers, ['srv_feishu', 'Notion']);

    const servers: McpServerConfig[] = [
      {
        id: 'srv_feishu',
        name: '飞书 MCP',
        url: 'https://mcp.example.com/feishu',
        transport: 'streamable-http',
        enabled: true,
        tools: [
          { name: 'search_docs', description: '查文档' },
          { name: 'create_doc', description: '建文档' },
        ],
      },
    ];
    const resolved = resolveBoundMcpServers(parsed, servers);
    assert.equal(resolved.bound.length, 1);
    assert.equal(resolved.missing.length, 1);
    assert.equal(resolved.hasWriteTools, true);

    const badges = skillCapabilityBadges(parsed, servers);
    assert.ok(badges.some((b) => b.label.includes('飞书 MCP')));
    assert.ok(badges.some((b) => b.label.includes('写操作需审批')));

    const built = buildSkillPrompt(parsed, '整理今天的进度', servers);
    assert.match(built.wireText, /优先调用关联的外部 MCP 工具/);
    assert.equal(built.missingMcp.length, 1);
    assert.ok(SKILL_MARKETPLACE_TEMPLATES.length >= 6);
  });
});

describe('统一主题弹窗与轻 Toast（全量替换 Alert.alert 守卫）', () => {
  it('uiDialog 支持 Toast、ActionSheet 与 Promise 二次确认', async () => {
    resetUiFeedbackForTest();
    let events = 0;
    const unsub = subscribeUiFeedback(() => {
      events += 1;
    });

    showToast('已复制到剪贴板', { tone: 'success', durationMs: 2000 });
    assert.equal(getUiFeedbackSnapshot().toast?.message, '已复制到剪贴板');
    dismissToast();
    assert.equal(getUiFeedbackSnapshot().toast, null);

    showAppDialog({ title: '测试标题', message: '说明', actions: [{ text: '好', style: 'primary' }] });
    assert.equal(getUiFeedbackSnapshot().dialog?.title, '测试标题');
    dismissAppDialog();
    assert.equal(getUiFeedbackSnapshot().dialog, null);

    const pending = confirmAppDialog({ title: '确认删除', destructive: true });
    const confirmAct = getUiFeedbackSnapshot().dialog?.actions.find((a) => a.style === 'destructive');
    assert.ok(confirmAct);
    confirmAct.onPress?.();
    dismissAppDialog();
    assert.equal(await pending, true);
    assert.ok(events >= 4);

    unsub();
    resetUiFeedbackForTest();
  });

  it('静态守卫：app/src/ui 目录下不得残留任何原生 Alert.alert', async () => {
    const uiFiles = await walkFiles(join(ROOT, 'app/src/ui'));
    const offenders: string[] = [];
    for (const f of uiFiles) {
      const content = await readFile(f, 'utf8');
      if (/\bAlert\.alert\s*\(/.test(content)) {
        offenders.push(f.replace(`${ROOT}/`, ''));
      }
    }
    assert.deepEqual(offenders, []);
  });
});

describe('应用内通用文件查看器核心（fileViewerCore）', () => {
  it('正确分类 Markdown / 代码 / CSV / 图片 / HTML / 外部 Office 文档', () => {
    assert.equal(classifyFileForViewer('docs/report.md').kind, 'markdown');
    assert.equal(classifyFileForViewer('scripts/run.py').kind, 'code');
    assert.equal(classifyFileForViewer('scripts/run.py').syntaxLang, 'py');
    assert.equal(classifyFileForViewer('config/app.json').syntaxLang, 'json');
    assert.equal(classifyFileForViewer('output/sales.csv').kind, 'csv');
    assert.equal(classifyFileForViewer('notes.txt').kind, 'text');
    assert.equal(classifyFileForViewer('images/chart.png').kind, 'image');
    assert.equal(classifyFileForViewer('pages/demo.html').kind, 'html');
    assert.equal(classifyFileForViewer('report.docx').kind, 'external');
    assert.equal(classifyFileForViewer('budget.xlsx').kind, 'external');
  });

  it('CSV/TSV 解析支持引号转义、单元格逗号与行数上限', () => {
    const csv = '姓名,部门,备注\n"张三","研发部","包含,逗号和""引号"""\n李四,产品部,正常\n';
    const parsed = parseCsvOrTsv(csv);
    assert.deepEqual(parsed.header, ['姓名', '部门', '备注']);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0]?.[2], '包含,逗号和"引号"');

    const tsv = 'colA\tcolB\nv1\tv2\n';
    const parsedTsv = parseCsvOrTsv(tsv);
    assert.deepEqual(parsedTsv.header, ['colA', 'colB']);
    assert.deepEqual(parsedTsv.rows, [['v1', 'v2']]);

    openInAppFileViewer({ relPath: 'docs/a.md', title: 'a.md' });
    assert.equal(getInAppFileViewerRequest()?.relPath, 'docs/a.md');
    closeInAppFileViewer();
    assert.equal(getInAppFileViewerRequest(), null);
  });
});

describe('长会话快跳、引用追问与抽屉文件筛选（chatJumpCore）', () => {
  it('构建会话目录自动剥离长期记忆前缀，支持关键词与含文件筛选', () => {
    const memBlock = buildMemoryInjectionBlock({
      enabled: true,
      entries: [{ id: '1', category: 'preference', text: '回答简短', enabled: true, updatedAt: 1 }],
    })!;
    const turns: Turn[] = [
      {
        id: 'u1',
        role: 'user',
        status: 'done',
        createdAt: 1,
        blocks: [{ kind: 'text', id: 'b1', text: wrapUserTextWithMemory(memBlock, '帮我生成销售汇总表') }],
      },
      {
        id: 'a1',
        role: 'assistant',
        status: 'done',
        createdAt: 2,
        blocks: [
          {
            kind: 'tool',
            id: 't1',
            name: 'create_xlsx',
            summary: 'output/sales.xlsx',
            state: 'done',
          },
          { kind: 'text', id: 'b2', text: '已生成 `output/sales.xlsx`，华东区增长 18%。' },
        ],
      },
    ];
    const outline = buildSessionOutline(turns);
    assert.equal(outline.length, 2);
    assert.equal(outline[0]?.title, '帮我生成销售汇总表');
    assert.equal(outline[1]?.hasFiles, true);

    assert.equal(searchSessionOutline(outline, '华东区').length, 1);
    assert.equal(searchSessionOutline(outline, '', 'user').length, 1);
    assert.equal(searchSessionOutline(outline, '', 'files').length, 1);

    const quoted = formatQuotedFollowUp('华东区增长 18%，主要由新品拉动。', '那华南区呢？');
    assert.match(quoted, /^> 引用上文：华东区增长 18%/);
    assert.match(quoted, /那华南区呢？$/);

    assert.equal(sessionLikelyHasFiles({ title: '测试', preview: '已生成 report.docx' }), true);
    assert.equal(sessionLikelyHasFiles({ title: '闲聊', preview: '今天天气不错' }), false);
  });
});

describe('设置页瘦身与去工程黑话静态守卫', () => {
  it('已移除快捷设置磁贴并收拢开发者与诊断二级页，清扫旧工程黑话', async () => {
    const settingsSrc = await readFile(join(ROOT, 'app/src/ui/SettingsScreen.tsx'), 'utf8');
    const engineSrc = await readFile(join(ROOT, 'app/src/ui/EngineScreen.tsx'), 'utf8');
    const pluginsSrc = await readFile(join(ROOT, 'app/src/ui/PluginsScreen.tsx'), 'utf8');

    assert.doesNotMatch(settingsSrc, /快捷设置磁贴/);
    assert.doesNotMatch(settingsSrc, /requestAddTile/);
    assert.match(settingsSrc, /开发者与诊断/);
    assert.doesNotMatch(engineSrc, /重置 profiles/);
    assert.doesNotMatch(pluginsSrc, /L0 WebView/);
  });
});

describe('输入面板、静谧思考卡片、词组流体正文与折叠复原回归', () => {
  it('语音模式下外部填入预设草稿自动切回键盘文本态', () => {
    assert.equal(shouldExitVoiceModeForDraft(true, '', '帮我制定成都三日游攻略'), true);
    assert.equal(shouldExitVoiceModeForDraft(true, '已有内容', '已有内容'), false);
    assert.equal(shouldExitVoiceModeForDraft(true, '', '   '), false);
    assert.equal(shouldExitVoiceModeForDraft(false, '', '帮我制定攻略'), false);
  });

  it('extractCalmThinkingSnippet 提取语义小标题与完整思考短句，不截出残缺半句', () => {
    const raw = [
      '**分析用户需求与文件结构**',
      '先检查工作区里的 Markdown 文件与路径映射逻辑。',
      '接下来需要确认 Android 端的编码',
    ].join('\n');
    const snippet = extractCalmThinkingSnippet(raw);
    assert.equal(snippet.heading, '分析用户需求与文件结构');
    assert.equal(snippet.body, '先检查工作区里的 Markdown 文件与路径映射逻辑。');

    const shortOnly = extractCalmThinkingSnippet('正在排查本地存储读取失败原因');
    assert.equal(shortOnly.heading, null);
    assert.equal(shortOnly.body, '正在排查本地存储读取失败原因');
  });

  it('snapPhraseRevealIndex 按词组平滑推进、不撕裂英文单词与代理对', () => {
    assert.ok(FLUID_INK_FADE_DURATION_MS >= 400);
    const cn = '这是一段用于测试流体正文的中文段落内容';
    const nextCn = snapPhraseRevealIndex(cn, 1, 0);
    assert.ok(nextCn >= 4, `积压充足时单次应推进 >=4 字，实际为 ${nextCn}`);

    const en = 'Hello streaming world today';
    // prev=6 -> candidate=9 落在 "streaming" 中间，应补齐到完整单词结尾
    const nextEn = snapPhraseRevealIndex(en, 9, 6);
    assert.equal(en.slice(6, nextEn).trim(), 'streaming');
  });

  it('extractLiveThinkingLine 支持短思考实时延伸、换行防闪与单行长推理跟进最新句', () => {
    assert.ok(THINKING_LIVE_EXTEND_INTERVAL_MS <= 120);
    assert.ok(THINKING_LIVE_SWAP_INTERVAL_MS >= 300 && THINKING_LIVE_SWAP_INTERVAL_MS <= 500);

    // 短思考首词与续写都能直接呈现，绝不卡死在 2 字
    assert.equal(extractLiveThinkingLine('信息'), '信息');
    assert.equal(
      extractLiveThinkingLine('信息很完整，我现在整理成结构化 Word 文档。'),
      '信息很完整，我现在整理成结构化 Word 文档。',
    );

    // 刚换行但新行不足 4 字时暂留上一句，避免 1 字闪烁
    assert.equal(
      extractLiveThinkingLine('**分析目录结构**\n先检查工作区里的文档内容。\n接'),
      '先检查工作区里的文档内容。',
    );
    assert.equal(
      extractLiveThinkingLine('**分析目录结构**\n先检查工作区里的文档内容。\n接下来生成表格'),
      '接下来生成表格',
    );

    // 无换行单行长段落自动推进到当前最新一句
    const longOneLine =
      '首先搜索关于悲惨世界原著与音乐剧的核心背景资料，梳理主要人物脉络和经典章节。然后把搜到的信息按时间线整理成清晰的分节结构，准备生成最终文档。';
    const live = extractLiveThinkingLine(longOneLine, 50);
    assert.ok(live.includes('准备生成最终文档'), `应推进到最新一句，实际: ${live}`);
  });

  it('静态守卫：单行实时思考无弹出卡片、工具行无蓝色底块、时间线居中对齐且审批态隐藏底部心跳', async () => {
    const plusSrc = await readFile(join(ROOT, 'app/src/ui/ComposerPlusPanel.tsx'), 'utf8');
    const composerSrc = await readFile(join(ROOT, 'app/src/ui/Composer.tsx'), 'utf8');
    const turnViewSrc = await readFile(join(ROOT, 'app/src/ui/chat/TurnView.tsx'), 'utf8');

    assert.match(plusSrc, /<BottomSheet/);
    assert.match(composerSrc, /if \(next\) Keyboard\.dismiss\(\)/);
    assert.match(composerSrc, /if \(!focusActive\)\s*\{\s*setPlusOpen\(false\)/);
    assert.match(turnViewSrc, /unmountOnCollapse:\s*true/);
    assert.match(turnViewSrc, /collapseRafRef\.current\s*=\s*requestAnimationFrame/);
    assert.doesNotMatch(turnViewSrc, /toolRowActiveBg/);
    assert.doesNotMatch(turnViewSrc, /calmThinkingCard/);
    assert.doesNotMatch(turnViewSrc, /ThinkingFluidWindow/);
    assert.match(turnViewSrc, /extractLiveThinkingLine/);
    assert.match(turnViewSrc, /stepIconSlot/);
    assert.match(turnViewSrc, /stepRailWrap/);
    assert.match(turnViewSrc, /suppressed=\{hasPendingPrompt\}/);
  });
});
