import { useEffect, useRef, useState, type ReactNode } from "react";
import { Folder } from "lucide-react";
import type { Project } from "../lib/bridge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";

/** 应用级项目切换器，独立管理选择、键盘与焦点，不依赖页面导航。 */
export function ProjectSwitcher({
  projects,
  active,
  loading,
  status,
  isRunning,
  onSelect,
  onClose,
  onRestoreFocus,
}: {
  projects: Project[];
  active: string | null;
  loading: boolean;
  status: (path: string) => ReactNode;
  isRunning: (path: string) => boolean;
  onSelect: (project: Project) => void;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const running: Project[] = [];
  const stopped: Project[] = [];
  for (const project of projects)
    (isRunning(project.path) ? running : stopped).push(project);
  const ordered = [...running, ...stopped];
  const [selectedPath, setSelectedPath] = useState(active);
  const selected = Math.max(
    0,
    ordered.findIndex((project) => project.path === selectedPath),
  );
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const previousFocus = useRef(document.activeElement as HTMLElement | null);
  const choose = (index: number) => {
    const project = ordered[index];
    if (project) onSelect(project);
  };
  const highlight = (index: number) => {
    setSelectedPath(ordered[index]?.path ?? null);
    buttons.current[index]?.focus({ preventScroll: true });
    buttons.current[index]?.scrollIntoView?.({ block: "nearest" });
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const controlNavigation =
        event.ctrlKey && ["j", "k"].includes(event.key.toLowerCase());
      if (
        event.isComposing ||
        event.metaKey ||
        (event.ctrlKey && !controlNavigation) ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      } else if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        controlNavigation
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (ordered.length)
          highlight(
            (selected +
              (event.key === "ArrowDown" ||
              (controlNavigation && event.key.toLowerCase() === "j")
                ? 1
                : -1) +
              ordered.length) %
              ordered.length,
          );
      } else if (
        event.key === "Enter" &&
        buttons.current.includes(document.activeElement as HTMLButtonElement)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(selected);
      } else if (/^[1-9]$/.test(event.key) && running[Number(event.key) - 1]) {
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(Number(event.key) - 1);
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="project-switcher"
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          if (buttons.current[selected]) {
            event.preventDefault();
            highlight(selected);
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (previousFocus.current?.isConnected) previousFocus.current.focus();
          else requestAnimationFrame(onRestoreFocus);
        }}
      >
        <header className="project-switcher-header">
          <DialogTitle className="project-switcher-title">切换项目</DialogTitle>
        </header>
        <div className="project-switcher-list">
          {[
            { label: "运行中", items: running, offset: 0 },
            { label: "非运行中", items: stopped, offset: running.length },
          ].map(
            (group) =>
              group.items.length > 0 && (
                <div key={group.label}>
                  {group.label === "非运行中" && running.length > 0 && (
                    <hr className="project-switcher-separator" />
                  )}
                  <div
                    role="group"
                    aria-label={group.label}
                    className="project-switcher-group"
                  >
                    <p className="project-switcher-group-label">
                      {group.label}
                    </p>
                    {group.items.map((project, groupIndex) => {
                      const index = group.offset + groupIndex;
                      return (
                        <button
                          key={project.path}
                          ref={(element) => {
                            buttons.current[index] = element;
                          }}
                          aria-pressed={selected === index}
                          onFocus={() => setSelectedPath(project.path)}
                          onMouseMove={() => highlight(index)}
                          onClick={() => choose(index)}
                          className="project-switcher-item"
                          title={project.path}
                        >
                          <span
                            className="project-switcher-folder"
                            aria-hidden="true"
                          >
                            <Folder size={18} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="project-switcher-name">
                              {project.name}
                            </span>
                            <span className="project-switcher-path">
                              {project.path}
                            </span>
                          </span>
                          {status(project.path)}
                          {index < Math.min(running.length, 9) && (
                            <kbd className="project-switcher-shortcut">
                              {index + 1}
                            </kbd>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ),
          )}
          {!ordered.length && (
            <p className="project-switcher-empty">
              {loading ? "正在读取项目…" : "尚未添加项目"}
            </p>
          )}
        </div>
        <DialogDescription className="project-switcher-footer">
          <span>
            <span className="project-switcher-key">↑ ↓ / Ctrl J K</span> 选择
          </span>
          <span>
            <span className="project-switcher-key">Enter</span> 打开
          </span>
          {running.length > 0 && (
            <span>
              <span className="project-switcher-key">1–9</span> 运行中
            </span>
          )}
          <span>
            <span className="project-switcher-key">Esc</span> 关闭
          </span>
        </DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
