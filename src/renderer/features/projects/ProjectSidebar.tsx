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
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import logo from '../../../../assets/logo.svg';
import type { Project } from '../../../shared/projects';
import type { ChatStore } from '../conversation/store';
import type { Tabs } from '../workbench/tabs';
import { ProjectRow } from './ProjectRow';
import { clampWidth, projectGroups, type Sidebar, type Sort } from './sidebar';
export function ProjectSidebar({
  chat,
  tabs,
  sidebar,
  current,
  projects,
  loadingConfiguration,
  adding,
  addError,
  listError,
  addProject,
  openMachines,
  reload,
  status,
  retryAgent,
  openSettings,
  onArchived,
  openKnowledge,
  openSession,
}: {
  chat: ChatStore;
  tabs: Tabs;
  sidebar: Sidebar;
  current?: Project;
  projects?: Project[];
  loadingConfiguration: boolean;
  adding: boolean;
  addError: string;
  listError: boolean;
  addProject: () => void;
  openMachines: () => void;
  reload: () => void;
  status: string;
  retryAgent: () => void;
  openSettings: () => void;
  onArchived: (id: string) => void;
  openKnowledge: () => void;
  openSession: (id: string, sessionId: string | null) => void;
}) {
  const { version } = window.lure.system;
  const active = useStore(
    tabs.store,
    (state) => current && state[current.id]?.active,
  );
  const loadingChat = useStore(
    chat.store,
    (state) => !!current && !!state.threads[current.id]?.loading,
  );
  const sessions = useStore(chat.store, (state) => state.sessions);
  const listFailed = useStore(chat.store, (state) => state.listFailed);
  useEffect(() => {
    if (!loadingConfiguration) void chat.refresh();
  }, [chat, loadingConfiguration]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState(false);
  const [runningOnly, setRunningOnly] = useState(false);
  const [now, setNow] = useState(Date.now);
  const localRuns = useStore(chat.store, (state) => state.running);
  const localRetries = useStore(chat.store, (state) => state.retrying);
  const running = new Set(localRuns);
  const retrying = new Set(localRetries);
  for (const item of sessions) {
    if (item.activity !== 'running' || running.has(item.id)) continue;
    running.add(item.id);
    if (item.retrying) retrying.add(item.id);
  }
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
  function selectProject(id: string, session: string | null) {
    openSession(id, session);
    setQuery('');
    setSearching(false);
    setRunningOnly(false);
  }
  return (
    <>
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
      <aside
        id="project-sidebar"
        className="workspace-projects"
        aria-label="项目列表"
        hidden={sidebar.collapsed}
      >
        <header className="workspace-projects-header">
          <div className="workspace-brand">
            <img src={logo} alt="" width={34} height={34} />
            <span>Lure{version && <small>v{version}</small>}</span>
          </div>
          <button
            type="button"
            className="workspace-start"
            disabled={!current || loadingChat || loadingConfiguration}
            onClick={() => current && selectProject(current.id, null)}
          >
            <MessageCirclePlus size={17} aria-hidden="true" />
            新对话
          </button>
          <button
            type="button"
            className="workspace-knowledge"
            disabled={!current}
            title={current ? '管理跨项目共享的知识' : '请先添加项目'}
            onClick={openKnowledge}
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
              onClick={openMachines}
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
              <button className="model-button" type="button" onClick={reload}>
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
                  showSelection={!!active?.startsWith('chat:')}
                  expanded={
                    sidebar.expanded[project.id] ?? current?.id === project.id
                  }
                  sidebar={sidebar}
                  running={running}
                  retrying={retrying}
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
    </>
  );
}
