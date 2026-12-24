import { ChevronDown, FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project, WorkspaceChoice } from '../../../shared/projects';
import {
  compatibleSkillSources,
  type SkillPatch,
  type SkillPolicy,
  type SkillSettings,
} from '../../../shared/skills';
import { projectLabel, projectLocation } from '../projects/ProjectIdentity';
import { SettingSwitch } from './SettingSwitch';
import { SkillCatalog } from './SkillCatalog';
import './skills.css';

type SkillThread = {
  sessionId?: string | null;
  workspace?: WorkspaceChoice;
  unsaved?: boolean;
};
export type SkillContext = {
  selectedProject?: string;
  current: (projectId: string) => SkillThread | undefined;
};

export const userSkillDirectories = [
  '~/.lure/skills',
  '~/.agents/skills',
  ...compatibleSkillSources.map(
    ({ name, folder }) => `${name}（~/${folder}/skills）`,
  ),
].join('、');

const sources = [
  {
    key: 'user',
    label: '用户技能',
    description: userSkillDirectories,
  },
  {
    key: 'project',
    label: '项目技能',
    description:
      '仅在信任的项目中开启。读取工作目录中的 .lure/skills、.pi/skills，以及向上至 Git 根目录的 .agents/skills。',
  },
  {
    key: 'roam',
    label: '兼容 Pi Roam 目录',
    description: '需开启用户技能。额外读取 ~/.config/pi/skills。',
  },
] as const satisfies readonly {
  key: keyof SkillPolicy;
  label: string;
  description: string;
}[];

function SourceControls({
  settings,
  project,
  saving,
  change,
}: {
  settings: SkillSettings;
  project?: Project;
  saving: boolean;
  change: (patch: SkillPatch) => void;
}) {
  return sources.map(({ key, label, description }) => {
    const unavailable = key === 'roam' && !settings.effective.user;
    if (!project) {
      return (
        <SettingSwitch
          key={key}
          label={label}
          description={description}
          checked={!unavailable && settings.global[key]}
          disabled={saving || unavailable}
          onCheckedChange={(checked) => change({ [key]: checked })}
        />
      );
    }
    const value = settings.overrides[key];
    const id = `skills-${key}`;
    return (
      <div className="settings-row settings-detail" key={key}>
        <div>
          <h3>
            <label htmlFor={id}>{label}</label>
          </h3>
          <p id={`${id}-description`}>
            {description}
            {unavailable && ' 当前未生效。'}
          </p>
        </div>
        <div className="settings-select">
          <select
            id={id}
            aria-describedby={`${id}-description`}
            value={value == null ? 'inherit' : String(value)}
            disabled={saving}
            onChange={(event) => {
              const choice = event.target.value;
              change({
                [key]: choice === 'inherit' ? null : choice === 'true',
              });
            }}
          >
            <option value="inherit">
              继承全局（{settings.global[key] ? '开' : '关'}）
            </option>
            <option value="true" disabled={unavailable}>
              开启
            </option>
            <option value="false">关闭</option>
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </div>
      </div>
    );
  });
}

async function requestSettings(projectId?: string, patch?: SkillPatch) {
  const { skillSettings } = await window.lure.environment({
    action: 'skillSettings',
    ...(projectId && { projectId }),
    ...(patch && { patch }),
  });
  if (!skillSettings) throw Error();
  return skillSettings;
}

function SkillScope({
  projects,
  project,
  select,
  thread,
}: {
  projects: Project[];
  project?: Project;
  select: (id: string) => void;
  thread?: SkillThread;
}) {
  const projectId = project?.id;
  const [settings, setSettings] = useState<SkillSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [revision, update] = useState(0);
  useEffect(() => {
    let active = true;
    if (attempt) setError('');
    void requestSettings(projectId).then(
      (next) => {
        if (active) setSettings(next);
      },
      () => {
        if (active) setError('无法读取技能设置。');
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, attempt]);

  async function change(patch: SkillPatch) {
    setSaving(true);
    setError('');
    try {
      setSettings(await requestSettings(projectId, patch));
      update((value) => value + 1);
    } catch {
      setError('技能设置保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="settings-group">
        <div className="skill-toolbar">
          <h2>技能来源</h2>
          <div className="settings-select">
            <select
              aria-label="技能设置范围"
              value={projectId ?? ''}
              disabled={saving}
              onChange={(event) => select(event.target.value)}
            >
              <option value="">全局默认</option>
              {projects.map((item) => (
                <option
                  key={item.id}
                  value={item.id}
                  title={projectLocation(item)}
                >
                  {projectLabel(item)} · {item.path}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </div>
        </div>
        <p className="skill-target">
          {project
            ? `${projectLocation(project)} · 该项目的所有工作区共用以下设置。`
            : '全局设置适用于未单独配置的项目。开启项目技能即信任所有继承此设置的项目。'}
          {project?.machine && ' 仅使用 SSH 目标机上的技能。'}
        </p>
        {error && (
          <div className="settings-message model-actions">
            <p role="alert">{error}</p>
            {!settings && (
              <button
                className="model-button"
                type="button"
                onClick={() => retry(attempt + 1)}
              >
                重试
              </button>
            )}
          </div>
        )}
        {settings ? (
          <SourceControls
            settings={settings}
            project={project}
            saving={saving}
            change={change}
          />
        ) : (
          !error && <p role="status">正在读取技能设置…</p>
        )}
      </section>
      {settings && (
        <SkillCatalog
          project={project}
          sessionId={
            thread?.unsaved ? undefined : (thread?.sessionId ?? undefined)
          }
          workspace={thread?.workspace}
          revision={revision}
        />
      )}
    </>
  );
}

export function SkillsSettings({ selectedProject, current }: SkillContext) {
  const [projects, setProjects] = useState<Project[]>();
  const [scope, select] = useState<string>();
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(false);
  useEffect(() => {
    let active = true;
    if (attempt) setFailed(false);
    window.lure.projects.list().then(
      (list) => {
        if (active) setProjects(list);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  async function openLocal() {
    setOpening(true);
    setOpenError(false);
    try {
      await window.lure.environment({ action: 'openSkills' });
    } catch {
      setOpenError(true);
    } finally {
      setOpening(false);
    }
  }

  // 工作区在未显式选中项目时展示列表首项；只给当前项目附带对话上下文。
  const active = selectedProject
    ? projects?.find((item) => item.id === selectedProject)
    : projects?.[0];
  const thread = active && current(active.id);
  const initial =
    selectedProject || thread?.sessionId !== undefined ? active?.id : '';
  const project = projects?.find((item) => item.id === (scope ?? initial));
  return (
    <section className="skill-settings" aria-labelledby="skills-title">
      <header className="settings-section-heading">
        <div className="skill-toolbar">
          <h1 id="skills-title">Skills</h1>
          <button
            className="model-button"
            type="button"
            disabled={opening}
            onClick={() => void openLocal()}
          >
            <FolderOpen size={15} aria-hidden="true" />
            打开本机 ~/.lure/skills
          </button>
        </div>
        <p>
          模型先看到自动技能的名称、描述和路径，按需读取正文。用 @
          选中的技能会直接发送正文。来源开关不限制普通文件工具。运行中的任务沿用原有自动发现设置，新发送或排队的技能标签按最新设置校验。
        </p>
        {openError && (
          <p role="alert">无法打开本机技能目录，请检查目录权限。</p>
        )}
      </header>
      {failed && (
        <div className="settings-message model-actions">
          <p role="alert">无法读取项目列表，仅显示全局设置。</p>
          <button
            type="button"
            className="model-button"
            onClick={() => retry(attempt + 1)}
          >
            重试
          </button>
        </div>
      )}
      {projects || failed ? (
        <SkillScope
          key={project?.id ?? ''}
          projects={projects ?? []}
          project={project}
          select={select}
          thread={project && project === active ? thread : undefined}
        />
      ) : (
        <p role="status">正在读取项目列表…</p>
      )}
    </section>
  );
}
