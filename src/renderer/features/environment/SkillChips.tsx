import { BookOpen, X } from 'lucide-react';
import { useState } from 'react';
import type { SkillInfo } from '../../../shared/skills';
import { skillLabel } from '../conversation/skill-labels';
import { Panel } from './Panel';

export function SkillChips({
  skills,
  remove,
}: {
  skills: SkillInfo[];
  remove: (item: SkillInfo) => void;
}) {
  const [previewId, preview] = useState<string>();
  const selected = skills.find((item) => item.id === previewId);
  return (
    <fieldset className="env-skill-chips" aria-label="已选 Skill">
      {skills.map((skill) => (
        <div className="env-skill-chip" key={skill.id}>
          <button
            type="button"
            aria-label={`查看 Skill 说明：${skillLabel(skill)}`}
            aria-haspopup="dialog"
            title={skill.description}
            onClick={() => preview(skill.id)}
          >
            <BookOpen size={14} aria-hidden="true" />
            <span>{skillLabel(skill)}</span>
          </button>
          <button
            type="button"
            aria-label={`移除 Skill：${skill.name}`}
            title="移除 Skill"
            onClick={() => remove(skill)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
      {selected && (
        <Panel
          title={`Skill 说明：${skillLabel(selected)}`}
          close={() => preview(undefined)}
        >
          <p>{selected.description}</p>
          {selected.manual && <p>此 Skill 仅可手动选择。</p>}
        </Panel>
      )}
    </fieldset>
  );
}
