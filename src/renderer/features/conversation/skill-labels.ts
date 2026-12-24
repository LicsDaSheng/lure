import type { SkillRef } from '../../../shared/skills';

export function skillLabel({ name, source }: SkillRef) {
  return `${name} · ${source === 'project' ? '项目' : '用户'}`;
}

export function withSkillLabels(text: string, skills?: SkillRef[]) {
  if (!skills?.length) return text;
  const labels = skills.map(skillLabel).join('、');
  return `指定 Skill：${labels}${text.trim() ? ` · ${text}` : ''}`;
}
