import {
  type ComponentProps,
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Conversation } from '../conversation/Conversation';
import { TraceOutlet, TracePanel } from '../conversation/TracePanel';
import { type LibraryNavigation, LibraryWorkspace } from '../library/Library';
import { FileExplorer } from './FileExplorer';
import { FileViewer } from './FileViewer';
import { type Panel, RightSidebar, type Tools } from './RightSidebar';
import { TabBar } from './TabBar';
import { chatKey, type Tabs } from './tabs';
import { useFiles } from './useFiles';
import { useWorkbenchTabs } from './useWorkbenchTabs';
import './workbench.css';

type Props = ComponentProps<typeof Conversation> & {
  tabs: Tabs;
  tools: Tools;
  library: RefObject<LibraryNavigation | null>;
};
export function Workbench({ tabs, tools, library, ...props }: Props) {
  const { project, chat, models } = props;
  const id = project.id;
  const frame = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!frame.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) =>
      setWidth(entries[0]?.contentRect.width ?? 0),
    );
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  const drawer = width > 0 && width < tools.width + 520;
  const displayTrace = tools.open && tools.panel === 'trace';
  const {
    group,
    file,
    sessions,
    running,
    unread,
    sessionId,
    loading,
    title,
    showChat,
    pending,
    workspaceId,
    traceSession,
    traceTitle,
    citeFile,
    activate,
    close,
    root,
  } = useWorkbenchTabs(project, chat, tabs, displayTrace);
  const notes = tools.open && tools.panel === 'notes';
  const show = tools.show;
  const showNotes = useCallback(
    (display: boolean) => show(display ? 'notes' : undefined),
    [show],
  );
  useEffect(() => {
    if (!sessionId || !unread.has(sessionId) || !showChat || loading) return;
    const read = () => {
      if (
        !document.hidden &&
        document.hasFocus() &&
        (!notes || frame.current?.dataset.global !== 'true')
      )
        chat.markRead(sessionId);
    };
    read();
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    return () => {
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus', read);
    };
  }, [chat, sessionId, unread, showChat, loading, notes]);
  const tree = tools.open && tools.panel === 'files';
  const files = useFiles(id, workspaceId, tree || !!file);
  function choose(panel: Panel) {
    if (panel === 'notes') library.current?.openNotes();
    else show(panel);
  }
  function openFile(path: string, permanent = false) {
    if (workspaceId) tabs.file(id, workspaceId, path, permanent);
  }
  function locate(turn: string) {
    if (!traceSession) return;
    tabs.chat(id, traceSession);
    if (drawer) show();
    const node = Array.from(
      frame.current?.querySelectorAll<HTMLElement>('.chat-turn') ?? [],
    ).find((el) => el.dataset.turnId === turn);
    if (!node) return;
    requestAnimationFrame(() => {
      if (!node.isConnected) return;
      node.scrollIntoView?.({ block: 'center' });
      node.dataset.highlighted = 'true';
      setTimeout(() => {
        delete node.dataset.highlighted;
      }, 1400);
    });
  }
  function inspect(path: string) {
    const normalized = path.replaceAll('\\', '/');
    const prefix = root?.replaceAll('\\', '/').replace(/\/$/, '');
    openFile(
      prefix && normalized.startsWith(`${prefix}/`)
        ? normalized.slice(prefix.length + 1)
        : normalized.replace(/^\.\//, ''),
    );
  }
  return (
    <LibraryWorkspace
      ref={library}
      visible={notes}
      canCite={showChat}
      show={showNotes}
      models={models}
      projectId={id}
      title={title}
      sessionId={sessionId}
      chat={chat}
    >
      {(panel, global) => (
        <div
          className="workbench"
          ref={frame}
          data-drawer={drawer}
          data-global={global}
          data-tools={tools.open}
          style={{ '--tools-width': `${tools.width}px` } as CSSProperties}
        >
          <div className="workbench-center" hidden={global}>
            <h1 className="sr-only">{file?.path ?? title}</h1>
            {!global && (
              <TabBar
                group={group ?? tabs.get(id)}
                sessions={sessions}
                running={running}
                unread={unread}
                activate={activate}
                close={close}
                keep={(key) => tabs.keep(id, key)}
                move={(from, to) => tabs.move(id, from, to)}
                create={() => props.onChoose(id)}
                busy={!!loading}
                showTools={!tools.open ? () => choose(tools.panel) : undefined}
              />
            )}
            <div
              id="active-content"
              role="tabpanel"
              className="workbench-content"
            >
              <div
                className="workspace-thread"
                inert={!showChat}
                aria-hidden={!showChat}
              >
                <TraceOutlet.Provider
                  value={
                    target &&
                    displayTrace &&
                    sessionId &&
                    traceSession === sessionId
                      ? {
                          target,
                          sessionId,
                          openFile: workspaceId ? inspect : undefined,
                          locate,
                        }
                      : null
                  }
                >
                  <Conversation
                    {...props}
                    position={
                      sessionId
                        ? tabs.position(id, chatKey(sessionId))
                        : undefined
                    }
                  />
                </TraceOutlet.Provider>
              </div>
              {file && files.scope && (
                <FileViewer
                  key={file.id}
                  tab={file}
                  position={tabs.position(id, file.id)}
                  scope={files.scope}
                  revision={files.revision}
                  refresh={files.refresh}
                  cite={citeFile}
                  keep={() => tabs.keep(id, file.id)}
                />
              )}
              {!showChat && !file && (
                <div className="conversation-empty">
                  <p>从左侧选择对话，或从右侧打开文件。</p>
                  <button
                    type="button"
                    className="model-button"
                    onClick={() => props.onChoose(id)}
                  >
                    开始新对话
                  </button>
                </div>
              )}
            </div>
          </div>
          {global ? (
            panel
          ) : (
            <RightSidebar tools={tools} choose={choose}>
              {panel}
              {displayTrace && (
                <TracePanel
                  target={setTarget}
                  title={traceTitle}
                  linked={!!traceSession && traceSession === sessionId}
                />
              )}
              {tree &&
                (files.scope ? (
                  <FileExplorer
                    key={files.scope.workspaceId}
                    scope={files.scope}
                    name={project.name}
                    revision={files.revision}
                    root={root}
                    current={file?.path}
                    open={openFile}
                    refresh={files.refresh}
                    offline={files.offline}
                  />
                ) : (
                  <p className="tool-empty">
                    {pending
                      ? '工作树创建后即可浏览文件。'
                      : '正在确认工作目录…'}
                  </p>
                ))}
            </RightSidebar>
          )}
        </div>
      )}
    </LibraryWorkspace>
  );
}
