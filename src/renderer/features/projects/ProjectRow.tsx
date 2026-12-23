import {
  Archive,
  Circle,
  CircleAlert,
  Clock3,
  GitFork,
  LoaderCircle,
  RefreshCw,
  SquarePen,
} from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import type { SessionList } from '../../../shared/chat';
import type { Project } from '../../../shared/projects';
import type { ChatStore } from '../conversation/store';
import { measureSessionTitle, SessionTitle } from '../sessions/SessionTitle';
import { ProjectIcon, projectLabel, projectLocation } from './ProjectIdentity';
import { relativeTime, type Sidebar } from './sidebar';

export function ProjectRow({
  project,
  chat,
  active,
  showSelection,
  expanded,
  sidebar,
  running,
  retrying,
  now,
  filtered,
  allowBlank,
  select,
  onArchived,
  sessions,
}: {
  project: Project;
  chat: ChatStore;
  active: boolean;
  showSelection: boolean;
  expanded: boolean;
  sidebar: Sidebar;
  running: Set<string>;
  retrying: Set<string>;
  now: number;
  filtered: boolean;
  allowBlank: boolean;
  select: (id: string, sessionId: string | null) => void;
  onArchived: (id: string) => void;
  sessions: SessionList;
}) {
  const { id } = project;
  const [archive, setArchive] = useState<
    'confirm' | 'saving' | 'busy' | 'failed'
  >();
  async function confirmArchive() {
    setArchive('saving');
    try {
      await window.lure.projects.setStatus(id, 'archived');
      onArchived(id);
    } catch (error) {
      setArchive(
        error instanceof Error && error.message === 'busy' ? 'busy' : 'failed',
      );
    }
  }
  const selected = useStore(
    chat.store,
    (state) => state.threads[id]?.sessionId,
  );
  const hasBlank = useStore(chat.store, (state) => state.threads[id]?.hasBlank);
  const unread = useStore(chat.store, (state) => state.unread);
  const blank = allowBlank && hasBlank;
  const hasSessions = blank || sessions.length > 0;
  const count = sessions.filter((s) => running.has(s.id)).length;
  const hasUnread = sessions.some((s) => unread.has(s.id));
  const compact = sessions.filter(
    (item, index) =>
      index < 6 ||
      running.has(item.id) ||
      (active && showSelection && selected === item.id),
  );
  const extra = sessions.length - compact.length;
  const all = filtered || sidebar.all[id] === true;
  const [filterCollapsed, setFilterCollapsed] = useState(false);
  const showSessions = hasSessions && (filtered ? !filterCollapsed : expanded);
  const projectName = projectLabel(project);

  const busy = useStore(chat.store, (state) => {
    const t = state.threads[id];
    return !!t?.loading;
  });
  function open(sessionId: string | null) {
    select(id, sessionId);
  }
  return (
    <li>
      <div className="workspace-project-row">
        <button
          className="workspace-project-item"
          type="button"
          aria-current={active ? 'true' : undefined}
          aria-expanded={hasSessions ? showSessions : undefined}
          aria-label={projectName}
          title={projectLocation(project)}
          aria-description={
            !showSessions && count ? `${count} 个任务运行中` : undefined
          }
          onClick={() => {
            if (!hasSessions) open(null);
            else if (filtered) setFilterCollapsed(!filterCollapsed);
            else sidebar.toggle('expanded', id, !expanded);
          }}
        >
          <ProjectIcon
            project={project}
            size={16}
            open={showSessions || (active && !hasSessions)}
          />
          <span className="workspace-project-label">
            {project.name}
            {project.machine && (
              <span className="env-machine">{project.machine.name}</span>
            )}
          </span>
          {!showSessions && hasUnread && (
            <Circle
              className="project-unread"
              size={7}
              fill="currentColor"
              role="img"
              aria-label="有未读回复"
            />
          )}
          {!showSessions && count > 0 && (
            <span className="project-running" title={`${count} 个任务运行中`}>
              <LoaderCircle
                className="workspace-session-spinner"
                size={13}
                aria-hidden="true"
              />
              {count}
            </span>
          )}
        </button>
        <button
          className="workspace-project-action"
          aria-label="归档项目"
          title={`归档项目：${projectName}`}
          aria-expanded={!!archive}
          disabled={archive === 'saving'}
          type="button"
          onClick={() => setArchive(archive ? undefined : 'confirm')}
        >
          <Archive size={15} aria-hidden="true" />
        </button>
        <button
          className="workspace-project-action"
          aria-label="新建对话"
          title={`在 ${projectName} 中新建对话`}
          disabled={busy}
          type="button"
          onClick={() => open(null)}
        >
          <SquarePen size={15} aria-hidden="true" />
        </button>
      </div>
      {archive && (
        <div className="workspace-project-notice model-actions">
          <p>归档后保留本地文件和历史对话，可在「设置 → 已归档项目」中恢复。</p>
          {archive === 'busy' && (
            <p role="alert">请先停止该项目的任务或等待执行完成。</p>
          )}
          {archive === 'failed' && <p role="alert">归档失败，请重试。</p>}
          <button
            className="model-button"
            type="button"
            disabled={archive === 'saving'}
            onClick={() => void confirmArchive()}
          >
            确认归档
          </button>
          <button
            className="model-button"
            type="button"
            disabled={archive === 'saving'}
            onClick={() => setArchive(undefined)}
          >
            取消
          </button>
        </div>
      )}
      {showSessions && (
        <ul className="workspace-sessions" aria-label={`${projectName} 的对话`}>
          {blank && (
            <li>
              <button
                type="button"
                aria-current={
                  active && showSelection && selected === null
                    ? 'true'
                    : undefined
                }
                disabled={busy}
                onClick={() => open(null)}
              >
                空白对话
              </button>
            </li>
          )}
          {(all ? sessions : compact).map((item) => {
            const state = running.has(item.id) ? 'running' : item.activity;
            const retry = retrying.has(item.id);
            const label = retry
              ? '模型重试中'
              : state === 'running'
                ? '生成中'
                : state === 'failed'
                  ? '执行失败'
                  : state === 'recovery'
                    ? '等待恢复'
                    : unread.has(item.id)
                      ? '已完成，未查看'
                      : undefined;
            const time = item.updated
              ? new Date(item.updated).toLocaleString()
              : undefined;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  title={[
                    item.title,
                    item.worktreePath && `Worktree · ${item.worktreePath}`,
                    label,
                    time,
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  aria-current={
                    active && showSelection && selected === item.id
                      ? 'true'
                      : undefined
                  }
                  disabled={busy}
                  onMouseEnter={measureSessionTitle}
                  onClick={() => open(item.id)}
                >
                  {label && (
                    <span
                      className="session-indicator"
                      role="img"
                      aria-label={label}
                    >
                      {retry ? (
                        <RefreshCw
                          className="workspace-session-spinner"
                          size={14}
                        />
                      ) : state === 'running' ? (
                        <LoaderCircle
                          className="workspace-session-spinner"
                          size={14}
                        />
                      ) : state === 'failed' ? (
                        <CircleAlert size={14} />
                      ) : state === 'recovery' ? (
                        <Clock3 size={14} />
                      ) : (
                        <Circle size={7} fill="currentColor" />
                      )}
                    </span>
                  )}
                  {item.worktreePath && (
                    <GitFork size={14} aria-hidden="true" />
                  )}
                  <SessionTitle>{item.title}</SessionTitle>
                  {item.updated !== undefined && (
                    <time
                      title={time}
                      dateTime={new Date(item.updated).toISOString()}
                      aria-hidden="true"
                    >
                      {relativeTime(item.updated, now)}
                    </time>
                  )}
                </button>
              </li>
            );
          })}
          {!filtered && extra > 0 && (
            <li>
              <button
                type="button"
                className="session-more"
                aria-expanded={all}
                onClick={() => sidebar.toggle('all', id, !all)}
              >
                {all ? '收起对话' : `展开其余 ${extra} 个对话`}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
