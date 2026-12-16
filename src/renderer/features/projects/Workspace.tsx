import {
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { SessionList } from '../../../shared/chat';
import type { ModelSnapshot } from '../../../shared/models';
import type { Project } from '../../../shared/projects';
import { Conversation } from '../conversation/Conversation';
import type { ChatStore } from '../conversation/store';

type Props = {
  chat: ChatStore;
  models?: ModelSnapshot;
  openModels: () => void;
  loadingConfiguration: boolean;
  selected: string | undefined;
  select: (id: string) => void;
  openSettings: () => void;
  status: string;
  retryAgent: () => void;
};

export function Workspace({
  chat,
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
  function startChat(id: string) {
    select(id);
    void chat.selectSession(id, null);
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
      if (startBlank) startChat(added.id);
      else select(added.id);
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
            onClick={() => current && void chat.selectSession(current.id, null)}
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
                  select={select}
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
        <section className="workspace-conversation" aria-label="对话区">
          <header className="workspace-conversation-header">
            <h1 title={title}>{title}</h1>
          </header>
          {current ? (
            <Conversation
              key={current.id}
              project={current}
              projects={projects ?? []}
              onChoose={startChat}
              onAdd={() => void addProject(true)}
              adding={adding}
              chat={chat}
              models={models}
              ready={ready}
              configure={openModels}
            />
          ) : (
            <div className="conversation-empty">
              <FolderPlus size={32} aria-hidden="true" />
              <h2>
                {projects?.length === 0 && !listError
                  ? '添加项目以开始'
                  : '选择一个项目'}
              </h2>
              <p>可在左侧选中已有项目，或添加本地项目目录。</p>
            </div>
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
  select,
  sessions,
}: {
  project: Project;
  chat: ChatStore;
  active: boolean;
  select: Props['select'];
  sessions: SessionList;
}) {
  const { id } = project;
  const FolderIcon = active ? FolderOpen : Folder;
  const selected = useStore(
    chat.store,
    (state) => state.threads[id]?.sessionId,
  );
  const hasBlank = useStore(chat.store, (state) => state.threads[id]?.hasBlank);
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
          onClick={() => select(id)}
        >
          <FolderIcon size={16} aria-hidden="true" />
          <span className="workspace-project-label" title={project.path}>
            {project.name}
          </span>
        </button>
        <button
          className="workspace-new-chat"
          aria-label="新建对话"
          title={`在 ${project.name} 中新建对话`}
          disabled={busy}
          type="button"
          onClick={() => open(null)}
        >
          <SquarePen size={15} aria-hidden="true" />
        </button>
      </div>
      {(hasBlank || sessions.length > 0) && (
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
                title={item.title}
                aria-current={
                  active && selected === item.id ? 'true' : undefined
                }
                disabled={busy}
                onClick={() => open(item.id)}
              >
                <span>
                  {running.includes(item.id) ? '生成中 · ' : ''}
                  {item.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
