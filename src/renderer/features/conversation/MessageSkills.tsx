import { BookOpen } from 'lucide-react';
import type { SkillRef } from '../../../shared/skills';
import { skillLabel } from './skill-labels';
import './message-skills.css';

export function MessageSkills({ skills }: { skills?: SkillRef[] }) {
  if (!skills?.length) return null;
  return (
    <span className="message-skills">
      <span className="sr-only">指定 Skill：</span>
      {skills.map((skill) => (
        <span className="message-skill" key={skill.id}>
          <BookOpen size={13} aria-hidden="true" />
          <span>{skillLabel(skill)}</span>
        </span>
      ))}
    </span>
  );
}
