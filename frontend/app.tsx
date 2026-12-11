import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { Folder, House, Moon, Plus, Sun, X, Network } from "lucide-react";
import { Button } from "./components/ui/button";
import { ProjectHistory } from "./components/project-history";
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
import { DraftPane } from "./components/chat/draft-pane";
import { ChatPane } from "./components/chat/pane";
import { ChatSessions, type SessionSummary } from "./lib/chat";
import {
  createManagedBridge,
  closeChats,
  closeProjectChats,
} from "./lib/managed-chat-bridge";
import {
  addProject,
  listProjects,
  setProxyEnabled,
  type Project,
} from "./lib/bridge";
import { useTheme } from "./lib/use-theme";
import { cn } from "./lib/utils";

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const transitions = useRef(new Set<string>());
  const proxyTransition = useRef(false);
  const [proxyEnabled, setProxy] = useState(false);
  const [proxySwitching, setProxySwitching] = useState(false);
  const [historyRevision, updateHistory] = useReducer((n) => n + 1, 0);
  const [draftRevision, updateDrafts] = useReducer((n) => n + 1, 0);
  const [draftSelection, selectDraft] = useState<
    Record<string, string | undefined>
  >({});
  const [selection, select] = useState<Record<string, string>>({});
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
  const [draft, setDraft] = useState<{ path: string; name: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [, refresh] = useReducer((n) => n + 1, 0);
  const managed = useMemo(createManagedBridge, []);
  const chats = useMemo(
    () => new ChatSessions(managed.bridge, refresh),
    [managed],
  );
  const [runs, setRuns] = useState<{ project: string; busy: boolean }[]>([]);
  useEffect(
    () => managed.watch(setRuns, (error) => setError(String(error))),
    [managed],
  );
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
        'section[aria-hidden="false"] [data-chat-input]',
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
  const isRunning = (path: string) => runs.some((run) => run.project === path);
  const projectBusy = (path: string) =>
    runs.some((run) => run.project === path && run.busy);
  const running = projects.filter((project) => isRunning(project.path)).length;
  const current = projects.find((project) => project.path === active);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || draft || pickingDirectory) return;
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
      if (event.key === "F6") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (document.activeElement?.closest("[data-chat-input]"))
          sidebarButton.current?.focus();
        else focusWorkspace();
      }
      if (
        event.key === "Escape" &&
        active &&
        !document.activeElement?.closest(
          "[data-chat-input], .project-sidebar, [data-chat-git-tooltip-open]",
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
      openProject(next.at(-1)!);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  };
  const toggleProxy = async () => {
    if (proxyTransition.current || transitions.current.size) return;
    proxyTransition.current = true;
    setProxySwitching(true);
    try {
      if (
        runs.some((run) => run.busy) &&
        !(await ask("切换代理会停止正在运行的 Pi 任务。继续？", "切换代理"))
      )
        return;
      await closeChats();
      await setProxyEnabled(!proxyEnabled);
      setProxy(!proxyEnabled);
    } catch (reason) {
      setError(String(reason));
    } finally {
      proxyTransition.current = false;
      setProxySwitching(false);
    }
  };
  const close = async (path: string) => {
    if (proxyTransition.current || transitions.current.has(path)) return;
    transitions.current.add(path);
    try {
      if (
        projectBusy(path) &&
        !(await ask("关闭项目会停止该项目中的所有 Pi 任务。继续？", "关闭项目"))
      )
        return;
      await closeProjectChats(path);
      chats.discardProject(path);
      select((all) =>
        Object.fromEntries(
          Object.entries(all).filter(([project]) => project !== path),
        ),
      );
      setOpened((paths) => paths.filter((value) => value !== path));
      setActive((current) => (current === path ? null : current));
    } catch (reason) {
      setError(String(reason));
    } finally {
      transitions.current.delete(path);
    }
  };
  const status = (path: string) => {
    const running = isRunning(path);
    const busy = running && projectBusy(path);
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
            title="项目列表"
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
                {projects.map((project) => {
                  const running = isRunning(project.path);
                  const busy = running && projectBusy(project.path);
                  return (
                    <button
                      key={project.path}
                      onClick={() => selectProject(project)}
                      title={project.path}
                      aria-current={
                        active === project.path ? "page" : undefined
                      }
                      aria-describedby={
                        running ? undefined : "sidebar-project-closed"
                      }
                      className={cn(
                        "sidebar-project",
                        active === project.path && "is-selected",
                      )}
                    >
                      <Folder aria-hidden="true" className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        {project.name}
                      </span>
                      {running && (
                        <span
                          className={cn(
                            "sidebar-project-status",
                            busy && "is-working",
                          )}
                        >
                          {busy ? "工作中" : "运行中"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
              <span id="sidebar-project-closed" hidden>
                未打开
              </span>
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
          title="Lure v0.6.0 · 返回项目首页"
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
          active && "has-chat",
        )}
      >
        {current && (
          <ProjectHistory
            key={current.path}
            project={current}
            current={
              draftSelection[current.path] ? undefined : selection[current.path]
            }
            currentDraft={draftSelection[current.path]}
            draftRevision={draftRevision}
            historyRevision={historyRevision}
            onNew={() =>
              selectDraft((all) => ({
                ...all,
                [current.path]: crypto.randomUUID(),
              }))
            }
            onDraft={(id) =>
              selectDraft((all) => ({ ...all, [current.path]: id }))
            }
            disabled={proxySwitching}
            onSelect={(item: SessionSummary) => {
              const hadDraft = !!draftSelection[current.path];
              selectDraft((all) => ({ ...all, [current.path]: undefined }));
              if (!hadDraft && selection[current.path] === item.reference)
                chats.enter(JSON.stringify([current.path, item.reference]), {
                  project: current.path,
                  reference: item.reference,
                });
              else
                select((all) => ({ ...all, [current.path]: item.reference }));
            }}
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
          {current && draftSelection[current.path] && (
            <DraftPane
              key={draftSelection[current.path]}
              id={draftSelection[current.path]!}
              path={current.path}
              projectName={current.name}
              bridge={managed.bridge}
              disabled={proxySwitching}
              onChanged={updateDrafts}
              onConfirmed={(reference) => {
                select((all) => ({ ...all, [current.path]: reference }));
                selectDraft((all) => ({ ...all, [current.path]: undefined }));
                updateDrafts();
                updateHistory();
              }}
              onDiscard={() => {
                selectDraft((all) => ({ ...all, [current.path]: undefined }));
                updateDrafts();
              }}
              onCloseProject={() => void close(current.path)}
            />
          )}
          {current &&
            !draftSelection[current.path] &&
            selection[current.path] && (
              <ChatPane
                key={JSON.stringify([current.path, selection[current.path]])}
                path={current.path}
                reference={selection[current.path]}
                projectName={current.name}
                active
                sessions={chats}
                onCloseProject={() => void close(current.path)}
                onClose={() => {
                  const key = JSON.stringify([
                    current.path,
                    selection[current.path],
                  ]);
                  if (transitions.current.has(key)) return;
                  transitions.current.add(key);
                  void (async () => {
                    if (
                      chats.get(key)?.busy &&
                      !(await ask(
                        "关闭会话会停止当前 Pi 任务。继续？",
                        "关闭会话",
                      ))
                    )
                      return;
                    await chats.close(key);
                    select((all) => {
                      if (all[current.path] !== selection[current.path])
                        return all;
                      return Object.fromEntries(
                        Object.entries(all).filter(
                          ([path]) => path !== current.path,
                        ),
                      );
                    });
                  })()
                    .catch((reason) => setError(String(reason)))
                    .finally(() => transitions.current.delete(key));
                }}
                onError={setError}
              />
            )}
          {current &&
            !draftSelection[current.path] &&
            !selection[current.path] && (
              <section
                className="grid h-full place-content-center gap-3 text-center text-muted-foreground"
                aria-label="项目工作区"
              >
                <p>从左侧新建会话或选择已保存的 Pi 会话</p>
                <Button
                  variant="outline"
                  onClick={() => void close(current.path)}
                >
                  关闭项目
                </Button>
              </section>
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
