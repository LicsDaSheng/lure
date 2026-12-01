import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  Folder,
  LayoutGrid,
  Moon,
  PanelLeft,
  Plus,
  Sun,
  Search,
  X,
} from "lucide-react";
import { Button } from "./components/ui/button";
import { ProjectHome } from "./components/project-home";

const logoUrl = new URL("../assets/logo.svg", import.meta.url).href;
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./components/ui/dialog";
import { ModePicker, type WorkspaceMode } from "./components/mode-picker";
import { ChatPane } from "./components/chat/pane";
import { ChatSessions } from "./lib/chat";
import { chatBridge } from "./lib/chat-bridge";
import { TerminalPane } from "./components/terminal";
import { addProject, bridge, listProjects, type Project } from "./lib/bridge";
import { Sessions } from "./lib/sessions";
import { cn } from "./lib/utils";

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const [modeProject, setModeProject] = useState<Project | null>(null);
  const modeRef = useRef(new Map<string, WorkspaceMode>());
  const [modes, setModes] = useState<Record<string, WorkspaceMode>>({});
  const [active, setActive] = useState<string | null>(null);
  const [dark, setDark] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [sort, setSort] = useState("default");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState<{ path: string; name: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [picker, setPicker] = useState(false);
  const [selection, setSelection] = useState(0);
  const [, refresh] = useReducer((n) => n + 1, 0);
  const sessions = useMemo(() => new Sessions(bridge, refresh), []);
  const chats = useMemo(() => new ChatSessions(chatBridge, refresh), []);
  const sidebarButton = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => {
    setLoading(true);
    void listProjects()
      .then(setProjects)
      .catch((reason) => setError(String(reason)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    const listener = listen<string>("shutdown-error", (event) =>
      setError(event.payload),
    ).catch(() => undefined);
    return () => {
      void listener.then((unlisten) => unlisten?.()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  const focusWorkspace = () =>
    document
      .querySelector<HTMLElement>(
        'section[aria-hidden="false"] .xterm-helper-textarea, section[aria-hidden="false"] [data-chat-input]',
      )
      ?.focus();
  const openProject = useCallback((project: Project) => {
    setPicker(false);
    if (modeRef.current.has(project.path)) {
      setActive(project.path);
      requestAnimationFrame(focusWorkspace);
    } else setModeProject(project);
  }, []);
  const selectMode = (mode: WorkspaceMode) => {
    if (!modeProject) return;
    const path = modeProject.path;
    if (!modeRef.current.has(path)) {
      modeRef.current.set(path, mode);
      setModes((old) => ({ ...old, [path]: mode }));
      setOpened((paths) => [...paths, path]);
    }
    setModeProject(null);
    setActive(path);
    requestAnimationFrame(focusWorkspace);
  };
  const isRunning = (path: string) =>
    modes[path] === "chat"
      ? chats.get(path)?.alive === true
      : sessions.get(path)?.alive === true;
  const running = projects.filter((project) => isRunning(project.path)).length;
  const current = projects.find((project) => project.path === active);
  const changeWorking = useCallback(
    (path: string, value: boolean) =>
      setWorking((old) =>
        old[path] === value ? old : { ...old, [path]: value },
      ),
    [],
  );
  const togglePicker = () => {
    setSelection(
      Math.max(
        0,
        projects.findIndex((project) => project.path === active),
      ),
    );
    setPicker((value) => !value);
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || draft || pickingDirectory || modeProject) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "e") {
        event.preventDefault();
        event.stopImmediatePropagation();
        togglePicker();
        return;
      }
      if (picker) return;
      if (mod && event.key.toLowerCase() === "b") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSidebar((value) => !value);
      }
      if (event.key === "F6") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (document.activeElement?.closest(".xterm, [data-chat-input]"))
          sidebarButton.current?.focus();
        else focusWorkspace();
      }
      if (
        event.key === "Escape" &&
        active &&
        !document.activeElement?.closest(".xterm, [data-chat-input]")
      )
        focusWorkspace();
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  useEffect(() => {
    if (picker)
      document
        .querySelector(`[data-project-index="${selection}"]`)
        ?.scrollIntoView({ block: "nearest" });
  }, [picker, selection]);
  const create = async () => {
    setPickingDirectory(true);
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择项目目录",
      });
      if (typeof selected === "string")
        setDraft({
          path: selected,
          name: selected.split(/[/\\]/).filter(Boolean).at(-1) ?? "",
        });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPickingDirectory(false);
    }
  };
  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const next = await addProject(draft.path, draft.name);
      setProjects(next);
      setDraft(null);
      if (active) openProject(next.at(-1)!);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  };
  const close = async (path: string) => {
    try {
      if (modeRef.current.get(path) === "chat") await chats.close(path);
      else await sessions.close(path);
      modeRef.current.delete(path);
      setModes((old) => {
        const next = { ...old };
        delete next[path];
        return next;
      });
      setOpened((paths) => paths.filter((value) => value !== path));
      setActive((current) => (current === path ? null : current));
      changeWorking(path, false);
    } catch (reason) {
      setError(String(reason));
    }
  };
  const status = (path: string) => {
    const running = isRunning(path);
    const busy =
      running &&
      (modes[path] === "chat"
        ? chats.get(path)?.busy
        : sessions.get(path)?.status === "running" && working[path]);
    return (
      <span
        aria-label={busy ? "Pi 正在工作" : running ? "Pi 已打开" : "未打开"}
        className={cn(
          "inline-block size-1.5 shrink-0 rounded-full",
          busy
            ? "working bg-red-500 text-red-500"
            : running
              ? "bg-emerald-500"
              : "bg-zinc-400 dark:bg-zinc-600",
        )}
      />
    );
  };
  const search = query.trim().toLocaleLowerCase();
  const visible = projects.filter(
    (project) =>
      (filter === "all" ||
        (filter === "running"
          ? isRunning(project.path)
          : !isRunning(project.path))) &&
      (!search ||
        `${project.name} ${project.path}`.toLocaleLowerCase().includes(search)),
  );
  if (sort === "name")
    visible.sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN", {
        numeric: true,
        sensitivity: "base",
      }),
    );
  return (
    <div className="app-shell flex h-full flex-col bg-background text-foreground">
      <header className="app-toolbar">
        <Button
          ref={sidebarButton}
          variant="ghost"
          size="icon"
          aria-label="切换侧栏"
          title="切换侧栏 ⌘/Ctrl B"
          onClick={() => setSidebar((value) => !value)}
        >
          <PanelLeft />
        </Button>
        <Button
          variant="ghost"
          className="app-brand"
          onClick={() => setActive(null)}
        >
          <img src={logoUrl} width={34} height={34} alt="" />
          <span>Lure</span>
        </Button>
        <span className="app-version">v0.4.0</span>
        {current && (
          <>
            <span className="mx-1 text-muted-foreground">/</span>
            <span className="toolbar-project-name min-w-0 truncate">
              {current.name}
            </span>
            <span className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {modes[current.path] === "chat" ? "对话" : "终端"}
            </span>
          </>
        )}
        <div className="toolbar-actions">
          {!active && (
            <label className="project-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索项目"
                placeholder="搜索项目名称或路径…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label={dark ? "切换浅色主题" : "切换深色主题"}
            onClick={() => setDark((value) => !value)}
          >
            {dark ? <Sun /> : <Moon />}
          </Button>
          <Button disabled={pickingDirectory} onClick={() => void create()}>
            <Plus />
            新建项目
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <aside aria-label="项目导航" className="project-sidebar">
            <button
              onClick={() => setActive(null)}
              aria-current={!active ? "page" : undefined}
              className={cn("sidebar-home", !active && "is-selected")}
            >
              <LayoutGrid size={15} />
              项目
              <span className="sidebar-count">{projects.length}</span>
            </button>
            <div className="sidebar-section-label">
              本地工作区
              <button
                className="ml-auto rounded p-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                title="切换项目 ⌘/Ctrl E"
                aria-label="切换项目"
                onClick={togglePicker}
              >
                <span className="font-mono">⌘ E</span>
              </button>
            </div>
            <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto">
              {projects.map((project) => (
                <button
                  key={project.path}
                  onClick={() => openProject(project)}
                  title={project.path}
                  aria-current={active === project.path ? "page" : undefined}
                  className={cn(
                    "sidebar-project",
                    active === project.path && "is-selected",
                  )}
                >
                  <Folder
                    size={14}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {project.name}
                  </span>
                  {modes[project.path] && (
                    <span className="text-[10px] text-muted-foreground">
                      {modes[project.path] === "chat" ? "对话" : "终端"}
                    </span>
                  )}
                  {status(project.path)}
                </button>
              ))}
            </nav>
            <div className="sidebar-local">
              <span aria-hidden="true" />
              本地运行 · 由 Pi 驱动
            </div>
          </aside>
        )}
        <main className="relative min-w-0 flex-1">
          {!active && (
            <ProjectHome
              projects={projects}
              visible={visible}
              running={running}
              loading={loading}
              filter={filter}
              view={view}
              sort={sort}
              modes={modes}
              isRunning={isRunning}
              status={status}
              onFilter={setFilter}
              onView={setView}
              onSort={setSort}
              onReset={() => {
                setFilter("all");
                setQuery("");
              }}
              onOpen={openProject}
              onCreate={() => void create()}
            />
          )}
          {opened.map((path) =>
            modes[path] === "chat" ? (
              <ChatPane
                key={path}
                path={path}
                active={active === path}
                sessions={chats}
                onClose={() => void close(path)}
                onError={setError}
              />
            ) : (
              <TerminalPane
                key={path}
                path={path}
                active={active === path}
                dark={dark}
                sessions={sessions}
                onClose={() => void close(path)}
                onWorking={changeWorking}
                onError={setError}
              />
            ),
          )}
        </main>
      </div>
      {error && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-[80] flex max-w-md items-start gap-3 rounded-xl border bg-card p-4 shadow-xl"
        >
          <div>
            <p className="font-medium">操作未完成</p>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {error}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="mt-2"
              onClick={() => {
                setError("");
                load();
              }}
            >
              重新读取项目
            </Button>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭错误提示"
            onClick={() => setError("")}
          >
            <X />
          </Button>
        </div>
      )}
      <ModePicker
        project={modeProject}
        onCancel={() => {
          setModeProject(null);
          requestAnimationFrame(focusWorkspace);
        }}
        onSelect={selectMode}
      />
      <Dialog
        open={!!draft}
        onOpenChange={(value) => {
          if (!value && !saving) {
            setDraft(null);
            requestAnimationFrame(focusWorkspace);
          }
        }}
      >
        <DialogContent
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById("project-name")?.focus();
          }}
        >
          <DialogTitle className="text-base font-semibold">
            新建项目
          </DialogTitle>
          <DialogDescription className="mt-1 break-all text-xs text-muted-foreground">
            {draft?.path}
          </DialogDescription>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label htmlFor="project-name" className="mb-2 mt-5 block text-xs">
              项目名称
            </label>
            <input
              id="project-name"
              autoComplete="off"
              className="h-9 w-full rounded-lg border bg-background px-3 outline-none focus:ring-2 focus:ring-ring"
              value={draft?.name ?? ""}
              onChange={(event) =>
                setDraft(
                  (value) => value && { ...value, name: event.target.value },
                )
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
            />
            <div className="mt-5 flex justify-end gap-2">
              <Button
                variant="ghost"
                disabled={saving}
                onClick={() => setDraft(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "正在保存…" : "创建项目"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={picker}
        onOpenChange={(value) => {
          setPicker(value);
          if (!value) requestAnimationFrame(focusWorkspace);
        }}
      >
        <DialogContent
          className="p-2"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            document
              .querySelector<HTMLElement>(`[data-project-index="${selection}"]`)
              ?.focus();
          }}
          onKeyDown={(event) => {
            const mod = event.metaKey || event.ctrlKey;
            const delta =
              event.key === "ArrowDown" ||
              (mod && event.key.toLowerCase() === "j")
                ? 1
                : event.key === "ArrowUp" ||
                    (mod && event.key.toLowerCase() === "k")
                  ? -1
                  : 0;
            if (delta) {
              event.preventDefault();
              setSelection((value) =>
                Math.max(0, Math.min(projects.length - 1, value + delta)),
              );
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (projects[selection]) openProject(projects[selection]);
            }
          }}
        >
          <DialogTitle className="px-3 pb-1 pt-2 text-sm font-semibold">
            切换项目
          </DialogTitle>
          <DialogDescription className="px-3 pb-3 text-xs text-muted-foreground">
            ↑ ↓ 选择 · Enter 打开 · Esc 关闭
          </DialogDescription>
          <div
            className="max-h-80 space-y-1 overflow-y-auto"
            role="listbox"
            aria-label="选择项目"
          >
            {projects.map((project, index) => (
              <button
                role="option"
                aria-selected={index === selection}
                data-project-index={index}
                key={project.path}
                onFocus={() => setSelection(index)}
                onClick={() => openProject(project)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  index === selection && "bg-accent",
                )}
              >
                <Folder size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{project.name}</span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground">
                    {project.path}
                  </span>
                </span>
                {status(project.path)}
              </button>
            ))}
            {!projects.length && (
              <p className="p-6 text-center text-muted-foreground">
                请先创建一个项目
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
