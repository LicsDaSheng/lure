import { afterEach, expect, test, vi } from 'vitest';
import type { ChatSnapshot, ChatUpdate } from '../../../shared/chat';
import type { Bridge } from '../../../shared/ipc';
import { createChatStore } from './store';

const projectId = 'project';
const sessionId = 'session';
const event = { projectId, sessionId, runId: 'run', partial: '' };
const active = {
  id: event.runId,
  text: '问题',
  partial: '',
  sequence: 1,
  stopping: false,
  retry: { phase: 'waiting', attempt: 1, maxRetries: 3 } as const,
};
const snapshot: ChatSnapshot = {
  sessionId,
  state: 'idle',
  messages: [],
  truncated: false,
};

afterEach(() => vi.unstubAllGlobals());

async function attached() {
  let finish = () => {};
  const done = new Promise<ChatSnapshot>((resolve) => {
    finish = () => resolve(snapshot);
  });
  const history = vi
    .fn<Bridge['chat']['history']>()
    .mockResolvedValueOnce({ ...snapshot, active })
    .mockReturnValueOnce(done);
  const stop = vi.fn<Bridge['chat']['stop']>().mockResolvedValue(undefined);
  const commands = {
    levels: async () => ({ levels: [] }),
    list: async () => [],
    stop,
  };
  vi.stubGlobal('window', { lure: { chat: commands } });
  let emit: (frame: ChatUpdate) => void = () => {};
  const chat = createChatStore({
    history,
    older: vi.fn(),
    toolDetail: vi.fn(),
    image: vi.fn(),
    subscribe: (listener) => {
      emit = listener;
      return () => {};
    },
  });
  chat.subscribe();
  await chat.load(projectId);
  const state = chat.store.getState;
  const model = state().threads[projectId]?.model;
  return { chat, state, model, emit, history, stop, finish };
}

test('重连恢复重试；增量和阶段切换不广播，后台会话跳帧只读补齐，停止后不复活', async () => {
  const { chat, state, model, emit, history, finish } = await attached();
  const initial = state();
  expect(initial.retrying).toEqual(new Set([sessionId]));
  const notify = vi.fn();
  chat.store.subscribe(notify);
  emit({ ...event, sequence: 2, queued: [] });
  expect(model?.run?.retry).toBe(active.retry);
  emit({
    ...event,
    sequence: 3,
    retry: { ...active.retry, phase: 'retrying' },
  });
  expect(model?.run?.retry?.phase).toBe('retrying');
  expect(state().retrying).toBe(initial.retrying);
  expect(notify).not.toHaveBeenCalled();
  emit({ ...event, sequence: 4, retry: null });
  expect(model?.run?.retry).toBeNull();
  expect(state().retrying.size).toBe(0);
  expect(state().threads).toBe(initial.threads);
  expect(notify).toHaveBeenCalledOnce();

  await chat.selectSession(projectId, null);
  const background = state();
  history.mockResolvedValueOnce({
    ...snapshot,
    active: { ...active, sequence: 6 },
  });
  emit({ ...event, sequence: 6, thought: null, queued: [], records: [] });
  expect(history).toHaveBeenLastCalledWith(projectId, sessionId);
  await vi.waitFor(() => expect(state().retrying.has(sessionId)).toBe(true));
  emit({ ...event, sequence: 7, stopping: true });
  emit({ ...event, sequence: 8, retry: active.retry });
  expect(model?.run).toMatchObject({
    stopping: true,
    retry: null,
    sequence: 7,
  });
  expect(state().retrying.size).toBe(0);
  expect(state().threads).toBe(background.threads);
  finish();
});

test('主代理空闲后清除重试，子代理仍在运行和下一轮开始都不恢复旧提示', async () => {
  const { state, model, emit, finish } = await attached();
  emit({ ...event, sequence: 2, mainIdle: true });
  expect(state().running).toEqual([sessionId]);
  expect(state().retrying.size).toBe(0);
  expect(model?.layout.read().retry).toBeFalsy();
  emit({ ...event, sequence: 3, mainIdle: false });
  expect(state().retrying.size).toBe(0);
  expect(model?.layout.read().retry).toBeFalsy();
  finish();
});

test('手动停止立即清除重试，未确认时回滚，后台终态释放重试状态', async () => {
  const { chat, state, model, stop, finish } = await attached();
  stop.mockRejectedValueOnce(Error('offline'));
  const stopping = chat.stop(projectId);
  expect(state().retrying.size).toBe(0);
  expect(model?.run?.retry).toBeNull();
  await stopping;
  expect(state().retrying.has(sessionId)).toBe(true);
  expect(model?.run?.retry).toEqual(active.retry);
  await chat.selectSession(projectId, null);
  finish();
  await vi.waitFor(() => expect(state().running).toEqual([]));
  expect(state().retrying.size).toBe(0);
});
