import type { ReactNode } from "react";
import { FolderOpen, FolderPlus, Plus } from "lucide-react";
import type { Project } from "../lib/bridge";
import { Button } from "./ui/button";

export function WorkspaceStart({
  project,
  hasProjects,
  loading,
  readFailed,
  registering,
  disabled,
  issues,
  onAdd,
  onNew,
}: {
  project?: Project;
  hasProjects: boolean;
  loading: boolean;
  readFailed: boolean;
  registering: boolean;
  disabled: boolean;
  issues?: ReactNode;
  onAdd: () => void;
  onNew: (project: Project) => void;
}) {
  const firstUse = !project && !hasProjects && !loading && !readFailed;
  const Icon = firstUse ? FolderPlus : FolderOpen;
  const title =
    project?.name ??
    (loading
      ? "正在读取项目"
      : readFailed && !hasProjects
        ? "无法读取项目"
        : firstUse
          ? "添加第一个项目"
          : "选择一个项目");
  return (
    <section
      className="workspace-start"
      aria-label={project ? "项目工作区" : "开始使用"}
    >
      <div className="workspace-start-content">
        <span className="workspace-start-icon" aria-hidden="true">
          <Icon size={25} />
        </span>
        <h1 tabIndex={-1} data-workspace-heading>
          {title}
        </h1>
        {project ? (
          <>
            <p className="workspace-start-path">{project.path}</p>
            <p>从左侧继续已有对话，或在这个目录里开始新会话。</p>
            <Button
              data-workspace-action
              className="workspace-primary"
              onClick={() => onNew(project)}
              disabled={disabled}
            >
              <Plus />
              新建会话
            </Button>
          </>
        ) : firstUse ? (
          <>
            <p>选择一个本地目录。Pi 会在这个目录里工作。</p>
            <Button
              data-workspace-action
              className="workspace-primary"
              aria-label="选择项目目录"
              onClick={onAdd}
              disabled={registering || disabled}
            >
              <FolderPlus />
              {registering ? "正在添加…" : "选择项目目录"}
            </Button>
          </>
        ) : loading ? (
          <p role="status">正在查找已添加的本地目录…</p>
        ) : hasProjects ? (
          <p>
            在左侧展开项目，选择历史对话；也可以直接从「正在执行」回到任务。
          </p>
        ) : null}
        {issues}
      </div>
    </section>
  );
}
