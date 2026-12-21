import { ChevronDown, GitBranch } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  WorkspaceChoice,
  WorkspaceOptions,
} from '../../../shared/projects';

export function WorkspacePicker({
  projectId,
  remote,
  branch,
  choice,
  select,
}: {
  projectId: string;
  remote?: boolean;
  branch?: string;
  choice?: WorkspaceChoice;
  select: (choice?: WorkspaceChoice) => void;
}) {
  const [options, setOptions] = useState<WorkspaceOptions>();
  useEffect(() => {
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading || document.hidden) return;
      loading = true;
      try {
        const next = await window.lure.projects.workspaces(projectId);
        if (active) setOptions(next);
      } catch {
        // HEAD remains available even if enumeration fails. Never change a draft's target.
      } finally {
        loading = false;
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [projectId]);
  const current =
    choice?.kind === 'existing' ? choice.id : (choice?.kind ?? 'local');
  const selected = options?.worktrees.find((item) => item.id === current);
  return (
    <>
      <div
        className="chat-picker workspace-picker"
        title={selected?.path ?? '选择新会话的工作目录'}
      >
        <select
          aria-label="工作区"
          value={current}
          onChange={(event) => {
            const value = event.target.value;
            select(
              value === 'local'
                ? undefined
                : value === 'new'
                  ? { kind: 'new' }
                  : { kind: 'existing', id: value },
            );
          }}
        >
          <option value="local">{remote ? '远程目录' : '本地目录'}</option>
          <option value="new">新建 Worktree</option>
          {choice?.kind === 'existing' && !selected && (
            <option value={current} disabled>
              已选 Worktree
            </option>
          )}
          {!!options?.worktrees.length && (
            <optgroup label="复用已有 Worktree">
              {options.worktrees.map((item) => (
                <option key={item.id} value={item.id} title={item.path}>
                  {item.branch}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <ChevronDown size={12} aria-hidden="true" />
      </div>
      {choice?.kind === 'new' && (
        <div
          className="chat-picker workspace-picker"
          title="首次发送时从所选提交创建独立分支，不复制未提交的修改"
        >
          <GitBranch size={14} aria-hidden="true" />
          <select
            aria-label="基准分支"
            value={choice.base ?? ''}
            onChange={(event) =>
              select({ kind: 'new', base: event.target.value || undefined })
            }
          >
            <option value="">当前 HEAD{branch ? ` · ${branch}` : ''}</option>
            {choice.base && !options?.branches.includes(choice.base) && (
              <option value={choice.base}>{choice.base}</option>
            )}
            {options?.branches.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </div>
      )}
    </>
  );
}
