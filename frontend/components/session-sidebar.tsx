import { useId, type ReactNode, type Ref } from "react";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
} from "lucide-react";
import type { Project } from "../lib/bridge";
import type { ActiveRun } from "../lib/managed-chat-bridge";
import { sessionTitle, type WorkspaceView } from "../lib/workspace";
import { Button } from "./ui/button";

export function SessionSidebar({
  ref,
  projects,
  runs,
  view,
  expanded,
  loading,
  readFailed,
  adding,
  disabled,
  issue,
  onAdd,
  onBrowse,
  onNew,
  onRun,
  renderHistory,
}: {
  ref: Ref<HTMLElement>;
  projects: Project[];
  runs: ActiveRun[];
  view: WorkspaceView;
  expanded: string | null;
  loading: boolean;
  readFailed: boolean;
  adding: boolean;
  disabled: boolean;
  issue?: ReactNode;
  onAdd?: () => void;
  onBrowse: (project: Project) => void;
  onNew: (project: Project) => void;
  onRun: (project: Project, run: ActiveRun) => void;
  renderHistory: (project: Project) => ReactNode;
}) {
  const id = useId();
  const running = runs.filter((run) => run.busy);
  const active = view.kind === "start" ? undefined : view.project.path;
  return (
    <aside ref={ref} className="session-sidebar" aria-label="会话列表">
      <div className="session-sidebar-header">
        <h2>会话</h2>
      </div>
      <section className="session-running" aria-labelledby={`${id}-running`}>
        <div className="session-section-heading">
          <h3 id={`${id}-running`}>
            <Activity size={15} aria-hidden="true" />
            正在执行
          </h3>
          {running.length > 0 && (
            <span
              className="session-count"
              aria-label={`${running.length} 个正在执行的会话`}
            >
              {running.length}
            </span>
          )}
        </div>
        <div className="session-sidebar-scroll">
          {running.length ? (
            <ul role="list" aria-label="正在执行的会话列表">
              {running.map((run) => {
                const project = projects.find(
                  (item) => item.path === run.project,
                ) ?? {
                  path: run.project,
                  name:
                    run.project.split(/[/\\]/).filter(Boolean).at(-1) ??
                    run.project,
                };
                const title =
                  run.isDraft && !run.title.trim()
                    ? "新会话"
                    : sessionTitle(run.title);
                const selected =
                  active === run.project &&
                  (run.isDraft
                    ? view.kind === "draft" && view.id === run.reference
                    : view.kind === "session" &&
                      view.reference === run.reference);
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      className="session-entry session-running-item"
                      aria-current={selected ? "true" : undefined}
                      title={`${title} · ${project.path}`}
                      disabled={disabled}
                      onClick={() => onRun(project, run)}
                    >
                      <span
                        className="session-running-dot"
                        aria-hidden="true"
                      />
                      <span className="session-entry-text">
                        <strong>{title}</strong>
                        <span className="session-entry-detail">
                          {project.name}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="session-sidebar-empty">暂无正在执行的会话</p>
          )}
        </div>
      </section>
      <section className="session-projects" aria-labelledby={`${id}-projects`}>
        <div className="session-section-heading">
          <h3 id={`${id}-projects`}>项目</h3>
          {onAdd && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="添加项目"
              className="session-add-project"
              onClick={onAdd}
              disabled={loading || readFailed || adding || disabled}
            >
              <FolderPlus aria-hidden="true" />
              {adding ? "正在添加…" : "添加项目"}
            </Button>
          )}
        </div>
        <div
          className="session-sidebar-scroll session-project-scroll"
          aria-busy={loading}
        >
          {issue}
          {projects.length ? (
            <ul role="list" aria-label="项目列表">
              {projects.map((project, index) => {
                const open = expanded === project.path;
                const group = `${id}-project-${index}`;
                const Chevron = open ? ChevronDown : ChevronRight;
                const Icon = open ? FolderOpen : Folder;
                return (
                  <li key={project.path}>
                    <div className="session-project-line">
                      <button
                        type="button"
                        className="session-project-row"
                        data-project-row
                        aria-current={
                          active === project.path ? "true" : undefined
                        }
                        aria-expanded={open}
                        aria-controls={group}
                        title={project.path}
                        onClick={() => onBrowse(project)}
                      >
                        <Chevron size={14} aria-hidden="true" />
                        <Icon size={17} aria-hidden="true" />
                        <span>{project.name}</span>
                      </button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`在 ${project.name} 新建会话`}
                        title={`在 ${project.name} 新建会话`}
                        disabled={disabled}
                        onClick={() => onNew(project)}
                      >
                        <Plus aria-hidden="true" />
                      </Button>
                    </div>
                    <div id={group} hidden={!open}>
                      {open && renderHistory(project)}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : !readFailed ? (
            <p className="session-sidebar-empty">
              {loading ? "正在读取项目…" : "尚未添加项目"}
            </p>
          ) : null}
        </div>
      </section>
    </aside>
  );
}
