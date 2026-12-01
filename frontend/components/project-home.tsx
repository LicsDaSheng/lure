import type { ReactNode } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  CirclePause,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  Play,
  Plus,
  Search,
  Terminal,
} from "lucide-react";
import type { Project } from "../lib/bridge";
import { cn } from "../lib/utils";
import type { WorkspaceMode } from "./mode-picker";
import { Button } from "./ui/button";

export function ProjectHome({
  projects,
  visible,
  running,
  loading,
  filter,
  view,
  sort,
  modes,
  isRunning,
  status,
  onFilter,
  onView,
  onSort,
  onReset,
  onOpen,
  onCreate,
}: {
  projects: Project[];
  visible: Project[];
  running: number;
  loading: boolean;
  filter: string;
  view: "grid" | "list";
  sort: string;
  modes: Record<string, WorkspaceMode>;
  isRunning: (path: string) => boolean;
  status: (path: string) => ReactNode;
  onFilter: (filter: string) => void;
  onView: (view: "grid" | "list") => void;
  onSort: (sort: string) => void;
  onReset: () => void;
  onOpen: (project: Project) => void;
  onCreate: () => void;
}) {
  const counts = [projects.length, running, projects.length - running];
  return (
    <div className="project-home">
      <div className="workspace-hero">
        <div className="workspace-intro">
          <h1>项目工作区</h1>
          <p>选择一个项目，以终端或对话模式继续工作。</p>
          <div
            className="workspace-stats"
            aria-label="项目概览"
            aria-busy={loading}
          >
            {[
              { label: "项目总数", Icon: Folder, tone: "purple" },
              { label: "运行中", Icon: Play, tone: "green" },
              { label: "未打开", Icon: CirclePause, tone: "blue" },
            ].map(({ label, Icon, tone }, index) => (
              <div className="workspace-stat" key={label}>
                <span className={cn("stat-icon", tone)}>
                  <Icon size={19} />
                </span>
                <span>
                  <strong>{loading ? "—" : counts[index]}</strong>
                  <span className="stat-label">{label}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="project-controls">
        <div className="project-filters" aria-label="项目筛选">
          {[
            ["all", "全部"],
            ["running", "运行中"],
            ["closed", "未打开"],
          ].map(([value, label], index) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              aria-pressed={filter === value}
              onClick={() => onFilter(value)}
              className="project-filter"
            >
              {value !== "all" && (
                <span className={cn("filter-dot", value)} aria-hidden="true" />
              )}
              {label}
              <span className="filter-count" aria-hidden="true">
                {loading ? "—" : counts[index]}
              </span>
            </button>
          ))}
        </div>
        <div className="project-display-controls">
          <div
            className="project-view-toggle"
            role="group"
            aria-label="项目视图"
          >
            <button
              aria-label="网格视图"
              title="网格视图"
              aria-pressed={view === "grid"}
              onClick={() => onView("grid")}
            >
              <LayoutGrid size={16} />
            </button>
            <button
              aria-label="列表视图"
              title="列表视图"
              aria-pressed={view === "list"}
              onClick={() => onView("list")}
            >
              <List size={17} />
            </button>
          </div>
          <label className="project-sort">
            <select
              aria-label="项目排序"
              value={sort}
              onChange={(event) => onSort(event.target.value)}
            >
              <option value="default">默认排序</option>
              <option value="name">名称排序</option>
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </label>
        </div>
      </div>
      <div
        className="project-results"
        aria-label="项目列表"
        aria-busy={loading}
      >
        {loading ? (
          <p role="status" className="p-4 text-muted-foreground">
            正在读取项目…
          </p>
        ) : visible.length ? (
          <div
            className={cn(
              "project-collection",
              view === "list" && "project-collection-list",
            )}
          >
            {visible.map((project) => (
              <button
                key={project.path}
                className="project-card"
                aria-label={`打开项目 ${project.name}`}
                onClick={() => onOpen(project)}
              >
                <div className="project-card-content">
                  <span className="project-folder" aria-hidden="true">
                    <span />
                  </span>
                  <div className="project-card-details">
                    <h2 title={project.name}>{project.name}</h2>
                    <p title={project.path}>{project.path}</p>
                    <div className="project-badges">
                      <span
                        className={cn(
                          "project-state",
                          isRunning(project.path) && "is-running",
                        )}
                      >
                        {status(project.path)}
                        {isRunning(project.path) ? "运行中" : "未打开"}
                      </span>
                      {modes[project.path] && (
                        <span className="project-mode">
                          {modes[project.path] === "chat"
                            ? "对话模式"
                            : "终端模式"}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="project-card-footer">
                  <span>
                    <Terminal size={14} />
                    {modes[project.path] ? "继续工作" : "打开工作区"}
                  </span>
                  <ArrowUpRight size={15} />
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="project-empty">
            <span className="project-empty-icon">
              {projects.length ? (
                <Search size={28} />
              ) : (
                <FolderPlus size={28} />
              )}
            </span>
            <h2>
              {projects.length
                ? "没有符合筛选条件的项目"
                : "从一个本地项目开始"}
            </h2>
            <p>
              {projects.length
                ? "试试其他项目名称、路径，或调整筛选条件。"
                : "选择工作目录，让 Pi 与你一起开始工作。"}
            </p>
            {projects.length ? (
              <Button variant="outline" onClick={onReset}>
                重置筛选
              </Button>
            ) : (
              <Button onClick={onCreate}>
                <Plus />
                选择项目目录
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
