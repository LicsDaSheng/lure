import {
  Archive,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { SessionList } from '../../../shared/chat';
import type { TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import type { Project } from '../../../shared/projects';
import { Conversation } from '../conversation/Conversation';
import type { ChatStore } from '../conversation/store';
import { LibraryWorkspace } from '../library/Library';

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
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [listError, setListError] = useState(false);
  const reload = useRef<() => void>(() => {});
  const [adding, setAdding] = useState(false);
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
  function setProjectExpanded(id: string, value: boolean) {
    setExpanded((state) =>
      (state[id] ?? true) === value ? state : { ...state, [id]: value },
    );
  }
  function revealCurrent() {
    if (current) setProjectExpanded(current.id, true);
  }
  function selectProject(id: string) {
    select(id);
    setProjectExpanded(id, true);
  }
  function startChat(id: string) {
    selectProject(id);
    void chat.selectSession(id, null);
  }
  function onArchived(id: string) {
    setProjects((list) => list?.filter((project) => project.id !== id));
    if (selected === id) select(undefined);
  }
  async function addProject(startBlank = false) {
    if (adding) return;
    setAdding(true);
    setAddError('');
    try {
      const added = await window.lure.projects.open();
      if (!added) return;
      setProjects((list) => [
        added,
        ...(list ?? []).filter((item) => item.id !== added.id),
      ]);
      // 重新选择已归档目录时，原项目的对话也会重新出现在列表中。
      void chat.refresh();
      if (startBlank) startChat(added.id);
      else selectProject(added.id);
      if (listError) reload.current();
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
    <main className="workspace-page" data-agent-ready={ready}>
      <aside className="workspace-projects" aria-label="项目列表">
        <header className="workspace-projects-header">
          <div className="workspace-brand">
            <span>Lure</span>
            <button type="button" aria-label="搜索" disabled>
              <Search size={16} aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="workspace-start"
            disabled={!current || loadingChat || loadingConfiguration}
            onClick={() => current && startChat(current.id)}
          >
            <SquarePen size={15} aria-hidden="true" />
            新聊天
          </button>
        </header>
        <div className="workspace-projects-body">
          <div className="workspace-projects-heading">
            <h2>项目</h2>
            <button
              type="button"
              aria-label="新增项目"
              title="新增项目"
              disabled={
                loadingConfiguration || adding || (!projects && !listError)
              }
              onClick={() => void addProject()}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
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
              {projects.map((project) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  chat={chat}
                  active={current?.id === project.id}
                  expanded={expanded[project.id] ?? true}
                  onExpandedChange={setProjectExpanded}
                  select={selectProject}
                  onArchived={onArchived}
                  sessions={sessions.filter(
                    (item) => item.projectId === project.id,
                  )}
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
              key={current.id}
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
                <p>可在左侧选中已有项目，或添加本地项目目录。</p>
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}

function ProjectRow({
  project,
  chat,
  active,
  expanded,
  onExpandedChange,
  select,
  onArchived,
  sessions,
}: {
  project: Project;
  chat: ChatStore;
  active: boolean;
  expanded: boolean;
  onExpandedChange: (id: string, expanded: boolean) => void;
  select: (id: string) => void;
  onArchived: (id: string) => void;
  sessions: SessionList;
}) {
  const { id } = project;
  const [archive, setArchive] = useState<
    'confirm' | 'saving' | 'busy' | 'failed'
  >();
  async function confirmArchive() {
    setArchive('saving');
    try {
      await window.lure.projects.setStatus(id, 'archived');
      onArchived(id);
    } catch (error) {
      setArchive(
        error instanceof Error && error.message === 'busy' ? 'busy' : 'failed',
      );
    }
  }
  const selected = useStore(
    chat.store,
    (state) => state.threads[id]?.sessionId,
  );
  const hasBlank = useStore(chat.store, (state) => state.threads[id]?.hasBlank);
  const hasSessions = hasBlank || sessions.length > 0;
  const showSessions = hasSessions && expanded;
  const FolderIcon =
    showSessions || (active && !hasSessions) ? FolderOpen : Folder;
  const running = useStore(chat.store, (state) => state.running);
  const busy = useStore(chat.store, (state) => {
    const t = state.threads[id];
    return !!t?.loading;
  });
  function open(sessionId: string | null) {
    select(id);
    void chat.selectSession(id, sessionId);
  }
  return (
    <li>
      <div className="workspace-project-row">
        <button
          className="workspace-project-item"
          type="button"
          aria-current={active ? 'true' : undefined}
          aria-expanded={hasSessions ? expanded : undefined}
          onClick={() => onExpandedChange(id, !expanded)}
        >
          <FolderIcon size={16} aria-hidden="true" />
          <span className="workspace-project-label" title={project.path}>
            {project.name}
          </span>
        </button>
        <button
          className="workspace-project-action"
          aria-label="归档项目"
          title={`归档项目：${project.name}`}
          aria-expanded={!!archive}
          disabled={archive === 'saving'}
          type="button"
          onClick={() => setArchive(archive ? undefined : 'confirm')}
        >
          <Archive size={15} aria-hidden="true" />
        </button>
        <button
          className="workspace-project-action"
          aria-label="新建对话"
          title={`在 ${project.name} 中新建对话`}
          disabled={busy}
          type="button"
          onClick={() => open(null)}
        >
          <SquarePen size={15} aria-hidden="true" />
        </button>
      </div>
      {archive && (
        <div className="workspace-project-notice model-actions">
          <p>归档后保留本地文件和历史对话，可在「设置 → 已归档项目」中恢复。</p>
          {archive === 'busy' && (
            <p role="alert">请先停止该项目的任务或等待执行完成。</p>
          )}
          {archive === 'failed' && <p role="alert">归档失败，请重试。</p>}
          <button
            className="model-button"
            type="button"
            disabled={archive === 'saving'}
            onClick={() => void confirmArchive()}
          >
            确认归档
          </button>
          <button
            className="model-button"
            type="button"
            disabled={archive === 'saving'}
            onClick={() => setArchive(undefined)}
          >
            取消
          </button>
        </div>
      )}
      {showSessions && (
        <ul
          className="workspace-sessions"
          aria-label={`${project.name} 的对话`}
        >
          {hasBlank && (
            <li>
              <button
                type="button"
                aria-current={active && selected === null ? 'true' : undefined}
                disabled={busy}
                onClick={() => open(null)}
              >
                新对话
              </button>
            </li>
          )}
          {sessions.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                title={
                  item.worktreePath
                    ? `${item.title}\nWorktree · ${item.worktreePath}`
                    : item.title
                }
                aria-current={
                  active && selected === item.id ? 'true' : undefined
                }
                disabled={busy}
                onClick={() => open(item.id)}
              >
                {running.includes(item.id) && (
                  <LoaderCircle
                    className="workspace-session-spinner"
                    size={14}
                    role="img"
                    aria-label="生成中"
                  />
                )}
                {item.worktreePath && <GitFork size={14} aria-hidden="true" />}
                <span>{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
