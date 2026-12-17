import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { mergeTypedAndVoiceDraft } from '../app/src/lib/voiceDraftMerge';
import {
  buildInstalledSkillsSystemCatalog,
  draftSkillFromNaturalLanguage,
  mergeSkillsCatalog,
  parseLlmGeneratedSkill,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  type PersonalSkill,
} from '../app/src/lib/skillsCore';
import {
  activeToolsOfServer,
  isReadOnlyMcpTool,
  parseMcpConfigJson,
  type McpServerConfig,
} from '../app/src/lib/mcpCore';

const ROOT = join(__dirname, '..');

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(full)));
    else out.push(full);
  }
  return out;
}

describe('v0.2.38 语音合并、存储管理、去默认 Skill、MCP 增强与全应用动效统一', () => {
  it('需求 1：mergeTypedAndVoiceDraft 在中英混排、换行、空草稿下均不丢失键盘文字', () => {
    assert.equal(mergeTypedAndVoiceDraft('帮我整理一下', '今天的会议纪要'), '帮我整理一下今天的会议纪要');
    assert.equal(mergeTypedAndVoiceDraft('hello', 'world'), 'hello world');
    assert.equal(mergeTypedAndVoiceDraft('第一行：\n', '补充第二行'), '第一行：\n补充第二行');
    assert.equal(mergeTypedAndVoiceDraft('', '只有语音'), '只有语音');
    assert.equal(mergeTypedAndVoiceDraft('已有键盘文字', '   '), '已有键盘文字');
  });

  it('需求 4：默认内置 Skill 已彻底移除，且支持 enabled 开关与 LLM 技能解析', () => {
    assert.deepEqual(mergeSkillsCatalog([]), []);

    const sample: PersonalSkill = {
      slug: 'my-audit',
      title: '合同排查',
      description: '排查合同条款风险',
      instructions: '1. 检查违约金条款',
      mode: 'auto',
      enabled: false,
      updatedAt: 100,
    };
    const md = serializeSkillMarkdown(sample);
    assert.match(md, /enabled:\s*false/);
    const reparsed = parseSkillMarkdown('my-audit', md);
    assert.equal(reparsed?.enabled, false);
    assert.equal(buildInstalledSkillsSystemCatalog([sample]), '');

    const fallback = draftSkillFromNaturalLanguage('排查代码漏洞');
    const llmOut = [
      '```markdown',
      '---',
      'slug: code-security-audit',
      'title: 代码安全审计',
      'description: 逐项检查注入与鉴权缺陷',
      'mode: auto',
      'category: research',
      'keywords: ["安全", "审计"]',
      '---',
      '',
      '## 执行步骤',
      '1. 检查所有外部入参校验与 SQL/命令拼接风险。',
      '2. 输出按高/中/低风险分级的修复建议表。',
      '```',
    ].join('\n');
    const parsedLlm = parseLlmGeneratedSkill(llmOut, fallback);
    assert.equal(parsedLlm.slug, 'code-security-audit');
    assert.equal(parsedLlm.title, '代码安全审计');
    assert.match(parsedLlm.instructions, /执行步骤/);
  });

  it('需求 4：parseMcpConfigJson 兼容主流 mcpServers JSON，支持 disabledTools 与 MCP 注解判定', () => {
    const parsed = parseMcpConfigJson(
      JSON.stringify({
        mcpServers: {
          notion: {
            url: 'https://mcp.notion.com/mcp',
            headers: {
              Authorization: 'Bearer ntn_secret_123',
              'Notion-Version': '2022-06-28',
            },
          },
          localStdio: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem'],
          },
        },
      }),
    );
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.skippedStdioCount, 1);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.name, 'notion');
    assert.equal(parsed.entries[0]?.token, 'ntn_secret_123');
    assert.equal(parsed.entries[0]?.authScheme, 'bearer');
    assert.equal(parsed.entries[0]?.headers?.['Notion-Version'], '2022-06-28');

    const srv: McpServerConfig = {
      id: 'srv1',
      name: 'Demo',
      url: 'https://example.com/mcp',
      transport: 'streamable-http',
      enabled: true,
      disabledTools: ['danger_delete'],
      tools: [
        { name: 'custom_sync', annotations: { readOnlyHint: true } },
        { name: 'get_but_destructive', annotations: { destructiveHint: true } },
        { name: 'danger_delete' },
      ],
    };
    const active = activeToolsOfServer(srv);
    assert.equal(active.length, 2);
    assert.equal(isReadOnlyMcpTool(active[0]!), true);
    assert.equal(isReadOnlyMcpTool(active[1]!), false);
  });

  it('需求 2 & 3：原生端具备存储分桶统计/清理、APK 残留清理与录音 WAV 回收', async () => {
    const hostModule = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/HostModule.kt'),
      'utf8',
    );
    const apkUpdater = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/AppApkUpdater.kt'),
      'utf8',
    );
    const hostAudio = await readFile(
      join(ROOT, 'app/android/app/src/main/java/cool/cnb/dshpalm/host/HostAudio.kt'),
      'utf8',
    );
    const storageScreen = await readFile(
      join(ROOT, 'app/src/ui/settings/StorageScreen.tsx'),
      'utf8',
    );

    assert.match(hostModule, /fun getStorageBreakdown\(/);
    assert.match(hostModule, /fun clearStorageBucket\(/);
    assert.match(hostModule, /AppApkUpdater\.pruneStaleApks/);
    assert.match(apkUpdater, /fun pruneStaleApks\(/);
    assert.match(hostAudio, /outDir\.listFiles\(\)/);
    assert.match(storageScreen, /全部清除/);
    assert.match(storageScreen, /local_sessions/);
  });

  it('需求 5：全应用不再残留原生 animationType="slide" 或 "fade" 的 Modal，统一接入 AnimatedModal 与 motion.easing.exit', async () => {
    const paletteSrc = await readFile(join(ROOT, 'app/src/ui/theme/palette.ts'), 'utf8');
    assert.match(paletteSrc, /exit:\s*Easing\.bezier\(0\.32,\s*0,\s*0\.2,\s*1\)/);
    assert.match(paletteSrc, /press:\s*\{/);

    const uiFiles = [
      ...(await walkFiles(join(ROOT, 'app/src/ui'))),
      ...(await walkFiles(join(ROOT, 'app/src/lib'))),
    ].filter((f) => f.endsWith('.tsx'));

    const offending: string[] = [];
    for (const file of uiFiles) {
      const text = (await readFile(file, 'utf8'))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      if (/<Modal\b[^>]*animationType=["'](?:slide|fade)["']/.test(text)) {
        offending.push(file);
      }
    }
    assert.deepEqual(offending, [], `发现未迁移的原生 slide/fade Modal：${offending.join(', ')}`);
  });
});
