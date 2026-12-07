/**
 * `/skill` 个人技能真机存储（`<document>/workspace/skills/<slug>/SKILL.md` + 可选 `run.py`）。
 * 严格避免对 `./skillsStorage` 做 runtime 值导入（防 Metro `.native.ts` 循环白屏）。
 */
import { Directory, File, Paths } from 'expo-file-system';

import {
  mergeSkillsCatalog,
  parseSkillMarkdown,
  sanitizeSkillSlug,
  serializeSkillMarkdown,
  SKILLS_WORKSPACE_DIR,
  type PersonalSkill,
} from './skillsCore';

export type { PersonalSkill };

function skillsRootDir(): Directory {
  const ws = new Directory(Paths.document, 'workspace');
  if (!ws.exists) ws.create({ intermediates: true, idempotent: true });
  const dir = new Directory(ws, SKILLS_WORKSPACE_DIR);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

export async function loadPersonalSkills(): Promise<PersonalSkill[]> {
  const custom: PersonalSkill[] = [];
  try {
    const root = skillsRootDir();
    for (const entry of root.list()) {
      if (!(entry instanceof Directory)) continue;
      const slug = entry.name;
      if (!slug || slug.startsWith('.')) continue;
      try {
        const mdFile = new File(entry, 'SKILL.md');
        if (!mdFile.exists) continue;
        const md = await mdFile.text();
        let script: string | undefined;
        const pyFile = new File(entry, 'run.py');
        if (pyFile.exists) {
          script = await pyFile.text();
        }
        const mtime =
          typeof (mdFile as unknown as { modificationTime?: number }).modificationTime === 'number'
            ? (mdFile as unknown as { modificationTime: number }).modificationTime
            : Date.now();
        const parsed = parseSkillMarkdown(slug, md, {
          ...(script ? { script } : {}),
          updatedAt: mtime,
        });
        if (parsed) custom.push(parsed);
      } catch {
        // 单个技能文件损坏不阻塞其他技能加载
      }
    }
  } catch {
    // ignore
  }
  return mergeSkillsCatalog(custom);
}

export async function savePersonalSkill(skill: PersonalSkill): Promise<PersonalSkill[]> {
  const slug = sanitizeSkillSlug(skill.slug || skill.title);
  const normalized: PersonalSkill = {
    ...skill,
    slug,
    builtin: false,
    updatedAt: Date.now(),
  };
  try {
    const root = skillsRootDir();
    const skillDir = new Directory(root, slug);
    if (!skillDir.exists) skillDir.create({ intermediates: true, idempotent: true });
    const mdFile = new File(skillDir, 'SKILL.md');
    mdFile.write(serializeSkillMarkdown(normalized));
    const pyFile = new File(skillDir, 'run.py');
    if (normalized.script?.trim()) {
      pyFile.write(normalized.script);
    } else if (pyFile.exists) {
      pyFile.delete();
    }
  } catch {
    // ignore
  }
  return loadPersonalSkills();
}

export async function deletePersonalSkill(slug: string): Promise<PersonalSkill[]> {
  const safe = sanitizeSkillSlug(slug);
  try {
    const root = skillsRootDir();
    const skillDir = new Directory(root, safe);
    if (skillDir.exists) {
      skillDir.delete();
    }
  } catch {
    // ignore
  }
  return loadPersonalSkills();
}
