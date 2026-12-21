import { useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';
import type { Project } from '../../../shared/projects';
import type { ChatStore } from '../conversation/store';
import { insertFileReference } from '../environment/file-reference';
import { chatKey, type Tab, type Tabs } from './tabs';

export function useWorkbenchTabs(
  project: Project,
  chat: ChatStore,
  tabs: Tabs,
  displayTrace: boolean,
) {
  const id = project.id;
  const group = useStore(tabs.store, (s) => s[id]);
  const active = group?.items.find((t) => t.id === group.active);
  const file = active?.kind === 'file' ? active : undefined;
  const sessions = useStore(chat.store, (s) => s.sessions);
  const running = useStore(chat.store, (s) => s.running);
  const unread = useStore(chat.store, (s) => s.unread);
  const sessionId = useStore(chat.store, (s) => s.threads[id]?.sessionId);
  const loading = useStore(chat.store, (s) => s.threads[id]?.loading);
  const workspace = useStore(chat.store, (s) => s.threads[id]?.workspace);
  const source = useStore(chat.store, (s) => s.threads[id]?.sourceMessage);
  const session = sessions.find(
    (item) => item.projectId === id && item.id === sessionId,
  );
  const agent = useStore(chat.store, (state) => {
    const thread = state.threads[id];
    if (!thread?.agentId) return;
    const agents = thread.model.run?.agents ?? thread.snapshot?.agents;
    return agents?.find((a) => a.id === thread.agentId);
  });
  const title = session?.title ?? project.name;
  const traceTitle = agent ? `${title} · ${agent.name}` : title;
  const showChat = !group || active?.kind === 'chat';

  // 新对话首次发送时原位替换草稿，不抢占其他正在浏览的标签。
  const previous = useRef(sessionId);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = sessionId;
    if (sessionId === undefined) return;
    if (!group) {
      tabs.chat(id, sessionId);
      return;
    }
    if (
      active?.kind === 'chat' &&
      prior !== sessionId &&
      active.sessionId === prior &&
      sessionId !== null
    ) {
      tabs.chat(
        id,
        sessionId,
        prior === null ||
          (running.includes(sessionId) && !sessions.some((s) => s.id === prior))
          ? active.id
          : undefined,
      );
    }
  }, [active, group, id, sessionId, tabs, sessions, running]);

  // 来源高亮会停留数秒，只在收到新定位请求时切换标签，不锁住用户的下一次选择。
  useLayoutEffect(() => {
    if (source && sessionId && tabs.get(id).active !== chatKey(sessionId))
      tabs.chat(id, sessionId);
  }, [source, id, sessionId, tabs]);
  const pending = workspace?.kind === 'new' && !session?.workspaceId;
  useEffect(() => {
    if (sessionId && pending)
      void window.lure.projects
        .gitStatus(id, sessionId)
        .then(() => chat.refresh())
        .catch(() => {});
  }, [sessionId, pending, id, chat]);
  // 新工作树完成登记前不能把同名文件错误地指向主项目。
  const chatWorkspace =
    agent?.workspaceId ??
    session?.workspaceId ??
    (pending
      ? undefined
      : workspace?.kind === 'existing'
        ? workspace.id
        : session?.worktreePath || (sessionId && !session)
          ? undefined
          : id);
  const workspaceId = file?.workspaceId ?? (showChat ? chatWorkspace : id);

  // 文件只关联同一工作目录里最近访问的会话，优先采用独立子代理的目录。
  const related = file
    ? group?.recent
        .toReversed()
        .map((key) => group.items.find((t) => t.id === key))
        .find(
          (t) =>
            t?.kind === 'chat' &&
            t.sessionId &&
            sessions.some(
              (s) =>
                s.id === t.sessionId &&
                (s.id === sessionId ? chatWorkspace : (s.workspaceId ?? id)) ===
                  file.workspaceId,
            ),
        )
    : active;
  const traceSession = related?.kind === 'chat' ? related.sessionId : undefined;
  useEffect(() => {
    if (
      displayTrace &&
      file &&
      traceSession &&
      traceSession !== sessionId &&
      !loading &&
      !source
    )
      void chat.selectSession(id, traceSession);
  }, [displayTrace, file, traceSession, sessionId, loading, source, chat, id]);

  // 文件标签可跨工作树保留，只向同一工作区仍然打开的主对话插入相对路径。
  const citeFile =
    file &&
    !loading &&
    !agent &&
    file.workspaceId === chatWorkspace &&
    sessionId !== undefined &&
    group?.items.some((tab) => tab.id === chatKey(sessionId))
      ? () => {
          const draft = chat.store.getState().threads[id]?.draft ?? '';
          tabs.chat(id, sessionId);
          chat.compose(id, { draft: insertFileReference(draft, file.path) });
        }
      : undefined;

  function activate(tab: Tab) {
    tabs.open(id, tab);
    if (tab.kind === 'chat') void chat.selectSession(id, tab.sessionId);
  }
  function close(key: string) {
    tabs.close(id, key);
    const next = tabs.get(id);
    const tab = next.items.find((x) => x.id === next.active);
    if (tab?.kind === 'chat' && tab.sessionId !== sessionId)
      void chat.selectSession(id, tab.sessionId);
  }
  const root =
    workspaceId === id
      ? project.path
      : sessions.find((s) => s.workspaceId === workspaceId)?.worktreePath;
  return {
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
  };
}
