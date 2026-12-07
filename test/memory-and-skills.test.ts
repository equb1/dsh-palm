import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildMemoryInjectionBlock,
  extractCandidateMemoriesFromTurns,
  parseMemoryMarkdown,
  serializeMemoryMarkdown,
  stripMemoryPrefixFromText,
  upsertMemoryEntries,
  wrapUserTextWithMemory,
  type MemoryEntry,
} from '../app/src/lib/memoryCore';
import {
  BUILTIN_STARTER_SKILLS,
  buildSkillPrompt,
  distillSkillFromSession,
  draftSkillFromNaturalLanguage,
  findMatchingSkill,
  mergeSkillsCatalog,
  parseSkillMarkdown,
  sanitizeSkillSlug,
  serializeSkillMarkdown,
  stripSkillPrefixFromText,
  type PersonalSkill,
} from '../app/src/lib/skillsCore';
import { unwrapDeferredSeedTurn, unwrapDisplayTurns } from '../app/src/lib/handoff';
import type { SessionDetail, Turn } from '../app/src/protocol';

const ROOT = join(import.meta.dirname, '..');

function userTurn(id: string, text: string): Turn {
  return {
    id,
    role: 'user',
    status: 'done',
    createdAt: Date.now(),
    blocks: [{ kind: 'text', id: `${id}-b1`, text }],
  };
}

function assistantTurn(id: string, text: string, toolName?: string): Turn {
  return {
    id,
    role: 'assistant',
    status: 'done',
    createdAt: Date.now(),
    blocks: [
      ...(toolName
        ? [{ kind: 'tool' as const, id: `${id}-t1`, name: toolName, summary: toolName, state: 'done' as const }]
        : []),
      { kind: 'text', id: `${id}-b1`, text },
    ],
  };
}

describe('Stage 1 · 长期记忆 MEMORY.md', () => {
  it('Markdown 双向解析与序列化保留分组、ID 与勾选状态', () => {
    const entries: MemoryEntry[] = [
      { id: '1', category: 'preference', text: '回答一律简洁，先给结论再给步骤', enabled: true, updatedAt: 1 },
      { id: '2', category: 'project', text: '主力项目使用 TypeScript 与 React Native', enabled: true, updatedAt: 1 },
      { id: '3', category: 'style', text: '旧偏好：禁用表格', enabled: false, updatedAt: 1 },
    ];
    const md = serializeMemoryMarkdown(entries);
    assert.match(md, /^- \[x\] 回答一律简洁，先给结论再给步骤 <!-- id:1 -->$/m);
    assert.match(md, /^- \[ \] 旧偏好：禁用表格 <!-- id:3 -->$/m);

    const parsed = parseMemoryMarkdown(md);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.entries.length, 3);
    assert.equal(parsed.entries[0]?.category, 'preference');
    assert.equal(parsed.entries[0]?.enabled, true);
    assert.equal(parsed.entries[1]?.category, 'project');
    assert.equal(parsed.entries[2]?.category, 'style');
    assert.equal(parsed.entries[2]?.enabled, false);
  });

  it('注入块仅包含启用记忆，并可被无痕剥离', () => {
    const entries: MemoryEntry[] = [
      { id: '1', category: 'preference', text: '偏好中文输出，少废话', enabled: true, updatedAt: 1 },
      { id: '2', category: 'project', text: '已关闭的历史项目', enabled: false, updatedAt: 1 },
    ];
    assert.equal(buildMemoryInjectionBlock({ enabled: false, entries }), null);

    const block = buildMemoryInjectionBlock({ enabled: true, entries });
    assert.ok(block);
    assert.match(block, /\[dsh-memory-context\]/);
    assert.match(block, /偏好中文输出，少废话/);
    assert.doesNotMatch(block, /已关闭的历史项目/);

    const wrapped = wrapUserTextWithMemory(block, '帮我写个周报');
    assert.match(wrapped, /\[dsh-memory-context\]/);
    assert.equal(stripMemoryPrefixFromText(wrapped), '帮我写个周报');
    assert.equal(stripMemoryPrefixFromText('普通问题'), '普通问题');
  });

  it('从对话中提取候选记忆并去重写入', () => {
    const turns: Turn[] = [
      userTurn('u1', '以后回答都请用中文，先给结论，不要长篇大论。'),
      assistantTurn('a1', '好的。'),
      userTurn('u2', '我正在做移动端 Agent 项目，主要关注热更新和低内存。'),
      assistantTurn('a2', '明白。'),
      userTurn('u3', '谢谢'),
    ];
    const candidates = extractCandidateMemoriesFromTurns(turns, []);
    assert.ok(candidates.length >= 2);
    const merged1 = upsertMemoryEntries([], candidates);
    const merged2 = upsertMemoryEntries(merged1, candidates);
    assert.equal(merged2.length, merged1.length);
  });
});

describe('Stage 1 · /skill 个人技能系统', () => {
  it('SKILL.md frontmatter 双向序列化与解析', () => {
    const skill: PersonalSkill = {
      slug: 'weekly-brief',
      title: '周报润色',
      description: '把零散进展整理成老板爱看的三段式周报',
      instructions: '请将用户提供的本周进展整理为：1) 核心成果 2) 风险阻塞 3) 下周计划。',
      mode: 'auto',
      keywords: ['写作', '办公'],
      pinnedHome: true,
      updatedAt: 100,
    };
    const md = serializeSkillMarkdown(skill);
    const parsed = parseSkillMarkdown('weekly-brief', md);
    assert.ok(parsed);
    assert.equal(parsed.slug, 'weekly-brief');
    assert.equal(parsed.title, '周报润色');
    assert.equal(parsed.description, skill.description);
    assert.equal(parsed.pinnedHome, true);
    assert.deepEqual(parsed.keywords, ['写作', '办公']);
    assert.match(parsed.instructions, /核心成果/);
  });

  it('自然语言一句话创建技能与本地 Python 模板', () => {
    const draft = draftSkillFromNaturalLanguage('帮我分析 CSV 销售数据并输出趋势摘要', {
      includePythonScript: true,
    });
    assert.ok(draft.slug.length >= 2);
    assert.equal(draft.mode, 'local');
    assert.ok(draft.script && draft.script.includes('def main'));
    assert.equal(sanitizeSkillSlug('My Skill / 01!!'), 'my-skill-01');
  });

  it('从满意对话一键沉淀为技能，剥离内部记忆前缀并提取 Python 代码块', () => {
    const memBlock = buildMemoryInjectionBlock({
      enabled: true,
      entries: [{ id: '1', category: 'preference', text: '默认简洁', enabled: true, updatedAt: 1 }],
    })!;
    const session: SessionDetail = {
      id: 'sess-distill',
      title: '会议纪要提炼',
      presetId: 'light',
      contract: { tools: [] },
      workspaceId: 'ws-default',
      hostId: 'light-local',
      unread: 0,
      preview: '',
      updatedAt: 2,
      status: 'idle',
      turns: [
        userTurn('u1', wrapUserTextWithMemory(memBlock, '把这段会议记录提炼成 3 条行动项和负责人')),
        assistantTurn(
          'a1',
          [
            '## 核心结论',
            '1. 张三：周五前交付接口文档',
            '## 行动项',
            '```python',
            'def summarize(items):',
            '    return [f"- {x}" for x in items]',
            '```',
          ].join('\n'),
          'create_docx',
        ),
      ],
    };
    const distilled = distillSkillFromSession(session);
    assert.equal(distilled.title, '会议纪要提炼');
    assert.doesNotMatch(distilled.instructions, /\[dsh-memory-context\]/);
    assert.match(distilled.instructions, /create_docx/);
    assert.match(distilled.instructions, /核心结论/);
    assert.equal(distilled.mode, 'local');
    assert.ok(distilled.script?.includes('def summarize'));
  });

  it('技能提示词包装与 unwrapDisplayTurns 展示还原', () => {
    const skill = BUILTIN_STARTER_SKILLS[0]!;
    const memBlock = buildMemoryInjectionBlock({
      enabled: true,
      entries: [{ id: '1', category: 'preference', text: '偏好条理清晰', enabled: true, updatedAt: 1 }],
    })!;
    const built = buildSkillPrompt(skill, '整理今天的产品评审');
    const combinedWire = wrapUserTextWithMemory(memBlock, built.wireText);

    const strippedSkill = stripSkillPrefixFromText(built.wireText);
    assert.ok(strippedSkill);
    assert.equal(strippedSkill.slug, skill.slug);
    assert.equal(strippedSkill.userText, '整理今天的产品评审');

    const turn = userTurn('t1', combinedWire);
    const unwrappedSingle = unwrapDeferredSeedTurn(turn);
    assert.ok(unwrappedSingle);
    const firstBlock = unwrappedSingle.blocks[0];
    assert.equal(firstBlock?.kind, 'text');
    assert.equal(firstBlock.kind === 'text' ? firstBlock.text : '', built.displayText);

    const unwrappedList = unwrapDisplayTurns([turn]);
    const listBlock = unwrappedList[0]?.blocks[0];
    assert.equal(listBlock?.kind, 'text');
    assert.equal(listBlock.kind === 'text' ? listBlock.text : '', built.displayText);
  });

  it('目录合并保留内置与用户覆盖，支持按 slug 或标题匹配', () => {
    const override: PersonalSkill = {
      ...BUILTIN_STARTER_SKILLS[0]!,
      description: '我的自定义版本',
      builtin: false,
    };
    const merged = mergeSkillsCatalog([override]);
    const found = findMatchingSkill(merged, override.slug);
    assert.equal(found?.description, '我的自定义版本');
    assert.equal(findMatchingSkill(merged, override.title)?.slug, override.slug);
  });
});

describe('Metro .native.ts 零循环导入保护（Stage 1）', () => {
  it('memoryStorage.native.ts 与 skillsStorage.native.ts 不包含运行时同名自导入', async () => {
    const memNative = await readFile(join(ROOT, 'app/src/lib/memoryStorage.native.ts'), 'utf8');
    const skillNative = await readFile(join(ROOT, 'app/src/lib/skillsStorage.native.ts'), 'utf8');
    assert.doesNotMatch(memNative, /import\s+(?!type\s).*['"]\.\/memoryStorage['"]/);
    assert.doesNotMatch(skillNative, /import\s+(?!type\s).*['"]\.\/skillsStorage['"]/);
  });
});
