import { createStore } from 'zustand/vanilla';
import type {
  ChatChoice,
  ChatSnapshot,
  ThinkingCatalog,
} from '../../../shared/chat';

type Thread = {
  snapshot?: ChatSnapshot;
  choice?: ChatChoice;
  draft: string;
  error?: string;
  loading?: boolean;
  run?: { id: string; text: string; partial: string; stopping: boolean };
};
export const emptyThread: Thread = { draft: '' };
export function createChatStore() {
  const store = createStore<{
    threads: Record<string, Thread>;
    catalog?: ThinkingCatalog;
  }>(() => ({ threads: {} }));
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
        window.lure.chat.history(projectId),
        store.getState().catalog ?? window.lure.chat.levels(),
      ]);
      store.setState({ catalog });
      patch(projectId, {
        snapshot,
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
  function subscribe() {
    return window.lure.chat.subscribe(({ projectId, runId, partial }) => {
      const { run } = current(projectId);
      if (run?.id === runId && !run.stopping)
        patch(projectId, { run: { ...run, partial } });
    });
  }
  async function send(projectId: string, choice: ChatChoice) {
    const { draft: text, run, snapshot } = current(projectId);
    if (!snapshot || snapshot.state === 'recovery' || run || !text.trim())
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
        runId,
        ...choice,
        text,
      });
      patch(projectId, { snapshot: result, run: undefined });
    } catch {
      // 主进程中断后，提交是否已落盘未知；重读快照但不自动重发。
      patch(projectId, { run: undefined, snapshot: undefined, draft: text });
      await load(projectId);
      if (current(projectId).snapshot)
        patch(projectId, {
          error: '发送未完成，请核对历史、模型配置和网络后再试。',
        });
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
  return { store, patch, load, subscribe, send, stop };
}
export type ChatStore = ReturnType<typeof createChatStore>;
