import {
  BookOpen,
  FolderPlus,
  MessageCirclePlus,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import logo from '../../../../assets/logo.svg';
import type { TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import type { Project } from '../../../shared/projects';
import { Conversation } from '../conversation/Conversation';
import type { ChatStore } from '../conversation/store';
import { Machines } from '../environment/Machines';
import { type LibraryNavigation, LibraryWorkspace } from '../library/Library';
import { ProjectRow } from './ProjectRow';
import { clampWidth, projectGroups, type Sort, useSidebar } from './sidebar';

type Props = {
  chat: ChatStore;
  detail: TranscriptDetail;
  models?: ModelSnapshot;
  openModels: () => void;
  loadingConfiguration: boolean;
  selected: string | undefined;
  select: (id: string | undefined) => void;
  openSettings: () => void;
  status: string;
  retryAgent: () => void;
};

export function Workspace({
  chat,
  detail,
  models,
  openModels,
  loadingConfiguration,
  selected,
  select,
  openSettings,
  status,
  retryAgent,
}: Props) {
  const sessions = useStore(chat.store, (state) => state.sessions);
  const listFailed = useStore(chat.store, (state) => state.listFailed);
  useEffect(() => {
    if (!loadingConfiguration) void chat.refresh();
  }, [chat, loadingConfiguration]);
  const [projects, setProjects] = useState<Project[]>();
  const [notesVisible, showNotes] = useState(false);
  const library = useRef<LibraryNavigation>(null);
  const sidebar = useSidebar();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState(false);
  const [runningOnly, setRunningOnly] = useState(false);
  const [now, setNow] = useState(Date.now);
  const localRuns = useStore(chat.store, (state) => state.running);
  const running = new Set(localRuns);
  for (const item of sessions)
    if (item.activity === 'running') running.add(item.id);
  const remoteRuns = running.size > localRuns.length;
  useEffect(() => {
    // 刷新窗口后，未打开的在途对话没有本地 job，只同步轻量列表。
    if (!remoteRuns) return;
    const timer = window.setInterval(() => void chat.refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [remoteRuns, chat]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching]);
  const term = query.trim().toLowerCase();
  const filtered = !!term || runningOnly;
  const groups = projectGroups(
    projects ?? [],
    sessions,
    running,
    term,
    runningOnly,
    sidebar.sort,
  );
  const [listError, setListError] = useState(false);
  const reload = useRef<() => void>(() => {});
  const [adding, setAdding] = useState(false);
  const [machines, setMachines] = useState(false);
  const [addError, setAddError] = useState('');
  useEffect(() => {
    if (loadingConfiguration) return;
    let active = true;
    let revision = 0;
    const read = () => {
      const request = ++revision;
      void window.lure.projects
        .list()
        .then((list) => {
          if (active && request === revision) {
            setProjects(list);
            setListError(false);
          }
        })
        .catch(() => {
          if (active && request === revision) setListError(true);
        });
    };
    reload.current = read;
    read();
    return () => {
      active = false;
      reload.current = () => {};
    };
  }, [loadingConfiguration]);

  const current =
    projects?.find((project) => project.id === selected) ?? projects?.[0];
  const sessionId = useStore(
    chat.store,
    (state) => current && state.threads[current.id]?.sessionId,
  );
  const loadingChat = useStore(
    chat.store,
    (state) => !!current && !!state.threads[current.id]?.loading,
  );
  const title =
    sessions.find(
      (item) => item.id === sessionId && item.projectId === current?.id,
    )?.title ??
    current?.name ??
    '对话';
  const unread = useStore(
    chat.store,
    (state) => !!sessionId && state.unread.has(sessionId),
  );
  useEffect(() => {
    if (!sessionId || !unread || notesVisible || loadingChat) return;
    const read = () => {
      if (!document.hidden && document.hasFocus()) chat.markRead(sessionId);
    };
    read();
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    return () => {
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus', read);
    };
  }, [chat, sessionId, unread, notesVisible, loadingChat]);
  function revealCurrent() {
    if (current && sidebar.expanded[current.id] === false)
      sidebar.toggle('expanded', current.id, true);
  }
  function selectProject(id: string) {
    showNotes(false);
    select(id);
    if (sidebar.expanded[id] === false) sidebar.toggle('expanded', id, true);
    setQuery('');
    setSearching(false);
    setRunningOnly(false);
  }
  function startChat(id: string) {
    selectProject(id);
    void chat.selectSession(id, null);
  }
  function onArchived(id: string) {
    setProjects((list) => list?.filter((project) => project.id !== id));
    if (current?.id === id) showNotes(false);
    if (selected === id) select(undefined);
  }
  function addedProject(added: Project, startBlank = false) {
    setProjects((list) => [
      added,
      ...(list ?? []).filter((item) => item.id !== added.id),
    ]);
    // 重新选择已归档目录时，原项目的对话也会重新出现在列表中。
    void chat.refresh();
    if (startBlank) startChat(added.id);
    else selectProject(added.id);
    if (listError) reload.current();
  }
  async function addProject(startBlank = false) {
    if (adding) return;
    setAdding(true);
    setAddError('');
    try {
      const added = await window.lure.projects.open();
      if (!added) return;
      addedProject(added, startBlank);
    } catch (error) {
      setAddError(
        error instanceof Error && error.message === 'unavailable'
          ? '无法读取所选目录，请检查目录是否存在以及访问权限。'
          : '无法添加项目，请稍后重试。',
      );
    } finally {
      setAdding(false);
    }
  }

  const ready = status === '离线验证成功';
  return (
    <main
      className="workspace-page"
      data-agent-ready={ready}
      data-collapsed={sidebar.collapsed}
      style={{ '--sidebar-width': `${sidebar.width}px` } as CSSProperties}
    >
      <button
        type="button"
        className="sidebar-toggle"
        title={sidebar.collapsed ? '展开侧栏' : '收起侧栏'}
        aria-expanded={!sidebar.collapsed}
        aria-controls="project-sidebar"
        onClick={() => sidebar.change({ collapsed: !sidebar.collapsed })}
      >
        {sidebar.collapsed ? (
          <PanelLeftOpen size={17} />
        ) : (
          <PanelLeftClose size={17} />
        )}
      </button>
      {machines && (
        <Machines select={addedProject} close={() => setMachines(false)} />
      )}
      <aside
        id="project-sidebar"
        className="workspace-projects"
        aria-label="项目列表"
        hidden={sidebar.collapsed}
      >
        <header className="workspace-projects-header">
          <div className="workspace-brand">
            <img src={logo} alt="" width={34} height={34} />
            <span>Lure</span>
          </div>
          <button
            type="button"
            className="workspace-start"
            disabled={!current || loadingChat || loadingConfiguration}
            onClick={() => current && startChat(current.id)}
          >
            <MessageCirclePlus size={17} aria-hidden="true" />
            新对话
          </button>
          <button
            type="button"
            className="workspace-knowledge"
            disabled={!current}
            title={current ? '管理跨项目共享的知识' : '请先添加项目'}
            onClick={() => library.current?.openKnowledge()}
          >
            <BookOpen size={17} aria-hidden="true" />
            全局知识
          </button>
        </header>
        <div className="workspace-projects-body">
          <div className="workspace-projects-heading">
            <h2>项目</h2>
            <button
              type="button"
              aria-label="SSH 机器"
              title="SSH 机器 · 添加远程项目"
              onClick={() => setMachines(true)}
              disabled={loadingConfiguration}
            >
              <Server size={16} />
            </button>
            <button
              type="button"
              aria-label="搜索"
              title="搜索项目和对话"
              aria-expanded={searching}
              disabled={!projects?.length}
              onClick={() => {
                setSearching(!searching);
                setQuery('');
              }}
            >
              <Search size={16} />
            </button>
            <button
              type="button"
              aria-label="排序与筛选"
              title="排序与筛选"
              aria-expanded={options}
              data-active={runningOnly || sidebar.sort !== 'default'}
              onClick={() => setOptions(!options)}
            >
              <SlidersHorizontal size={16} />
            </button>
            <button
              type="button"
              aria-label="新增项目"
              title="新增项目"
              disabled={
                loadingConfiguration || adding || (!projects && !listError)
              }
              onClick={() => void addProject()}
            >
              <FolderPlus size={17} aria-hidden="true" />
            </button>
          </div>
          {searching && (
            <div className="sidebar-search">
              <input
                ref={search}
                type="search"
                aria-label="搜索项目和对话"
                placeholder="搜索项目和对话"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                    e.stopPropagation();
                    setQuery('');
                    setSearching(false);
                  }
                }}
              />
              <button
                type="button"
                aria-label="关闭搜索"
                onClick={() => {
                  setQuery('');
                  setSearching(false);
                }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {options && (
            <div className="sidebar-options">
              <select
                aria-label="项目排序"
                value={sidebar.sort}
                onChange={(e) =>
                  sidebar.change({ sort: e.target.value as Sort })
                }
              >
                <option value="default">默认排序</option>
                <option value="recent">最近活动</option>
                <option value="name">项目名称</option>
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={runningOnly}
                  onChange={(e) => setRunningOnly(e.target.checked)}
                />
                仅运行中
              </label>
            </div>
          )}
          {!options && runningOnly && (
            <button
              className="sidebar-clear"
              type="button"
              onClick={() => setRunningOnly(false)}
            >
              仅运行中 <X size={13} />
            </button>
          )}
          {listError && (
            <div className="workspace-project-notice">
              <p role="alert">无法读取项目列表。</p>
              <button
                className="model-button"
                type="button"
                onClick={() => reload.current()}
              >
                重试加载项目
              </button>
            </div>
          )}
          {addError && (
            <p className="workspace-project-notice" role="alert">
              {addError}
            </p>
          )}
          {!loadingConfiguration && !projects && !listError && (
            <p className="workspace-project-notice" role="status">
              正在加载项目…
            </p>
          )}
          {projects?.length === 0 && !listError && (
            <p className="workspace-project-notice">还没有项目</p>
          )}
          {!!projects?.length && (
            <ul className="workspace-project-list">
              {listFailed && (
                <li>
                  <button type="button" onClick={() => void chat.refresh()}>
                    重新加载对话列表
                  </button>
                </li>
              )}
              {!groups.length && !listFailed && (
                <li className="workspace-project-notice">
                  {term ? '没有匹配的项目或对话' : '没有运行中的任务'}
                </li>
              )}
              {groups.map(({ project, sessions, match }) => (
                <ProjectRow
                  key={`${project.id}:${filtered}`}
                  project={project}
                  chat={chat}
                  active={current?.id === project.id}
                  expanded={
                    sidebar.expanded[project.id] ?? current?.id === project.id
                  }
                  sidebar={sidebar}
                  running={running}
                  filtered={filtered}
                  now={now}
                  allowBlank={match && !runningOnly}
                  select={selectProject}
                  onArchived={onArchived}
                  sessions={sessions}
                />
              ))}
            </ul>
          )}
        </div>
        <footer className="workspace-projects-footer">
          {status === '连接中断' && (
            <div className="workspace-offline">
              <p role="status">{status}</p>
              <button
                className="model-button"
                type="button"
                onClick={retryAgent}
              >
                <RefreshCw size={14} aria-hidden="true" />
                重试
              </button>
            </div>
          )}
          {status === '正在重连' && <p role="status">{status}</p>}
          <button
            className="workspace-settings"
            type="button"
            onClick={openSettings}
          >
            <Settings size={16} aria-hidden="true" />
            设置
          </button>
        </footer>
        <button
          type="button"
          className="sidebar-resize"
          aria-label="调整侧栏宽度"
          title="拖动调整宽度，双击恢复默认"
          onDoubleClick={() => sidebar.change({ width: 280 })}
          onPointerDown={(e) => {
            if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              sidebar.change({ width: clampWidth(e.clientX) });
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            e.preventDefault();
            sidebar.change({
              width: clampWidth(
                sidebar.width + (e.key === 'ArrowRight' ? 10 : -10),
              ),
            });
          }}
        />
      </aside>
      {loadingConfiguration ? (
        <p className="workspace-loading" role="status">
          正在读取模型配置…
        </p>
      ) : (
        <section
          className="workspace-conversation"
          aria-label="对话区"
          onClickCapture={revealCurrent}
          onFocusCapture={revealCurrent}
        >
          {current ? (
            <LibraryWorkspace
              ref={library}
              key={current.id}
              visible={notesVisible}
              show={showNotes}
              models={models}
              projectId={current.id}
              title={title}
              sessionId={sessionId}
              chat={chat}
            >
              <Conversation
                key={current.id}
                project={current}
                projects={projects ?? []}
                onChoose={startChat}
                onAdd={() => void addProject(true)}
                adding={adding}
                chat={chat}
                detail={detail}
                models={models}
                ready={ready}
                configure={openModels}
              />
            </LibraryWorkspace>
          ) : (
            <>
              <header className="workspace-conversation-header">
                <h1>{title}</h1>
              </header>
              <div className="conversation-empty">
                <FolderPlus size={32} aria-hidden="true" />
                <h2>
                  {projects?.length === 0 && !listError
                    ? '添加项目以开始'
                    : '选择一个项目'}
                </h2>
                <p>可在左侧选中已有项目，或添加本地、SSH 远程项目。</p>
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}
