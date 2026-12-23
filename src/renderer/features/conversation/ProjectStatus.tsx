import { GitBranch } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { ModelUsage, ProviderKind } from '../../../shared/models';
import type {
  GitStatus,
  Project,
  WorkspaceChoice,
} from '../../../shared/projects';
import {
  ProjectIcon,
  projectLabel,
  projectLocation,
} from '../projects/ProjectIdentity';
import { WorkspacePicker } from './WorkspacePicker';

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

function RepositoryStatus({ status }: { status?: GitStatus | null }) {
  if (status === undefined) return null;
  if (status?.state === 'not-repository') return <span>非 Git 仓库</span>;
  if (!status || status.state === 'unavailable')
    return <span>Git 状态不可用</span>;
  const { name, branch, ahead, behind, changes, changedFiles } = status;
  const details = [
    `${name} · ${branch}`,
    ahead && `领先 ${ahead}`,
    behind && `落后 ${behind}`,
    !changedFiles && '工作区干净',
    ...(Object.keys(labels) as (keyof typeof labels)[]).map(
      (key) => changes[key] && `${labels[key]} ${changes[key]}`,
    ),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      className="project-status-repo"
      aria-description={details}
      title={details}
    >
      <span className="project-status-name">
        <GitBranch size={14} aria-hidden="true" />
        <span>{branch}</span>
      </span>
      {ahead > 0 && <span>↑{ahead}</span>}
      {behind > 0 && <span>↓{behind}</span>}
      <span
        className="project-status-state"
        data-dirty={changedFiles > 0}
        data-conflict={changes.conflicted > 0}
      >
        {changedFiles ? `${changedFiles} 个文件` : '干净'}
        {changes.conflicted > 0 && ` · ${changes.conflicted} 冲突`}
      </span>
    </div>
  );
}

function useStatus<T>(
  id: string,
  read: (id: string) => Promise<T>,
  interval: number,
) {
  const [status, setStatus] = useState<T | null>();
  useEffect(() => {
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const next = await read(id);
        if (active) setStatus(next);
      } catch {
        if (active) setStatus(null);
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, interval);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [id, read, interval]);
  return status;
}

const resetTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function usageText(usage: ModelUsage) {
  if (usage.kind === 'deepseek') {
    const amounts = usage.balances.map(
      ({ currency, total }) => `${currency === 'CNY' ? '¥' : '$'}${total}`,
    );
    return `余额 ${amounts.join(' · ')}`;
  }
  const percent = Number(usage.remainingPercent.toFixed(2));
  return `周剩余 ${percent}% · ${resetTime.format(usage.resetsAt)} 重置`;
}

function ModelStatus({
  id,
  kind,
  running,
}: {
  id: string;
  kind: ModelUsage['kind'];
  running: boolean;
}) {
  const usage = useStatus(
    id,
    window.lure.models.usage,
    running ? 60_000 : 120_000,
  );
  const codex = kind === 'openai_codex';
  const label = codex ? '周额度' : '余额';
  return (
    <span
      className="model-usage"
      title={
        codex ? 'OpenAI Codex 订阅周额度（本地时间）' : 'DeepSeek 账户余额'
      }
    >
      {usage === undefined
        ? `${label} …`
        : usage
          ? usageText(usage)
          : `${label}不可用`}
    </span>
  );
}

export function ProjectStatus({
  project,
  sessionId,
  workspace,
  selectWorkspace,
  running,
  provider,
  children,
}: {
  children?: ReactNode;
  project: Project;
  sessionId?: string | null;
  workspace?: WorkspaceChoice;
  selectWorkspace?: (choice?: WorkspaceChoice) => void;
  running: boolean;
  provider?: { providerId: string; kind: ProviderKind };
}) {
  const read = useCallback(
    (id: string) =>
      sessionId
        ? window.lure.projects.gitStatus(id, sessionId)
        : window.lure.projects.gitStatus(id),
    [sessionId],
  );
  const status = useStatus(project.id, read, running ? 5000 : 15000);
  const repo = status?.state === 'repository' ? status : undefined;
  const current = repo?.workspace;
  const picker = selectWorkspace && (repo || workspace);
  return (
    <div className="project-status">
      <section className="project-status-git" aria-label="项目与 Git 状态">
        <span
          className="project-status-name"
          title={projectLocation(project, current?.path)}
        >
          <ProjectIcon project={project} size={14} />
          <span>{projectLabel(project)}</span>
        </span>
        {picker && (
          <WorkspacePicker
            remote={!!project.machine}
            projectId={project.id}
            branch={repo?.branch}
            choice={workspace}
            select={selectWorkspace}
          />
        )}
        {current && <span title={current.path}>Worktree</span>}
        {!(picker && workspace) && <RepositoryStatus status={status} />}
      </section>
      {children}
      {provider && provider.kind !== 'openai_compatible' && (
        <ModelStatus
          key={provider.providerId}
          id={provider.providerId}
          kind={provider.kind}
          running={running}
        />
      )}
    </div>
  );
}
