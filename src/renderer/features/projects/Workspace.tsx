import { FolderPlus } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import type { Project } from '../../../shared/projects';
import type { ChatStore } from '../conversation/store';
import { Machines } from '../environment/Machines';
import type { LibraryNavigation } from '../library/Library';
import { useTools } from '../workbench/RightSidebar';
import type { Tabs } from '../workbench/tabs';
import { Workbench } from '../workbench/Workbench';
import { ProjectSidebar } from './ProjectSidebar';
import { useSidebar } from './sidebar';

type Props = {
  chat: ChatStore;
  tabs: Tabs;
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
  tabs,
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
  const [projects, setProjects] = useState<Project[]>();
  const tools = useTools();
  const library = useRef<LibraryNavigation>(null);
  const sidebar = useSidebar();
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
  function revealCurrent() {
    if (current && sidebar.expanded[current.id] === false)
      sidebar.toggle('expanded', current.id, true);
  }
  function selectProject(id: string) {
    select(id);
    if (sidebar.expanded[id] === false) sidebar.toggle('expanded', id, true);
  }
  function openSession(id: string, sessionId: string | null) {
    library.current?.closeKnowledge();
    selectProject(id);
    tabs.chat(id, sessionId);
    void chat.selectSession(id, sessionId);
  }
  function startChat(id: string) {
    openSession(id, null);
  }
  function onArchived(id: string) {
    setProjects((list) => list?.filter((project) => project.id !== id));
    tabs.drop(id);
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
      {machines && (
        <Machines select={addedProject} close={() => setMachines(false)} />
      )}
      <ProjectSidebar
        {...{
          chat,
          tabs,
          sidebar,
          current,
          projects,
          loadingConfiguration,
          adding,
          addError,
          listError,
          status,
          retryAgent,
          openSettings,
          onArchived,
          openSession,
        }}
        openMachines={() => setMachines(true)}
        addProject={() => void addProject()}
        reload={() => reload.current()}
        openKnowledge={() => library.current?.openKnowledge()}
      />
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
            <Workbench
              key={current.id}
              {...{ chat, tabs, tools, library, detail, models, ready, adding }}
              project={current}
              projects={projects ?? []}
              onChoose={startChat}
              onAdd={() => void addProject(true)}
              configure={openModels}
            />
          ) : (
            <>
              <header className="workspace-conversation-header">
                <h1>对话</h1>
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
