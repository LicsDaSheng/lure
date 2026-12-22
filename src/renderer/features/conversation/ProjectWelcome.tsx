import { Check, Plus, Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import logo from '../../../../assets/logo.svg';
import type { Project } from '../../../shared/projects';
import {
  ProjectIcon,
  projectLabel,
  projectLocation,
} from '../projects/ProjectIdentity';

export type ProjectWelcomeProps = {
  project: Project;
  projects: Project[];
  onChoose: (id: string) => void;
  onAdd: () => void;
  adding: boolean;
};

export function ProjectWelcome({
  project,
  projects,
  onChoose,
  onAdd,
  adding,
}: ProjectWelcomeProps) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = projects.filter(
    (item) =>
      item.name.toLowerCase().includes(term) ||
      item.path.toLowerCase().includes(term) ||
      item.machine?.name.toLowerCase().includes(term),
  );
  function choose(item: Project) {
    panel.current?.hidePopover();
    onChoose(item.id);
  }
  return (
    <div className="chat-welcome">
      <img src={logo} width={48} height={48} alt="" />
      <div>
        你想让我们在{' '}
        <button
          type="button"
          className="welcome-project"
          popoverTarget={id}
          aria-haspopup="dialog"
          aria-label={`切换项目：${projectLabel(project)}`}
          title={projectLocation(project)}
        >
          {project.name}
        </button>{' '}
        中构建什么？
      </div>
      <div
        id={id}
        ref={panel}
        className="project-picker"
        popover="auto"
        role="dialog"
        aria-label="选择项目"
        onToggle={(event) => {
          if (event.newState === 'open') search.current?.focus();
          else setQuery('');
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'input,button:enabled',
            ),
          );
          const index = items.indexOf(event.target as HTMLElement);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          event.preventDefault();
          items[(index + step + items.length) % items.length]?.focus();
        }}
      >
        <label className="project-filter">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            ref={search}
            aria-label="搜索项目"
            placeholder="搜索项目"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229 &&
                matches[0]
              ) {
                event.preventDefault();
                choose(matches[0]);
              }
            }}
          />
        </label>
        <div className="project-choices">
          {matches.map((item) => {
            const selected = item.id === project.id;
            return (
              <button
                key={item.id}
                type="button"
                title={projectLocation(item)}
                aria-label={projectLabel(item)}
                aria-pressed={selected}
                onClick={() => choose(item)}
              >
                <ProjectIcon project={item} size={15} />
                <span>{item.name}</span>
                {selected && <Check size={15} aria-hidden="true" />}
              </button>
            );
          })}
          {!matches.length && <p>没有匹配的项目</p>}
        </div>
        <button
          type="button"
          disabled={adding}
          onClick={() => {
            panel.current?.hidePopover();
            onAdd();
          }}
        >
          <Plus size={15} aria-hidden="true" />
          新建项目
        </button>
      </div>
    </div>
  );
}
