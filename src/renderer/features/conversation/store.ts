import { createStore } from 'zustand/vanilla';
import type {
  ChatChoice,
  ChatSnapshot,
  SessionList,
  ThinkingCatalog,
} from '../../../shared/chat';

type Draft = { draft: string; choice?: ChatChoice };
type Thread = {
  sessionId?: string | null;
  hasBlank?: boolean;
  focusRequest?: number;
  snapshot?: ChatSnapshot;
  choice?: ChatChoice;
  draft: string;
  error?: string;
  loading?: boolean;
  fileAccess?: boolean;
  authorizing?: boolean;
  run?: {
    records?: ChatSnapshot['messages'];
    id: string;
    text: string;
    partial: string;
    stopping: boolean;
  };
};
export const emptyThread: Thread = { draft: '' };
export function createChatStore() {
  const store = createStore<{
    threads: Record<string, Thread>;
    sessions: SessionList;
    listFailed?: boolean;
    catalog?: ThinkingCatalog;
  }>(() => ({ threads: {}, sessions: [] }));
  const drafts = new Map<string, Draft>();
  let revision = 0;
  async function refresh() {
    const request = ++revision;
    try {
      const sessions = await window.lure.chat.list();
      if (request === revision) store.setState({ sessions, listFailed: false });
    } catch {
      if (request === revision) store.setState({ listFailed: true });
    }
  }
  function current(id: string) {
    return store.getState().threads[id] ?? emptyThread;
  }
  function patch(id: string, changes: Partial<Thread>) {
    store.setState((state) => ({
      threads: { ...state.threads, [id]: { ...current(id), ...changes } },
    }));
  }
  async function load(projectId: string) {
    const thread = current(projectId);
    if (thread.loading || thread.run || thread.snapshot) return;
    patch(projectId, { loading: true, error: undefined });
    try {
      const [snapshot, catalog] = await Promise.all([
        window.lure.chat.history(projectId, thread.sessionId),
        store.getState().catalog ?? window.lure.chat.levels(),
      ]);
      store.setState({ catalog });
      patch(projectId, {
        snapshot,
        sessionId: snapshot.sessionId ?? thread.sessionId ?? null,
        fileAccess: snapshot.fileAccess === true,
        choice: thread.choice ?? snapshot.choice,
        loading: false,
      });
    } catch {
      patch(projectId, {
        loading: false,
        error: '无法加载对话，请检查 Agent 连接和本地会话。',
      });
    }
  }
  async function selectSession(projectId: string, sessionId: string | null) {
    let thread = current(projectId);
    if (thread.run || thread.loading || thread.authorizing) return;
    // 从未打开过的项目直接点加号时，先取回其最近使用的模型和权限。
    if (
      sessionId === null &&
      thread.sessionId === undefined &&
      !thread.snapshot
    ) {
      await load(projectId);
      thread = current(projectId);
    }
    if (thread.sessionId === sessionId && thread.snapshot) {
      if (sessionId === null)
        patch(projectId, {
          hasBlank: true,
          focusRequest: (thread.focusRequest ?? 0) + 1,
        });
      return;
    }
    const blank = `blank:${projectId}`;
    if (thread.sessionId !== undefined)
      drafts.set(thread.sessionId ?? blank, {
        draft: thread.draft,
        choice: thread.choice,
      });
    const saved = drafts.get(sessionId ?? blank);
    drafts.delete(sessionId ?? blank);
    patch(projectId, {
      sessionId,
      hasBlank: sessionId === null || drafts.has(blank),
      focusRequest:
        sessionId === null ? (thread.focusRequest ?? 0) + 1 : undefined,
      draft: saved?.draft ?? '',
      choice: saved?.choice ?? (sessionId === null ? thread.choice : undefined),
      error: undefined,
      snapshot:
        sessionId === null && store.getState().catalog
          ? { messages: [], state: 'idle', truncated: false }
          : undefined,
    });
    await load(projectId);
  }
  function subscribe() {
    return window.lure.chat.subscribe(
      ({ projectId, runId, partial, records }) => {
        const { run } = current(projectId);
        if (run?.id === runId && !run.stopping)
          patch(projectId, {
            run: { ...run, partial, records: records ?? run.records },
          });
      },
    );
  }
  async function toggleFiles(projectId: string) {
    const thread = current(projectId);
    if (thread.run || thread.authorizing) return;
    patch(projectId, { authorizing: true, error: undefined });
    try {
      const fileAccess = await window.lure.chat.fileAccess(
        projectId,
        !thread.fileAccess,
      );
      patch(projectId, { fileAccess, authorizing: false });
    } catch {
      patch(projectId, {
        authorizing: false,
        fileAccess: false,
        error: '无法更改项目读写权限，请检查项目目录。',
      });
    }
  }
  async function send(projectId: string, choice: ChatChoice) {
    const {
      draft: text,
      sessionId,
      run,
      snapshot,
      authorizing,
      fileAccess,
    } = current(projectId);
    if (
      authorizing ||
      !snapshot ||
      snapshot.state === 'recovery' ||
      run ||
      !text.trim()
    )
      return;
    const runId = crypto.randomUUID();
    patch(projectId, {
      choice,
      run: { id: runId, text, partial: '', stopping: false },
      draft: '',
      error: undefined,
    });
    try {
      const result = await window.lure.chat.send({
        projectId,
        sessionId,
        runId,
        ...choice,
        ...(fileAccess && { fileAccess }),
        text,
      });
      patch(projectId, {
        snapshot: result,
        sessionId: result.sessionId ?? sessionId,
        hasBlank: sessionId === null ? false : current(projectId).hasBlank,
        run: undefined,
      });
    } catch {
      // 主进程中断后，提交是否已落盘未知；重读快照但不自动重发。
      patch(projectId, { run: undefined, snapshot: undefined, draft: text });
      await load(projectId);
      if (current(projectId).snapshot)
        patch(projectId, {
          error: '发送未完成，请核对历史、模型配置和网络后再试。',
        });
    } finally {
      void refresh();
    }
  }
  async function stop(projectId: string) {
    const { run } = current(projectId);
    if (!run || run.stopping) return;
    patch(projectId, { run: { ...run, stopping: true } });
    try {
      await window.lure.chat.stop(projectId, run.id);
    } catch {
      if (current(projectId).run?.id === run.id)
        patch(projectId, { run, error: '停止请求未确认，请检查连接。' });
    }
  }
  return {
    store,
    patch,
    load,
    subscribe,
    send,
    stop,
    toggleFiles,
    selectSession,
    refresh,
  };
}
export type ChatStore = ReturnType<typeof createChatStore>;
