import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { Moon, Network, Sun, X } from "lucide-react";
import { Button } from "./components/ui/button";
import { ProjectHistory } from "./components/project-history";
import { SessionSidebar } from "./components/session-sidebar";
import { WindowControls } from "./components/window-controls";
import { ProjectSwitcher } from "./components/project-switcher";
import { WorkspaceStart } from "./components/workspace-start";
import { DraftPane } from "./components/chat/draft-pane";
import { ChatPane } from "./components/chat/pane";
import { ChatSessions } from "./lib/chat";
import {
  createManagedBridge,
  closeChats,
  type ActiveRun,
} from "./lib/managed-chat-bridge";
import { discardEditingDraft, runDraftOperation } from "./lib/draft-operations";
import { setProxyEnabled, type Project } from "./lib/bridge";
import { useProjectCatalog } from "./lib/use-project-catalog";
import { useTheme } from "./lib/use-theme";
import {
  navigate,
  sessionTitle,
  type DraftView,
  type SavedView,
} from "./lib/workspace";

const logoUrl = new URL("../assets/logo.svg", import.meta.url).href;
const chatKey = (view: SavedView) =>
  JSON.stringify([view.project.path, view.reference]);

export function App() {
  const [{ view, expanded }, dispatch] = useReducer(navigate, {
    view: { kind: "start" },
    expanded: null,
  });
  const catalog = useProjectCatalog();
  const { projects } = catalog;
  const current =
    view.kind === "start"
      ? undefined
      : (projects.find((project) => project.path === view.project.path) ??
        view.project);
  const active = current?.path ?? null;
  const [projectSwitcher, setProjectSwitcher] = useState(false);
  const [error, setError] = useState("");
  const [proxyEnabled, setProxy] = useState(false);
  const [proxySwitching, setProxySwitching] = useState(false);
  const proxyTransition = useRef(false);
  const closing = useRef(new Set<string>());
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [historyRevision, updateHistory] = useReducer((n) => n + 1, 0);
  const [draftRevision, updateDrafts] = useReducer((n) => n + 1, 0);
  const { theme, chooseTheme } = useTheme();
  const ThemeIcon = theme === "light" ? Sun : Moon;
  const managed = useMemo(createManagedBridge, []);
  const chats = useMemo(
    () => new ChatSessions(managed.bridge, refresh),
    [managed],
  );
  const [runs, setRuns] = useState<ActiveRun[]>([]);
  const sidebar = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    let previous: ActiveRun[] = [];
    return managed.watch(
      (next) => {
        if (
          previous.some(
            (run) =>
              run.isDraft &&
              next.some((item) => item.id === run.id && !item.isDraft),
          )
        ) {
          updateHistory();
          updateDrafts();
        }
        previous = next;
        setRuns(next);
      },
      (reason) => setError(String(reason)),
    );
  }, [managed]);
  useEffect(() => {
    const listener = listen<string>("shutdown-error", (event) =>
      setError(event.payload),
    ).catch(() => undefined);
    return () => {
      void listener.then((unlisten) => unlisten?.()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (view.kind === "start" && projects.length === 1)
      dispatch({
        type: "open",
        view: { kind: "project", project: projects[0] },
      });
  }, [view.kind, projects]);

  const focusWorkspace = useCallback(() => {
    const element =
      main.current?.querySelector<HTMLElement>(
        "[data-chat-input], [data-workspace-action]:not(:disabled)",
      ) ?? main.current?.querySelector<HTMLElement>("[data-workspace-heading]");
    element?.focus();
    return !!element;
  }, []);
  const revealProject = (project: Project) => {
    dispatch({ type: "open", view: { kind: "project", project } });
    requestAnimationFrame(focusWorkspace);
  };
  const openDraft = (project: Project, id: string = crypto.randomUUID()) => {
    if (proxyTransition.current) return;
    dispatch({ type: "open", view: { kind: "draft", project, id } });
    requestAnimationFrame(focusWorkspace);
  };
  const openSession = (project: Project, reference: string, title: string) => {
    if (proxyTransition.current) return;
    const next: SavedView = { kind: "session", project, reference, title };
    if (
      view.kind === "session" &&
      active === project.path &&
      view.reference === reference
    )
      chats.enter(chatKey(next), { project: project.path, reference });
    dispatch({ type: "open", view: next });
    requestAnimationFrame(focusWorkspace);
  };
  const registerProject = async (directory?: string) => {
    if (proxyTransition.current) return;
    const project = await catalog.register(directory);
    if (project) revealProject(project);
  };
  const closeSession = async (session: SavedView) => {
    const key = chatKey(session);
    if (proxyTransition.current || closing.current.has(key)) return;
    closing.current.add(key);
    try {
      if (
        chats.get(key)?.busy &&
        !(await ask("关闭会话会停止当前 Pi 任务。继续？", "关闭会话"))
      )
        return;
      await chats.close(key);
      dispatch({ type: "close", session });
    } catch (reason) {
      setError(String(reason));
    } finally {
      closing.current.delete(key);
      refresh();
    }
  };
  const discardDraft = (draft: DraftView) =>
    runDraftOperation(draft.id, async () => {
      await discardEditingDraft(draft.project.path, draft.id);
      dispatch({ type: "discard", draft });
      updateDrafts();
    });
  const confirmDraft = (draft: DraftView, reference: string) => {
    const title = runs.find(
      (run) =>
        run.project === draft.project.path &&
        !run.isDraft &&
        run.reference === reference,
    )?.title;
    dispatch({
      type: "confirm",
      draft,
      session: { kind: "session", reference, title, project: draft.project },
    });
    updateHistory();
    updateDrafts();
  };
  const toggleProxy = async () => {
    if (
      proxyTransition.current ||
      closing.current.size ||
      catalog.registering.current
    )
      return;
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
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || catalog.registering.current) return;
      if (
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "e"
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) setProjectSwitcher((open) => !open);
        return;
      }
      if (projectSwitcher) return;
      const focused = document.activeElement;
      if (event.key === "F6") {
        if (main.current?.contains(focused)) {
          const target =
            sidebar.current?.querySelector<HTMLButtonElement>(
              'button[aria-current="true"]:not(:disabled)',
            ) ??
            sidebar.current?.querySelector<HTMLButtonElement>(
              "[data-project-row]",
            ) ??
            sidebar.current?.querySelector<HTMLButtonElement>(
              "button:not(:disabled)",
            );
          if (!target) return;
          target.focus();
        } else if (!focusWorkspace()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      if (
        event.key === "Escape" &&
        active &&
        !focused?.closest(
          "[data-chat-input], [data-chat-git-tooltip-open], [data-chat-model-open]",
        )
      )
        focusWorkspace();
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });

  const isRunning = (path: string) => runs.some((run) => run.project === path);
  const issue = catalog.readError ? (
    <div className="workspace-issue" role="alert">
      <p>无法读取项目：{catalog.readError}</p>
      <Button variant="outline" size="sm" onClick={() => void catalog.reload()}>
        重新读取项目
      </Button>
    </div>
  ) : catalog.failure ? (
    <div className="workspace-issue" role="alert">
      <p>无法添加项目：{catalog.failure.message}</p>
      {catalog.failure.directory && (
        <Button
          variant="outline"
          size="sm"
          disabled={proxySwitching}
          onClick={() => void registerProject(catalog.failure?.directory)}
        >
          重试添加
        </Button>
      )}
    </div>
  ) : undefined;
  const hasProjects = projects.length > 0;
  const showAddInSidebar = hasProjects || view.kind !== "start";

  return (
    <div className="app-shell">
      <header className="app-toolbar" data-tauri-drag-region>
        <WindowControls onError={setError} />
        <div className="app-brand" title="Lure v0.6.0" data-tauri-drag-region>
          <img src={logoUrl} width={26} height={26} alt="" />
          <span data-tauri-drag-region>Lure</span>
        </div>
        <div className="toolbar-actions" role="group" aria-label="应用设置">
          <Button
            variant="ghost"
            size="icon"
            className="toolbar-toggle"
            aria-label={proxyEnabled ? "关闭代理" : "开启代理"}
            title={
              proxySwitching
                ? "正在切换代理…"
                : `代理${proxyEnabled ? "已开启" : "已关闭"} · 127.0.0.1:7890`
            }
            aria-pressed={proxyEnabled}
            disabled={
              proxySwitching ||
              closing.current.size > 0 ||
              !!catalog.registration
            }
            onClick={() => void toggleProxy()}
          >
            <Network aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="toolbar-toggle"
            aria-label={theme === "light" ? "切换为深色" : "切换为浅色"}
            title={theme === "light" ? "切换为深色" : "切换为浅色"}
            onClick={() => chooseTheme(theme === "light" ? "dark" : "light")}
          >
            <ThemeIcon aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div className="app-body">
        <SessionSidebar
          ref={sidebar}
          projects={projects}
          runs={runs}
          view={view}
          expanded={expanded}
          loading={catalog.loading}
          readFailed={!!catalog.readError}
          adding={!!catalog.registration}
          disabled={proxySwitching}
          onAdd={showAddInSidebar ? () => void registerProject() : undefined}
          issue={showAddInSidebar ? issue : undefined}
          onBrowse={(project) => dispatch({ type: "browse", project })}
          onNew={openDraft}
          onRun={(project, run) => {
            if (run.isDraft) openDraft(project, run.reference);
            else openSession(project, run.reference, sessionTitle(run.title));
          }}
          renderHistory={(project) => (
            <ProjectHistory
              project={project}
              current={
                view.kind === "session" && active === project.path
                  ? view.reference
                  : undefined
              }
              currentDraft={
                view.kind === "draft" && active === project.path
                  ? view.id
                  : undefined
              }
              draftRevision={draftRevision}
              historyRevision={historyRevision}
              onDraft={(id) => openDraft(project, id)}
              onDiscardDraft={(id) =>
                discardDraft({ kind: "draft", project, id })
              }
              disabled={proxySwitching}
              onSelect={(item) =>
                openSession(
                  project,
                  item.reference,
                  sessionTitle(item.name, item.summary),
                )
              }
            />
          )}
        />
        <main ref={main} className="app-main">
          {view.kind === "draft" && current ? (
            <DraftPane
              key={JSON.stringify([current.path, view.id])}
              id={view.id}
              path={current.path}
              projectName={current.name}
              bridge={managed.bridge}
              disabled={proxySwitching}
              onBack={() => revealProject(current)}
              onChanged={updateDrafts}
              onConfirmed={(reference) => confirmDraft(view, reference)}
            />
          ) : view.kind === "session" && current ? (
            <ChatPane
              key={chatKey(view)}
              path={current.path}
              reference={view.reference}
              title={view.title}
              projectName={current.name}
              active
              sessions={chats}
              onBack={() => revealProject(current)}
              onClose={() => void closeSession(view)}
              onError={setError}
            />
          ) : (
            <WorkspaceStart
              project={current}
              hasProjects={hasProjects}
              loading={catalog.loading}
              readFailed={!!catalog.readError}
              registering={!!catalog.registration}
              disabled={proxySwitching}
              issues={!showAddInSidebar ? issue : undefined}
              onAdd={() => void registerProject()}
              onNew={openDraft}
            />
          )}
        </main>
      </div>
      {error && (
        <div role="alert" className="workspace-toast">
          <div>
            <p className="font-medium text-error">操作未完成</p>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              {error}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭错误提示"
            onClick={() => setError("")}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      {projectSwitcher && (
        <ProjectSwitcher
          projects={projects}
          active={active}
          loading={catalog.loading}
          status={(path) => {
            const busy = runs.some((run) => run.project === path && run.busy);
            return (
              <span
                className={`size-1.5 shrink-0 rounded-full ${busy ? "bg-info" : isRunning(path) ? "bg-success" : "bg-idle"}`}
                aria-label={
                  busy
                    ? "Pi 正在工作"
                    : isRunning(path)
                      ? "Pi 已打开"
                      : "未打开"
                }
              />
            );
          }}
          isRunning={isRunning}
          onSelect={(project) => {
            setProjectSwitcher(false);
            revealProject(project);
          }}
          onClose={() => setProjectSwitcher(false)}
          onRestoreFocus={focusWorkspace}
        />
      )}
    </div>
  );
}
