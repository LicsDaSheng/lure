// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Bridge } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import { Conversation } from './Conversation';
import { createChatStore } from './store';

const providerId = crypto.randomUUID();
const models: ModelSnapshot = {
  login: { state: 'idle', manual: false },
  providers: [
    {
      id: providerId,
      kind: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      credential: 'saved',
      enabled: true,
      refresh: 'ready',
      models: ['first', 'second', 'disabled'].map((id) => ({
        id,
        name: id,
        source: 'remote',
        missing: false,
        manual: false,
        enabled: id !== 'disabled',
      })),
    },
  ],
};
function setup() {
  const projectId = crypto.randomUUID();
  let emit: Parameters<Bridge['chat']['subscribe']>[0] = () => {};
  const send = vi.fn<Bridge['chat']['send']>();
  const stop = vi.fn<Bridge['chat']['stop']>().mockResolvedValue(undefined);
  const bridge: Bridge['chat'] = {
    recover: vi.fn(),
    list: async () => [],
    history: async () => ({ state: 'idle', messages: [], truncated: false }),
    levels: async () => ({
      levels: [
        { kind: 'deepseek', modelId: 'first', levels: ['off', 'high'] },
        { kind: 'deepseek', modelId: 'second', levels: ['off'] },
      ],
    }),
    send,
    stop,
    subscribe: (fn) => {
      emit = fn;
      return () => {};
    },
  };
  Object.defineProperty(window, 'lure', {
    value: { chat: bridge },
    configurable: true,
  });
  const chat = createChatStore();
  chat.subscribe();
  const renderChat = (id: string) => (
    <Conversation
      key={id}
      project={{ id, name: '示例', path: '/demo' }}
      projects={[{ id, name: '示例', path: '/demo' }]}
      onChoose={vi.fn()}
      onAdd={vi.fn()}
      adding={false}
      chat={chat}
      models={models}
      ready
      configure={() => {}}
    />
  );
  const view = render(renderChat(projectId));
  return {
    projectId,
    chat,
    send,
    stop,
    emit,
    switchTo: (id: string) => view.rerender(renderChat(id)),
  };
}
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'lure');
});

test('只允许选用已启用模型；切换会重置不支持的档位，输入法确认及换行不发送', async () => {
  const { send } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const model = screen.getByLabelText('模型');
  const strength = screen.getByLabelText('思考强度') as HTMLSelectElement;
  expect(screen.queryByText('DeepSeek · disabled')).toBeNull();
  fireEvent.change(model, {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  fireEvent.change(strength, { target: { value: 'high' } });
  expect(strength.value).toBe('high');
  fireEvent.change(model, {
    target: { value: JSON.stringify([providerId, 'second']) },
  });
  expect(strength.value).toBe('off');
  expect(strength.disabled).toBe(true);
  const input = screen.getByLabelText('消息');
  fireEvent.change(input, { target: { value: '   ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.change(input, { target: { value: '中文输入' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  expect(send).not.toHaveBeenCalled();
  send.mockRejectedValueOnce(Error('不可回显的内部错误'));
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByRole('alert');
  expect(send).toHaveBeenCalledOnce();
  expect((input as HTMLTextAreaElement).value).toBe('中文输入');
  expect(screen.queryByText(/不可回显/)).toBeNull();
});

test('切换项目后保留输入草稿；过期帧不串入新项目，停止等待终态', async () => {
  const { projectId, send, stop, emit, switchTo } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  fireEvent.change(screen.getByLabelText('模型'), {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  const input = screen.getByLabelText('消息');
  fireEvent.change(input, { target: { value: '项目一' } });
  type Snapshot = Awaited<ReturnType<Bridge['chat']['send']>>;
  let finish: (value: Snapshot) => void = () => {};
  send.mockReturnValueOnce(
    new Promise<Snapshot>((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  expect(screen.getByText('项目一')).toBeDefined();
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const other = crypto.randomUUID();
  switchTo(other);
  await screen.findByRole('button', { name: '切换项目：示例' });
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '未发送的草稿' },
  });
  act(() => {
    emit({
      projectId,
      sessionId: runId,
      sequence: 1,
      runId,
      partial: '项目一输出',
    });
    emit({
      projectId,
      sessionId: runId,
      sequence: 2,
      runId: '旧请求',
      partial: '无效输出',
    });
  });
  expect(screen.queryByText('项目一输出')).toBeNull();
  switchTo(projectId);
  expect(screen.getByText('项目一输出')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  expect(stop).toHaveBeenCalledWith(projectId, runId, runId);
  expect(screen.queryByText('已停止生成。')).toBeNull();
  finish({
    state: 'aborted',
    messages: [{ id: '1', role: 'user', text: '项目一' }],
    truncated: false,
  });
  await waitFor(() => expect(screen.getByText('已停止生成。')).toBeDefined());
  switchTo(other);
  expect((screen.getByLabelText('消息') as HTMLTextAreaElement).value).toBe(
    '未发送的草稿',
  );
});

test('默认展示工具状态、受限预览和最终结果', async () => {
  const { projectId, send, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  expect(screen.queryByRole('button', { name: '项目读写' })).toBeNull();
  fireEvent.change(screen.getByLabelText('模型'), {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '读取' },
  });
  let done: (value: Awaited<ReturnType<Bridge['chat']['send']>>) => void =
    () => {};
  send.mockReturnValueOnce(
    new Promise((r) => {
      done = r;
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  const sent = send.mock.calls[0]?.[0];
  expect(sent).not.toHaveProperty('fileAccess');
  const record = {
    id: 'call',
    role: 'tool' as const,
    name: 'read' as const,
    path: 'a.txt',
    text: '正在读取',
    status: 'running' as const,
  };
  act(() =>
    emit({
      projectId,
      sessionId: sent?.runId ?? '',
      sequence: 1,
      runId: sent?.runId ?? '',
      partial: '',
      records: [record],
    }),
  );
  expect(screen.getByText('正在读取')).toBeDefined();
  done({
    state: 'idle',
    truncated: false,
    messages: [
      {
        ...record,
        status: 'success',
        text: '已读取',
        preview: '<script>文本</script>',
      },
    ],
  });
  await screen.findByText('已读取');
  expect(screen.getAllByText('a.txt')).toHaveLength(1);
  expect(
    screen.getByText('<script>文本</script>').closest('details')?.open,
  ).toBe(false);
});

test('同项目切换时保留两个运行，后台输出与终态只更新对应会话', async () => {
  const { chat, projectId, send, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  function deferred() {
    type Snapshot = Awaited<ReturnType<Bridge['chat']['send']>>;
    let resolve: (result: Snapshot) => void = () => {};
    const promise = new Promise<Snapshot>((done) => {
      resolve = done;
    });
    return { resolve, promise };
  }
  const a = deferred(),
    b = deferred();
  send.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const choice = { providerId, modelId: 'first', thinking: 'off' as const };
  await act(async () => {
    chat.patch(projectId, { draft: '甲' });
    void chat.send(projectId, choice);
    const first = chat.store.getState().threads[projectId]?.sessionId;
    expect(first).toBeTruthy();
    await chat.selectSession(projectId, null);
    chat.patch(projectId, { draft: '乙' });
    void chat.send(projectId, choice);
    expect(send).toHaveBeenCalledTimes(2);
    const runId = send.mock.calls[0]?.[0].runId ?? '';
    emit({
      projectId,
      sessionId: runId,
      sequence: 1,
      runId,
      partial: '甲输出',
    });
    expect(chat.store.getState().threads[projectId]?.run?.partial).toBe('');
    await chat.selectSession(projectId, first ?? null);
    expect(chat.store.getState().threads[projectId]?.run?.partial).toBe(
      '甲输出',
    );
    b.resolve({ state: 'idle', messages: [], truncated: false });
    await b.promise;
    expect(chat.store.getState().threads[projectId]?.run?.id).toBe(runId);
    a.resolve({ state: 'idle', messages: [], truncated: false });
    await a.promise;
  });
});

test.each(['resume', 'discard'] as const)(
  '待恢复时禁止发送，只有明确选择 %s 后才处置原任务',
  async (action) => {
    const { chat, projectId, send } = setup();
    await screen.findByRole('button', { name: '切换项目：示例' });
    const sessionId = crypto.randomUUID();
    const choice = { providerId, modelId: 'first', thinking: 'off' as const };
    const recover = vi.mocked(window.lure.chat.recover).mockResolvedValue({
      sessionId,
      state: action === 'discard' ? 'aborted' : 'idle',
      truncated: false,
      messages: [],
      choice,
    });
    act(() =>
      chat.patch(projectId, {
        sessionId,
        choice,
        draft: '保留草稿',
        snapshot: {
          sessionId,
          state: 'recovery',
          truncated: false,
          messages: [],
          choice,
          recoveryId: 'submission:1',
        },
      }),
    );
    expect(screen.getByRole('alert').textContent).toContain('不会撤销');
    fireEvent.keyDown(screen.getByLabelText('消息'), { key: 'Enter' });
    expect(recover).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: action === 'resume' ? /恢复任务/ : /放弃任务/,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(recover).toHaveBeenCalledWith({
      projectId,
      sessionId,
      runId: expect.any(String),
      action,
      recoveryId: 'submission:1',
    });
    expect(chat.store.getState().threads[projectId]?.draft).toBe('保留草稿');
    expect(send).not.toHaveBeenCalled();
  },
);

test('重开运行会话接回增量，跳帧时只读补齐工具记录，忽略旧帧', async () => {
  const { chat, projectId, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID(),
    runId = crypto.randomUUID();
  const active = {
    id: runId,
    text: '输入',
    partial: '开始',
    sequence: 1,
    stopping: false,
  };
  const snapshot = {
    sessionId,
    state: 'idle' as const,
    truncated: false,
    messages: [],
  };
  const history = vi
    .fn<Bridge['chat']['history']>()
    .mockResolvedValueOnce({ ...snapshot, active })
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue({
      ...snapshot,
      active: {
        ...active,
        partial: '输出',
        sequence: 3,
        records: [
          {
            id: 'tool',
            role: 'tool',
            name: 'read',
            status: 'success',
            path: 'a.txt',
            text: '已读取',
          },
        ],
      },
    });
  window.lure.chat.history = history;
  await act(async () => {
    await chat.selectSession(projectId, sessionId);
  });
  expect(history).toHaveBeenCalledWith(projectId, sessionId, runId);
  const event = { projectId, sessionId, runId };
  await act(async () => {
    emit({ ...event, sequence: 3, partial: '输出' });
    emit({ ...event, sequence: 2, partial: '旧输出' });
  });
  expect(screen.getByText('输出')).toBeDefined();
  expect(screen.getByText('已读取')).toBeDefined();
});

test('按用户消息分轮，截断的历史和正在生成的回答各自保留在所属轮次', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() =>
    chat.patch(projectId, {
      snapshot: {
        state: 'idle',
        truncated: true,
        messages: [
          { id: '1', role: 'assistant', text: '上轮结尾' },
          { id: '2', role: 'user', text: '第二问' },
          {
            id: '3',
            role: 'tool',
            name: 'read',
            path: 'a.ts',
            status: 'success',
            text: '已读取',
            preview: '内容',
          },
          { id: '4', role: 'assistant', text: '第二答' },
        ],
      },
      run: {
        id: crypto.randomUUID(),
        text: '第三问',
        partial: '正在回复',
        stopping: false,
        sequence: 1,
      },
    }),
  );
  expect(
    screen.getByRole('region', { name: '第 1 轮对话' }).textContent,
  ).toContain('上轮结尾');
  const second = screen.getByRole('region', { name: '第 2 轮对话' });
  expect(second.textContent).toMatch(/第二问.*已读取.*第二答/);
  expect(
    screen.getByRole('region', { name: '第 3 轮对话' }).textContent,
  ).toMatch(/第三问.*正在回复/);
});
