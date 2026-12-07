import { mergeSkillsCatalog, sanitizeSkillSlug, type PersonalSkill } from './skillsCore';

export type { PersonalSkill };

const customMap = new Map<string, PersonalSkill>();

export async function loadPersonalSkills(): Promise<PersonalSkill[]> {
  return mergeSkillsCatalog([...customMap.values()]);
}

export async function savePersonalSkill(skill: PersonalSkill): Promise<PersonalSkill[]> {
  const slug = sanitizeSkillSlug(skill.slug || skill.title);
  customMap.set(slug, { ...skill, slug, builtin: false, updatedAt: Date.now() });
  return mergeSkillsCatalog([...customMap.values()]);
}

export async function deletePersonalSkill(slug: string): Promise<PersonalSkill[]> {
  customMap.delete(sanitizeSkillSlug(slug));
  return mergeSkillsCatalog([...customMap.values()]);
}
