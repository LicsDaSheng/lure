import { ChevronDown, RefreshCw, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  Project,
  WorkspaceChoice,
  WorkspaceOptions,
} from '../../../shared/projects';
import type { SkillListing } from '../../../shared/skills';

const sourceLabel = { user: '用户', project: '项目' };

function SkillEntries({
  listing,
  query,
}: {
  listing: SkillListing;
  query: string;
}) {
  if (listing.status === 'failed') {
    return <p role="alert">技能加载失败：{listing.reason}</p>;
  }
  const term = query.trim().toLowerCase();
  const skills = listing.skills.filter(({ name, description, path }) =>
    `${name} ${description} ${path}`.toLowerCase().includes(term),
  );
  return (
    <>
      {skills.length ? (
        <ul className="skill-list" aria-label="技能列表">
          {skills.map((skill) => (
            <li key={skill.id}>
              <div className="model-actions">
                <h3>{skill.name}</h3>
                <span>{sourceLabel[skill.source]}</span>
                {skill.manual && <span>仅手动</span>}
              </div>
              <p>{skill.description}</p>
              <code>{skill.path}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">{term ? '未找到匹配的技能' : '暂无可用技能'}</p>
      )}
      {listing.skipped.length > 0 && (
        <details className="skill-skipped">
          <summary>已略过 {listing.skipped.length} 项</summary>
          <ul className="skill-list">
            {listing.skipped.map(({ source, path, reason }) => (
              <li key={`${source}:${path}:${reason}`}>
                <p>
                  {sourceLabel[source]} · {reason}
                </p>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

export function SkillCatalog({
  project,
  sessionId,
  workspace,
  revision,
}: {
  project?: Project;
  sessionId?: string;
  workspace?: WorkspaceChoice;
  revision: number;
}) {
  const projectId = project?.id;
  const [options, setOptions] = useState<WorkspaceOptions | null>();
  const [target, select] = useState(
    sessionId
      ? 'current'
      : workspace?.kind === 'existing'
        ? workspace.id
        : (workspace?.kind ?? ''),
  );
  const [listing, setListing] = useState<SkillListing>();
  const [reload, refresh] = useState(0);
  const [query, setQuery] = useState('');
  const refreshId = revision + reload;
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    if (reload) setOptions(undefined);
    window.lure.projects.workspaces(projectId).then(
      (value) => {
        if (active) setOptions(value);
      },
      () => {
        if (active) setOptions(null);
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, reload]);

  useEffect(() => {
    if (target === 'new') return;
    let active = true;
    // 仅显式刷新和修改设置时跳过缓存，之后切换工作区仍可复用目标机的发现结果。
    const force = refreshId !== lastRefresh.current;
    lastRefresh.current = refreshId;
    setListing(undefined);
    async function load() {
      try {
        const { skillListing } = await window.lure.environment({
          action: 'skills',
          ...(projectId && { projectId }),
          ...(target === 'current'
            ? { sessionId }
            : target && { workspaceId: target }),
          ...(force && { refresh: true }),
        });
        if (!skillListing) throw Error();
        if (active) setListing(skillListing);
      } catch {
        if (active)
          setListing({
            status: 'failed',
            reason: '请检查连接与目录权限后刷新。',
          });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [projectId, sessionId, target, refreshId]);

  return (
    <section className="settings-group skill-catalog">
      <div className="skill-toolbar">
        <h2>{project ? '当前工作区技能' : '本机用户技能'}</h2>
        {project && (
          <div className="settings-select">
            <select
              aria-label="工作区"
              value={target}
              onChange={(event) => select(event.target.value)}
            >
              {sessionId && <option value="current">当前对话</option>}
              {target === 'new' && (
                <option value="new" disabled>
                  待创建的 Worktree
                </option>
              )}
              <option value="">
                {project.machine ? '远程项目目录' : '项目目录'}
              </option>
              {target &&
                target !== 'current' &&
                target !== 'new' &&
                !options?.worktrees.some((item) => item.id === target) && (
                  <option value={target}>已选 Worktree</option>
                )}
              {options?.worktrees.map(({ id, branch, path }) => (
                <option key={id} value={id} title={path}>
                  {branch} · {path}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </div>
        )}
        <button
          type="button"
          className="model-button"
          disabled={!listing}
          onClick={() => refresh(reload + 1)}
        >
          <RefreshCw size={14} aria-hidden="true" />
          刷新
        </button>
      </div>
      {options === null && (
        <p className="skill-target">
          当前无法列出其他 Worktree。非 Git 项目可直接查看项目目录。
        </p>
      )}
      <label className="settings-search">
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          aria-label="搜索技能"
          placeholder="搜索技能"
          disabled={target === 'new'}
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {target === 'new' ? (
        <p role="status">
          首次发送消息后才会创建 Worktree，可先选择已有工作区查看技能。
        </p>
      ) : listing ? (
        <SkillEntries listing={listing} query={query} />
      ) : (
        <p role="status">正在加载技能…</p>
      )}
    </section>
  );
}
