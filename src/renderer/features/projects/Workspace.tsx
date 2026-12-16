import {
  CircleCheck,
  Cpu,
  Folder,
  FolderPlus,
  MessageSquare,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import logo from '../../../../assets/logo.svg';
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
  async function addProject() {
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
      select(added.id);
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
    <main className="workspace-page">
      <aside
        className="workspace-projects"
        aria-labelledby="workspace-projects-title"
      >
        <header className="workspace-projects-header">
          <div className="workspace-projects-title">
            <img src={logo} width={24} height={24} alt="" />
            <h2 id="workspace-projects-title">项目列表</h2>
          </div>
          <button
            className="model-button model-primary"
            type="button"
            disabled={
              loadingConfiguration || adding || (!projects && !listError)
            }
            onClick={() => void addProject()}
          >
            <FolderPlus size={16} aria-hidden="true" />
            新增项目
          </button>
        </header>
        <div className="workspace-projects-body">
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
              {projects.map((project) => (
                <li key={project.id}>
                  <button
                    className="workspace-project-item"
                    type="button"
                    aria-current={
                      current?.id === project.id ? 'true' : undefined
                    }
                    onClick={() => select(project.id)}
                  >
                    <Folder size={17} aria-hidden="true" />
                    <span className="workspace-project-label">
                      <strong>{project.name}</strong>
                      <span title={project.path}>{project.path}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer className="workspace-projects-footer">
          <button
            className="workspace-settings model-button"
            type="button"
            onClick={openSettings}
          >
            <Settings size={19} aria-hidden="true" />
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
            <h1>{current?.name ?? '对话'}</h1>
            {current && <p className="model-wrap">{current.path}</p>}
          </header>
          {current ? (
            <Conversation
              key={current.id}
              projectId={current.id}
              chat={chat}
              models={models}
              ready={ready}
              configure={openModels}
            />
          ) : (
            <div className="conversation-empty">
              <MessageSquare size={28} aria-hidden="true" />
              <h2>
                {projects?.length === 0 && !listError
                  ? '添加项目以开始'
                  : '选择一个项目'}
              </h2>
              <p>可在左侧选中已有项目，或添加本地项目目录。</p>
            </div>
          )}
          <footer className="workspace-health">
            <Cpu size={16} aria-hidden="true" />
            <span>Agent 运行环境</span>
            <p role="status">{status}</p>
            {ready ? (
              <CircleCheck size={16} aria-label="就绪" />
            ) : (
              status === '连接中断' && (
                <button
                  className="model-button"
                  type="button"
                  onClick={retryAgent}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  重试
                </button>
              )
            )}
          </footer>
        </section>
      )}
    </main>
  );
}
