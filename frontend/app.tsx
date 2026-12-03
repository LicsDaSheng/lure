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
import { Folder, House, Moon, Plus, Sun, X, Network } from "lucide-react";
import { Button } from "./components/ui/button";
import { SessionHistory } from "./components/session-history";
import { WindowControls } from "./components/window-controls";
import { ProjectHome } from "./components/project-home";
import { ProjectSwitcher } from "./components/project-switcher";

const logoUrl = new URL("../assets/logo.svg", import.meta.url).href;
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./components/ui/dialog";
import { ChatPane } from "./components/chat/pane";
import { ChatSessions } from "./lib/chat";
import { chatBridge } from "./lib/chat-bridge";
import { TerminalPane } from "./components/terminal";
import {
  addProject,
  bridge,
  listProjects,
  setProxyEnabled,
  type Project,
} from "./lib/bridge";
import { Sessions } from "./lib/sessions";
import { useTheme } from "./lib/use-theme";
import { cn } from "./lib/utils";

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const [modes, setModes] = useState<Record<string, "terminal" | "chat">>({});
  const transitions = useRef(new Set<string>());
  const proxyTransition = useRef(false);
  const [proxyEnabled, setProxy] = useState(false);
  const [proxySwitching, setProxySwitching] = useState(false);
  const [connectionGeneration, reconnect] = useReducer((n) => n + 1, 0);
  const chatDrafts = useRef(new Map<string, string>());
  const [switching, setSwitching] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState<string | null>(null);
  const { theme, chooseTheme } = useTheme();
  const ThemeIcon = { light: Sun, dark: Moon }[theme];
  const [sidebar, setSidebar] = useState(false);
  const [projectSwitcher, setProjectSwitcher] = useState(false);
  const [filter, setFilter] = useState("all");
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
  const [, refresh] = useReducer((n) => n + 1, 0);
  const sessions = useMemo(() => new Sessions(bridge, refresh), []);
  const chats = useMemo(() => new ChatSessions(chatBridge, refresh), []);
  const sidebarButton = useRef<HTMLButtonElement>(null);
  const sidebarArea = useRef<HTMLDivElement>(null);
  const sidebarKeyboard = useRef(false);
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
  const focusWorkspace = () =>
    document
      .querySelector<HTMLElement>(
        'section[aria-hidden="false"] .xterm-helper-textarea, section[aria-hidden="false"] [data-chat-input]',
      )
      ?.focus();
  const openProject = useCallback((project: Project) => {
    if (proxyTransition.current) return;
    setOpened((paths) =>
      paths.includes(project.path) ? paths : [...paths, project.path],
    );
    setActive(project.path);
    requestAnimationFrame(focusWorkspace);
  }, []);
  const selectProject = (project: Project) => {
    setSidebar(false);
    sidebarKeyboard.current = false;
    sidebarButton.current?.focus();
    openProject(project);
  };
  const isRunning = (path: string) =>
    (modes[path] === "chat" ? chats : sessions).get(path)?.alive === true;
  const running = projects.filter((project) => isRunning(project.path)).length;
  const current = projects.find((project) => project.path === active);
  const changeWorking = useCallback(
    (path: string, value: boolean) =>
      setWorking((old) =>
        old[path] === value ? old : { ...old, [path]: value },
      ),
    [],
  );
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || draft || pickingDirectory) return;
      const mod = event.metaKey || event.ctrlKey;
      if (
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "e"
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
          setProjectSwitcher((open) => !open);
          setSidebar(false);
          sidebarKeyboard.current = false;
        }
        return;
      }
      if (projectSwitcher) return;
      if (sidebar && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSidebar(false);
        sidebarKeyboard.current = false;
        if (sidebarArea.current?.contains(document.activeElement))
          sidebarButton.current?.focus();
        return;
      }
      if (
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        sidebarKeyboard.current = !sidebar;
        setSidebar(!sidebar);
        sidebarButton.current?.focus();
        return;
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
        !document.activeElement?.closest(
          ".xterm, [data-chat-input], .project-sidebar",
        )
      )
        focusWorkspace();
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  const create = async () => {
    if (proxyTransition.current) return;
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
    if (!draft || saving || proxyTransition.current) return;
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
  const switchMode = async (path: string, mode: "terminal" | "chat") => {
    if (
      proxyTransition.current ||
      transitions.current.has(path) ||
      (modes[path] ?? "terminal") === mode
    )
      return;
    transitions.current.add(path);
    setSwitching((old) => ({ ...old, [path]: true }));
    try {
      await (modes[path] === "chat" ? chats : sessions).close(path);
      changeWorking(path, false);
      setModes((old) => ({ ...old, [path]: mode }));
      requestAnimationFrame(focusWorkspace);
    } catch (reason) {
      setError(String(reason));
    } finally {
      transitions.current.delete(path);
      setSwitching((old) => ({ ...old, [path]: false }));
    }
  };
  const toggleProxy = async () => {
    if (proxyTransition.current || transitions.current.size) return;
    proxyTransition.current = true;
    setProxySwitching(true);
    try {
      for (const path of opened) {
        if (modes[path] === "chat")
          chatDrafts.current.set(path, chats.get(path)?.draft ?? "");
        await (modes[path] === "chat" ? chats : sessions).close(path);
        changeWorking(path, false);
      }
      await setProxyEnabled(!proxyEnabled);
      setProxy(!proxyEnabled);
    } catch (reason) {
      setError(String(reason));
    } finally {
      // 即使中途关闭失败，也恢复已成功回收的工作区；未回收的进程保持原状。
      reconnect();
      proxyTransition.current = false;
      setProxySwitching(false);
    }
  };
  const close = async (path: string) => {
    if (proxyTransition.current || transitions.current.has(path)) return;
    transitions.current.add(path);
    try {
      await (modes[path] === "chat" ? chats : sessions).close(path);
      chatDrafts.current.delete(path);
      setOpened((paths) => paths.filter((value) => value !== path));
      setActive((current) => (current === path ? null : current));
      changeWorking(path, false);
      setModes((old) => {
        const next = { ...old };
        delete next[path];
        return next;
      });
    } catch (reason) {
      setError(String(reason));
    } finally {
      transitions.current.delete(path);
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
          busy ? "working bg-info" : running ? "bg-success" : "bg-idle",
        )}
      />
    );
  };
  const visible = projects.filter(
    (project) =>
      filter === "all" ||
      (filter === "running"
        ? isRunning(project.path)
        : !isRunning(project.path)),
  );
  if (sort === "name")
    visible.sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN", {
        numeric: true,
        sensitivity: "base",
      }),
    );
  return (
    <div className="app-shell">
      <nav className="app-rail" aria-label="主导航">
        <Button
          variant="ghost"
          size="icon"
          className="rail-button"
          aria-label="项目首页"
          title="项目首页"
          aria-current={!active ? "page" : undefined}
          onClick={() => setActive(null)}
        >
          <House />
        </Button>
        <div
          ref={sidebarArea}
          className="project-navigation"
          onMouseEnter={() => {
            sidebarKeyboard.current = false;
            setSidebar(true);
          }}
          onMouseLeave={() => {
            if (!sidebarKeyboard.current) setSidebar(false);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              sidebarKeyboard.current = false;
              setSidebar(false);
            }
          }}
        >
          <Button
            ref={sidebarButton}
            variant="ghost"
            size="icon"
            className="rail-button"
            aria-label="切换侧栏"
            title="项目列表 ⌘/Ctrl B"
            aria-expanded={sidebar}
            aria-controls="project-panel"
            onClick={(event) => {
              sidebarKeyboard.current = event.detail === 0;
              setSidebar(true);
            }}
          >
            <Folder />
          </Button>
          {sidebar && (
            <aside
              id="project-panel"
              aria-label="项目导航"
              className="project-sidebar"
            >
              <nav aria-label="项目列表导航" className="sidebar-projects">
                {projects.map((project) => (
                  <button
                    key={project.path}
                    onClick={() => selectProject(project)}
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
                    {status(project.path)}
                  </button>
                ))}
              </nav>
              {projects.length === 0 && (
                <p className="sidebar-empty">
                  {loading ? "正在读取项目…" : "尚未添加项目"}
                </p>
              )}
            </aside>
          )}
        </div>
        <Button
          variant="ghost"
          className="rail-button proxy-toggle"
          aria-label={proxyEnabled ? "关闭代理" : "开启代理"}
          title={
            proxySwitching
              ? "正在重建连接…"
              : `代理 ${proxyEnabled ? "已开启" : "已关闭"} · 127.0.0.1:7890`
          }
          aria-pressed={proxyEnabled}
          disabled={proxySwitching || transitions.current.size > 0}
          onClick={() => void toggleProxy()}
        >
          <Network aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          className="rail-button theme-toggle"
          aria-label={theme === "light" ? "切换为深色" : "切换为浅色"}
          title={theme === "light" ? "切换为深色" : "切换为浅色"}
          onClick={() => chooseTheme(theme === "light" ? "dark" : "light")}
        >
          <ThemeIcon aria-hidden="true" />
        </Button>
      </nav>
      <header className="app-toolbar" data-tauri-drag-region>
        <WindowControls onError={setError} />
        <Button
          variant="ghost"
          className="app-brand"
          title="Lure v0.4.0 · 返回项目首页"
          onClick={() => setActive(null)}
        >
          <img src={logoUrl} width={34} height={34} alt="" />
          <span>Lure</span>
        </Button>
        {current && (
          <>
            <span className="mx-1 text-muted-foreground">/</span>
            <span className="toolbar-project-name min-w-0 truncate">
              {current.name}
            </span>
            <div
              className="workspace-modes"
              role="group"
              aria-label="工作区模式"
            >
              {(["terminal", "chat"] as const).map((mode) => (
                <Button
                  key={mode}
                  size="sm"
                  variant="ghost"
                  aria-pressed={(modes[current.path] ?? "terminal") === mode}
                  disabled={proxySwitching || switching[current.path]}
                  onClick={() => void switchMode(current.path, mode)}
                >
                  {mode === "terminal" ? "终端模式" : "对话模式"}
                </Button>
              ))}
            </div>
            {switching[current.path] && (
              <span role="status" className="text-xs">
                正在回收旧进程…
              </span>
            )}
          </>
        )}
        {active && (
          <div className="toolbar-actions">
            <Button
              className="project-create"
              disabled={pickingDirectory}
              onClick={() => void create()}
            >
              <Plus />
              新建项目
            </Button>
          </div>
        )}
      </header>
      <div
        className={cn(
          "app-body",
          active && "has-workspace",
          active && (modes[active] === "chat" ? "has-chat" : "has-terminal"),
        )}
      >
        {current && modes[current.path] === "chat" && (
          <SessionHistory
            key={current.path}
            project={current}
            session={chats.get(current.path)}
            sessions={chats}
          />
        )}
        <main className="app-main">
          {!active && (
            <ProjectHome
              projects={projects}
              visible={visible}
              running={running}
              loading={loading}
              creating={pickingDirectory}
              filter={filter}
              view={view}
              sort={sort}
              opened={opened}
              isRunning={isRunning}
              status={status}
              onFilter={setFilter}
              onView={setView}
              onSort={setSort}
              onReset={() => setFilter("all")}
              onOpen={openProject}
              onCreate={() => void create()}
            />
          )}
          {opened.map((path) =>
            modes[path] === "chat" ? (
              <ChatPane
                key={`${path}:chat:${connectionGeneration}`}
                path={path}
                projectName={
                  projects.find((project) => project.path === path)?.name ||
                  path.split(/[/\\]/).filter(Boolean).at(-1) ||
                  path
                }
                active={active === path}
                sessions={chats}
                initialDraft={chatDrafts.current.get(path)}
                onClose={() => void close(path)}
                onError={setError}
              />
            ) : (
              <TerminalPane
                key={`${path}:${connectionGeneration}`}
                path={path}
                active={active === path}
                theme={theme}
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
          className="fixed bottom-4 right-4 z-[80] flex max-w-md items-start gap-3 rounded-xl border bg-popover p-4"
        >
          <div>
            <p className="font-medium text-error">操作未完成</p>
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
      {projectSwitcher && (
        <ProjectSwitcher
          projects={projects}
          active={active}
          loading={loading}
          status={status}
          isRunning={isRunning}
          onSelect={(project) => {
            setProjectSwitcher(false);
            openProject(project);
          }}
          onClose={() => setProjectSwitcher(false)}
          onRestoreFocus={focusWorkspace}
        />
      )}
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
              className="h-9 w-full rounded-lg border bg-input px-3 outline-none focus:ring-2 focus:ring-ring"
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
    </div>
  );
}
