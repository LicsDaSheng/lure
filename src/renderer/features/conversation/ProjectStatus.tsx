import { Folder, GitBranch, GitFork } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GitStatus, Project } from '../../../shared/projects';

const labels = {
  modified: '修改',
  added: '新增',
  deleted: '删除',
  renamed: '重命名',
  conflicted: '冲突',
  staged: '已暂存',
  unstaged: '未暂存',
  untracked: '未跟踪',
};

function RepositoryStatus({ status }: { status?: GitStatus }) {
  if (!status) return <span>正在读取 Git 状态…</span>;
  if (status.state === 'not-repository') return <span>非 Git 仓库</span>;
  if (status.state === 'unavailable') return <span>Git 状态不可用</span>;
  const { name, branch, ahead, behind, changes } = status;
  const dirty = Object.values(changes).some((count) => count > 0);
  return (
    <>
      <span className="project-status-name" title={`Git 仓库：${name}`}>
        <GitFork size={14} aria-hidden="true" />
        <span>{name}</span>
      </span>
      <span className="project-status-name" title={`Git 分支：${branch}`}>
        <GitBranch size={14} aria-hidden="true" />
        <span>{branch}</span>
      </span>
      {ahead > 0 && <span>领先 {ahead}</span>}
      {behind > 0 && <span>落后 {behind}</span>}
      <span className="project-status-state" data-dirty={dirty}>
        {dirty ? '有变更' : '工作区干净'}
      </span>
      {(Object.keys(labels) as (keyof typeof labels)[]).map((key) =>
        changes[key] ? (
          <span key={key} data-change={key}>
            {labels[key]} {changes[key]}
          </span>
        ) : null,
      )}
    </>
  );
}

export function ProjectStatus({
  project,
  running,
}: {
  project: Project;
  running: boolean;
}) {
  const [status, setStatus] = useState<GitStatus>();
  useEffect(() => {
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const next = await window.lure.projects.gitStatus(project.id);
        if (active) setStatus(next);
      } catch {
        if (active) setStatus({ state: 'unavailable' });
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, running ? 5000 : 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [project.id, running]);
  return (
    <section className="project-status" aria-label="项目与 Git 状态">
      <span className="project-status-name" title={project.path}>
        <Folder size={14} aria-hidden="true" />
        <span>{project.name}</span>
      </span>
      <RepositoryStatus status={status} />
    </section>
  );
}
