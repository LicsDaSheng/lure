import {
  ListTree,
  LoaderCircle,
  MessageCircle,
  PanelRightOpen,
  Plus,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { SessionList } from '../../../shared/chat';
import { measureSessionTitle, SessionTitle } from '../sessions/SessionTitle';
import { FileIcon } from './FileIcon';
import type { Group, Tab } from './tabs';

export function TabBar({
  group,
  sessions,
  running,
  unread,
  activate,
  close,
  keep,
  move,
  create,
  tracing,
  toggleTrace,
  showTools,
  busy,
}: {
  group: Group;
  sessions: SessionList;
  running: string[];
  unread: Set<string>;
  activate: (tab: Tab) => void;
  close: (id: string) => void;
  keep: (id: string) => void;
  move: (id: string, to: string) => void;
  create: () => void;
  tracing?: boolean;
  toggleTrace?: () => void;
  showTools?: () => void;
  busy: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const dragging = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (group.active)
      list.current
        ?.querySelector('[aria-selected=true]')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [group.active]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        !(e.ctrlKey || e.metaKey) ||
        e.shiftKey ||
        e.altKey ||
        e.key.toLowerCase() !== 'w'
      )
        return;
      e.preventDefault();
      if (!e.repeat && group.active) close(group.active);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [close, group.active]);
  return (
    <header className="workbench-bar">
      <div
        className="workbench-tabs"
        role="tablist"
        aria-label="已打开的标签"
        ref={list}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX))
            e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {group.items.map((tab, index) => {
          const file = tab.kind === 'file';
          const session =
            !file && tab.sessionId
              ? sessions.find((s) => s.id === tab.sessionId)
              : undefined;
          const label = file
            ? (tab.path.split('/').at(-1) ?? tab.path)
            : (session?.title ?? (tab.sessionId ? '对话' : '新对话'));
          const run =
            session &&
            (running.includes(session.id) || session.activity === 'running');
          const selected = group.active === tab.id;
          const hint = file
            ? `${tab.path}\n${tab.workspaceId}${tab.preview ? ' · 临时预览，双击保留' : ''}`
            : label;
          return (
            <div
              role="presentation"
              className="workbench-tab"
              data-active={selected}
              key={tab.id}
            >
              <button
                type="button"
                role="tab"
                draggable
                onDragStart={(e) => {
                  dragging.current = tab.id;
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('application/x-lure-tab', tab.id);
                }}
                onDragEnd={() => {
                  dragging.current = undefined;
                }}
                onDragOver={(e) => {
                  if (dragging.current) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!dragging.current) return;
                  e.preventDefault();
                  move(dragging.current, tab.id);
                  dragging.current = undefined;
                }}
                aria-label={label}
                title={hint}
                data-preview={file && tab.preview}
                aria-selected={selected}
                aria-controls="active-content"
                tabIndex={selected ? 0 : -1}
                onMouseEnter={file ? undefined : measureSessionTitle}
                onClick={() => activate(tab)}
                onDoubleClick={() => file && keep(tab.id)}
                onKeyDown={(e) => {
                  const n = group.items.length;
                  const i = (
                    {
                      ArrowLeft: (index + n - 1) % n,
                      ArrowRight: (index + 1) % n,
                      Home: 0,
                      End: n - 1,
                    } as Record<string, number>
                  )[e.key];
                  if (i === undefined) return;
                  const next = group.items[i];
                  if (!next) return;
                  e.preventDefault();
                  if (e.altKey) {
                    move(tab.id, next.id);
                    return;
                  }
                  list.current
                    ?.querySelectorAll<HTMLButtonElement>('[role=tab]')
                    [i]?.focus();
                  activate(next);
                }}
              >
                {file ? (
                  <FileIcon path={tab.path} />
                ) : run ? (
                  <LoaderCircle
                    size={14}
                    className="workspace-session-spinner"
                    aria-label="运行中"
                  />
                ) : (
                  <MessageCircle size={14} aria-hidden="true" />
                )}
                {file ? (
                  <span>{label}</span>
                ) : (
                  <SessionTitle>{label}</SessionTitle>
                )}
                {session && unread.has(session.id) && (
                  <i className="tab-unread" title="未读回复" />
                )}
              </button>
              <button
                type="button"
                className="tab-close"
                aria-label={`关闭标签：${label}`}
                title="关闭标签"
                onClick={() => close(tab.id)}
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        className="workbench-icon"
        type="button"
        title="新建对话"
        aria-label="新建对话标签"
        disabled={busy}
        onClick={create}
      >
        <Plus size={17} />
      </button>
      <div className="window-drag" />
      {toggleTrace && (
        <button
          className="workbench-icon"
          id="trace-toggle"
          type="button"
          title={tracing ? '关闭轨迹' : '查看轨迹'}
          aria-label="轨迹"
          aria-pressed={tracing}
          aria-controls="active-content"
          onClick={toggleTrace}
        >
          <ListTree size={17} aria-hidden="true" />
        </button>
      )}
      {showTools && (
        <button
          className="workbench-icon"
          type="button"
          title="展开右侧栏"
          aria-label="展开右侧栏"
          aria-controls="right-sidebar"
          onClick={showTools}
        >
          <PanelRightOpen size={17} />
        </button>
      )}
    </header>
  );
}
