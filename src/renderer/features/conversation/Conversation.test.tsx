// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Bridge, TranscriptDetail } from '../../../shared/ipc';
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
function setup(
  gitStatus: Bridge['projects']['gitStatus'] = async () => ({
    state: 'not-repository',
  }),
  providers = models.providers,
  detail: TranscriptDetail = 4,
) {
  const projectId = crypto.randomUUID();
  const usage = vi.fn<Bridge['models']['usage']>().mockResolvedValue({
    kind: 'deepseek',
    balances: [{ currency: 'CNY', total: '12.34' }],
  });
  let emit: Parameters<Bridge['chat']['subscribe']>[0] = () => {};
  const send = vi.fn<Bridge['chat']['send']>();
  const stop = vi.fn<Bridge['chat']['stop']>().mockResolvedValue(undefined);
  const queue = vi.fn<Bridge['chat']['queue']>().mockResolvedValue(undefined);
  const bridge: Bridge['chat'] = {
    recover: vi.fn(),
    list: async () => [],
    history: async () => ({ state: 'idle', messages: [], truncated: false }),
    older: vi.fn(),
    toolDetail: vi.fn(),
    levels: async () => ({
      levels: [
        { kind: 'deepseek', modelId: 'first', levels: ['off', 'high'] },
        { kind: 'deepseek', modelId: 'second', levels: ['off'] },
      ],
    }),
    send,
    queue,
    stop,
    subscribe: (fn) => {
      emit = fn;
      return () => {};
    },
  };
  Object.defineProperty(window, 'lure', {
    value: { chat: bridge, projects: { gitStatus }, models: { usage } },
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
      detail={detail}
      models={{ ...models, providers }}
      ready
      configure={() => {}}
    />
  );
  const view = render(renderChat(projectId));
  return {
    projectId,
    chat,
    usage,
    send,
    queue,
    stop,
    emit,
    switchTo: (id: string) => view.rerender(renderChat(id)),
  };
}
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'lure');
});

test('输入框上方显示当前项目和 Git 变更，重新聚焦时更新，切换项目后忽略迟到的状态', async () => {
  const gitStatus = vi.fn<Bridge['projects']['gitStatus']>().mockResolvedValue({
    state: 'repository',
    name: 'demo-repo',
    branch: 'feature/test',
    ahead: 1,
    behind: 0,
    changedFiles: 8,
    changes: {
      modified: 2,
      added: 1,
      deleted: 1,
      renamed: 0,
      conflicted: 0,
      staged: 1,
      unstaged: 3,
      untracked: 4,
    },
  });
  const { projectId, switchTo } = setup(gitStatus);
  const bar = within(screen.getByRole('region', { name: '项目与 Git 状态' }));
  await bar.findByText('feature/test');
  expect(gitStatus).toHaveBeenCalledWith(projectId);
  expect(bar.getByTitle('/demo').textContent).toBe('示例');
  expect(bar.getByText('↑1')).toBeDefined();
  expect(bar.getByText('8 个文件')).toBeDefined();
  expect(bar.queryByText(/demo-repo|已暂存/)).toBeNull();
  expect(bar.getByTitle(/demo-repo/).title).toBe(
    'demo-repo · feature/test · 领先 1 · 修改 2 · 新增 1 · 删除 1 · 已暂存 1 · 未暂存 3 · 未跟踪 4',
  );

  let finish = () => {};
  gitStatus.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ state: 'unavailable' });
      }),
  );
  fireEvent.focus(window);
  expect(gitStatus).toHaveBeenCalledTimes(2);
  gitStatus.mockResolvedValueOnce({ state: 'not-repository' });
  const other = crypto.randomUUID();
  switchTo(other);
  await screen.findByText('非 Git 仓库');
  expect(gitStatus).toHaveBeenLastCalledWith(other);
  await act(async () => finish());
  expect(screen.queryByText('Git 状态不可用')).toBeNull();
  expect(screen.queryByText('demo-repo')).toBeNull();
});

test('按当前提供商展示余额或本地周重置时间，切换后忽略迟到结果，兼容网关不查询', async () => {
  const deepseek = models.providers[0];
  if (!deepseek) throw Error();
  const codex = crypto.randomUUID();
  const gateway = crypto.randomUUID();
  const { usage } = setup(undefined, [
    deepseek,
    {
      ...deepseek,
      id: codex,
      kind: 'openai_codex',
      name: 'Codex',
      baseUrl: null,
    },
    { ...deepseek, id: gateway, kind: 'openai_compatible', name: '网关' },
  ]);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const select = (id: string) =>
    fireEvent.change(screen.getByLabelText('模型'), {
      target: { value: JSON.stringify([id, 'first']) },
    });
  expect(usage).not.toHaveBeenCalled();
  select(providerId);
  await screen.findByText('余额 ¥12.34');
  expect(usage).toHaveBeenCalledWith(providerId);
  let finish = () => {};
  usage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            kind: 'deepseek',
            balances: [{ currency: 'USD', total: '98.00' }],
          });
      }),
  );
  fireEvent.focus(window);
  usage.mockResolvedValueOnce({
    kind: 'openai_codex',
    remainingPercent: 76,
    resetsAt: new Date(2030, 11, 25, 15, 30).getTime(),
  });
  select(codex);
  expect(usage).toHaveBeenLastCalledWith(codex);
  await screen.findByText(/周剩余 76% · 12\/25 15:30 重置/);
  await act(async () => finish());
  expect(screen.queryByText(/余额/)).toBeNull();
  select(gateway);
  expect(screen.queryByText(/周剩余/)).toBeNull();
  expect(usage).toHaveBeenCalledTimes(3);
  usage.mockRejectedValueOnce(Error('内部错误'));
  select(providerId);
  await screen.findByText('余额不可用');
  expect(screen.queryByText(/内部错误/)).toBeNull();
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

test('超时停止、异常中断和手动停止的提示互不混淆', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const snapshot = { messages: [], truncated: false };
  act(() =>
    chat.patch(projectId, {
      snapshot: { ...snapshot, state: 'aborted', stopReason: 'idle_timeout' },
    }),
  );
  expect(screen.getByText(/无进展，已超时停止/)).toBeDefined();
  expect(screen.queryByText('已停止生成。')).toBeNull();
  act(() =>
    chat.patch(projectId, {
      snapshot: {
        ...snapshot,
        state: 'recovery',
        stopReason: 'heartbeat_timeout',
      },
    }),
  );
  expect(screen.getByText(/Agent 失去响应/)).toBeDefined();
  expect(screen.getByRole('button', { name: '放弃任务' })).toBeDefined();
  act(() =>
    chat.patch(projectId, {
      snapshot: { ...snapshot, state: 'idle', stopReason: 'manual' },
    }),
  );
  expect(screen.getByText('已停止生成。')).toBeDefined();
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

test('三档思考自动展开，正文开始时收起，增量不打断手动开合，提交后不重复', async () => {
  const { projectId, send, emit } = setup(undefined, undefined, 3);
  await screen.findByRole('button', { name: '切换项目：示例' });
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.change(screen.getByLabelText('模型'), {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  const input = screen.getByLabelText('消息');
  fireEvent.change(input, { target: { value: '原始请求' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const target = { projectId, sessionId: runId, runId, partial: '' };
  const thought = {
    id: 'thought:123',
    role: 'thought' as const,
    text: '查看示例',
  };
  act(() =>
    emit({ ...target, sequence: 1, thought: { ...thought, streaming: true } }),
  );
  const button = screen.getByRole('button', { name: /正在思考/ });
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(thought.text)).toBeDefined();
  expect(screen.queryByText('正在生成…')).toBeNull();
  fireEvent.click(button);
  const latest = { ...thought, text: '查看示例 **检查依赖** <b>纯文本</b>' };
  act(() =>
    emit({ ...target, sequence: 2, thought: { ...latest, streaming: true } }),
  );
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(screen.getByText('检查依赖').tagName).toBe('STRONG');
  expect(screen.getByLabelText('模型思考').querySelector('b')).toBeNull();
  act(() =>
    emit({
      ...target,
      sequence: 3,
      partial: '回答',
      thought: { ...latest, streaming: false },
    }),
  );
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.textContent).toMatch(/思考过程.*秒/);
  expect(screen.queryByText('检查依赖')).toBeNull();
  fireEvent.click(button);
  act(() => emit({ ...target, sequence: 4, partial: '回答完成' }));
  expect(screen.getByText('检查依赖').tagName).toBe('STRONG');
  act(() =>
    emit({
      ...target,
      sequence: 5,
      thought: null,
      records: [latest, { id: 'a', role: 'assistant', text: '回答完成' }],
    }),
  );
  expect(screen.getAllByLabelText('模型思考')).toHaveLength(1);
  expect(screen.getByText('检查依赖').tagName).toBe('STRONG');
  expect(screen.getByLabelText('助手回复').textContent).not.toContain(
    '检查依赖',
  );
});

test('生成中可以继续输入，补充消息按当前运行发送，保留独立停止和会话草稿', async () => {
  const { chat, projectId, send, queue, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.change(screen.getByLabelText('模型'), {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  const input = screen.getByLabelText('消息') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: '原始请求' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const target = { projectId, sessionId: runId, runId };
  expect(input.readOnly).toBe(false);
  expect((screen.getByLabelText('模型') as HTMLSelectElement).disabled).toBe(
    true,
  );
  fireEvent.change(input, { target: { value: '补充要求' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  expect(queue).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(queue).toHaveBeenCalledOnce();
  expect(queue).toHaveBeenCalledWith({
    ...target,
    operation: { mode: 'steer', text: '补充要求' },
  });
  await waitFor(() => expect(input.value).toBe(''));
  act(() =>
    emit({
      ...target,
      sequence: 1,
      partial: '原回复',
      queued: [{ id: '1', mode: 'steer', text: '补充要求' }],
    }),
  );
  expect(screen.getByLabelText('待处理的补充消息').textContent).toContain(
    '补充要求',
  );
  act(() =>
    emit({
      ...target,
      sequence: 2,
      partial: '新回复',
      queued: [],
      records: [
        { id: '2', role: 'assistant', text: '原回复' },
        { id: '3', role: 'user', text: '补充要求' },
      ],
    }),
  );
  expect(screen.queryByLabelText('待处理的补充消息')).toBeNull();
  expect(screen.getAllByText('补充要求')).toHaveLength(1);
  expect(screen.getByText('新回复')).toBeTruthy();
  queue.mockRejectedValueOnce(Error('已结束'));
  fireEvent.change(input, { target: { value: '后续草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '发送补充消息' }));
  await screen.findByRole('alert');
  await act(async () => {
    await chat.selectSession(projectId, null);
    await chat.selectSession(projectId, runId);
  });
  expect(input.value).toBe('后续草稿');
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(queue).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledOnce();
});

test('后续执行仅在运行中可用，按模式展示、展开、跨会话恢复并单条撤回', async () => {
  const { chat, projectId, send, queue, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.change(screen.getByLabelText('模型'), {
    target: { value: JSON.stringify([providerId, 'first']) },
  });
  const input = screen.getByLabelText('消息') as HTMLTextAreaElement;
  const shortcut = { key: 'Enter', altKey: true };
  fireEvent.change(input, { target: { value: '重构登录' } });
  expect(screen.queryByLabelText('后续执行')).toBeNull();
  fireEvent.keyDown(input, shortcut);
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const target = { projectId, sessionId: runId, runId };
  fireEvent.change(input, { target: { value: '补测试' } });
  fireEvent.keyDown(input, { ...shortcut, isComposing: true });
  fireEvent.keyDown(input, { ...shortcut, shiftKey: true });
  fireEvent.keyDown(input, { ...shortcut, repeat: true });
  expect(queue).not.toHaveBeenCalled();
  fireEvent.keyDown(input, shortcut);
  expect(queue).toHaveBeenCalledWith({
    ...target,
    operation: { mode: 'followUp', text: '补测试' },
  });
  fireEvent.change(input, { target: { value: '更新文档' } });
  await waitFor(() =>
    expect(
      (screen.getByLabelText('后续执行') as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByLabelText('后续执行'));
  expect(queue).toHaveBeenLastCalledWith({
    ...target,
    operation: { mode: 'followUp', text: '更新文档' },
  });
  await waitFor(() => expect(input.value).toBe(''));
  expect(document.activeElement).toBe(input);
  const queued = ['补测试', '更新文档', '检查样式', '最终报告'].map(
    (text, index) => ({
      id: String(index + 2),
      mode: 'followUp' as const,
      text,
    }),
  );
  act(() =>
    emit({
      ...target,
      sequence: 1,
      partial: '处理中',
      queued: [{ id: '1', mode: 'steer', text: '不加依赖' }, ...queued],
    }),
  );
  expect(screen.getByLabelText('待处理的补充消息').textContent).toContain(
    '不加依赖',
  );
  expect(screen.queryByText('最终报告')).toBeNull();
  fireEvent.click(screen.getByText('展开全部'));
  expect(screen.getByText('最终报告')).toBeTruthy();
  await act(async () => chat.selectSession(projectId, null));
  expect(screen.queryByText('补测试')).toBeNull();
  await act(async () => chat.selectSession(projectId, runId));
  fireEvent.change(input, { target: { value: '保留草稿' } });
  await act(async () => {
    fireEvent.click(screen.getByLabelText('撤回第 2 条后续消息'));
  });
  expect(queue).toHaveBeenLastCalledWith({
    ...target,
    operation: { mode: 'withdraw', id: '3' },
  });
  expect(input.value).toBe('保留草稿');
  act(() =>
    emit({
      ...target,
      sequence: 2,
      partial: '开始测试',
      queued: queued.slice(2),
      records: [
        { id: '7', role: 'assistant', text: '重构完成' },
        { id: '8', role: 'user', text: '补测试' },
      ],
    }),
  );
  expect(screen.queryByText('更新文档')).toBeNull();
  expect(screen.getAllByText('补测试')).toHaveLength(1);
  expect(screen.getByText('后续执行 · 2')).toBeTruthy();
  expect(send).toHaveBeenCalledOnce();
});

test('只更新目标工具的输出，错误的增量基线触发只读核对，不广播全局状态', async () => {
  const { projectId, send, emit, chat } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  send.mockReturnValue(new Promise(() => {}));
  act(() => {
    chat.patch(projectId, { draft: '执行' });
    void chat.send(projectId, {
      providerId,
      modelId: 'first',
      thinking: 'off',
    });
  });
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const event = { projectId, sessionId: runId, runId, partial: '' };
  const command = {
    id: 'a',
    name: 'bash',
    role: 'tool',
    status: 'running',
    path: 'ls',
    text: '正在执行',
    preview: 'one',
  } as const;
  act(() =>
    emit({
      ...event,
      sequence: 1,
      records: [command, { ...command, id: 'b', path: 'pwd' }],
    }),
  );
  const render = vi.fn();
  const detach = chat.store.subscribe(render);
  const model = chat.store.getState().threads[projectId]?.model;
  const other = model?.row('b')?.content.read();
  const history = vi.spyOn(window.lure.chat, 'history');
  act(() =>
    emit({
      ...event,
      sequence: 2,
      replacements: [[0, { ...command, preview: 'two', description: 'two' }]],
    }),
  );
  expect(screen.getByText('two')).toBeDefined();
  expect(model?.row('b')?.content.read()).toBe(other);
  expect(render).not.toHaveBeenCalled();
  act(() => emit({ ...event, sequence: 3, replacements: [[1, command]] }));
  expect(history).toHaveBeenCalledWith(projectId, runId);
  expect(model?.row('b')?.content.read()).toBe(other);
  expect(send).toHaveBeenCalledOnce();
  detach();
});

test('四档逐项展示工具状态、受限预览和最终结果', async () => {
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
  expect(screen.queryByText('<script>文本</script>')).toBeNull();
  fireEvent.click(screen.getByText('已读取'));
  expect(
    (await screen.findByText('<script>文本</script>')).closest('details')?.open,
  ).toBe(true);
  expect(document.querySelector('.work-entry script')).toBeNull();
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
    expect(chat.store.getState().threads[projectId]?.model.run?.partial).toBe(
      '',
    );
    await chat.selectSession(projectId, first ?? null);
    expect(chat.store.getState().threads[projectId]?.model.run?.partial).toBe(
      '甲输出',
    );
    b.resolve({ state: 'idle', messages: [], truncated: false });
    await b.promise;
    expect(chat.store.getState().threads[projectId]?.model.run?.id).toBe(runId);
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

test('上滑触发单次翻页，保持原消息位置，保留生成进度和已加载历史', async () => {
  const { chat, projectId, send, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID();
  const recent = { id: '20', role: 'user' as const, text: '第二问' };
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        state: 'idle',
        messages: [recent],
        truncated: true,
        olderEntryId: 19,
      },
      choice: { providerId, modelId: 'first', thinking: 'off' },
      draft: '第三问',
    }),
  );
  let finish!: (value: Awaited<ReturnType<Bridge['chat']['send']>>) => void;
  send.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  const runId = send.mock.calls[0]?.[0].runId ?? '';
  const older = vi.mocked(window.lure.chat.older);
  let resolvePage!: (value: Awaited<ReturnType<typeof older>>) => void;
  older.mockReturnValueOnce(
    new Promise((resolve) => {
      resolvePage = resolve;
    }),
  );
  const box = screen.getByRole('log').parentElement as HTMLElement;
  Object.defineProperties(box, {
    scrollHeight: { value: 1000 },
    clientHeight: { value: 400 },
  });
  const anchor = screen.getByText('第二问').closest('article');
  Object.defineProperty(anchor, 'offsetTop', {
    get: () => (screen.queryByText('第一问') ? 470 : 70),
  });
  box.scrollTop = 25;
  fireEvent.scroll(box);
  fireEvent.scroll(box);
  expect(older).toHaveBeenCalledOnce();
  expect(older).toHaveBeenCalledWith(projectId, sessionId, 19);
  act(() =>
    emit({ projectId, sessionId, runId, sequence: 1, partial: '生成中' }),
  );
  await act(async () =>
    resolvePage({
      messages: [{ id: '1', role: 'user', text: '第一问' }],
      truncated: false,
    }),
  );
  expect(box.scrollTop).toBe(425);
  expect(screen.getByText('生成中')).toBeDefined();
  expect(screen.queryByText('加载更早的消息')).toBeNull();
  await act(async () =>
    finish({
      state: 'idle',
      truncated: true,
      olderEntryId: 19,
      messages: [recent, { id: '21', role: 'user', text: '第三问' }],
    }),
  );
  expect(screen.getByRole('log').textContent).toMatch(/第一问.*第二问.*第三问/);
  expect(screen.queryByText('加载更早的消息')).toBeNull();
});

test('分页失败可重试，按新游标继续加载，切换会话后忽略迟到的结果', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID();
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        state: 'idle',
        messages: [{ id: '20', role: 'assistant', text: '第二答' }],
        truncated: true,
        olderEntryId: 19,
      },
    }),
  );
  const older = vi.mocked(window.lure.chat.older);
  older.mockRejectedValueOnce(Error()).mockResolvedValueOnce({
    messages: [{ id: '10', role: 'user', text: '第二问' }],
    truncated: true,
    olderEntryId: 9,
  });
  fireEvent.click(screen.getByText('加载更早的消息'));
  fireEvent.click(await screen.findByText('加载失败，点击重试'));
  await screen.findByText('第二问');
  expect(
    screen.getByRole('region', { name: '第 1 轮对话' }).textContent,
  ).toMatch(/第二问.*第二答/);
  older.mockResolvedValueOnce({
    messages: [{ id: '1', role: 'user', text: '过期结果' }],
    truncated: false,
  });
  await act(async () => {
    const pending = chat.loadOlder(projectId);
    await chat.selectSession(projectId, null);
    await pending;
  });
  expect(older).toHaveBeenLastCalledWith(projectId, sessionId, 9);
  expect(screen.queryByText('过期结果')).toBeNull();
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
test('触顶显示实际轮数，继续执行沿用会话并保留草稿', async () => {
  const { chat, send, projectId } = setup();
  await screen.findByLabelText('消息');
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID();
  act(() =>
    chat.patch(projectId, {
      sessionId,
      draft: '另一个问题',
      choice: { providerId, modelId: 'first', thinking: 'off' },
      snapshot: {
        state: 'failed',
        failure: 'turn_limit',
        turns: 12,
        continueId: '42',
        messages: [],
        truncated: false,
      },
    }),
  );
  expect(screen.getByRole('alert').textContent).toContain('12 轮');
  expect(screen.queryByLabelText('工具轮次上限')).toBeNull();
  expect(screen.queryByText('不限轮次')).toBeNull();
  send.mockResolvedValue({ state: 'idle', messages: [], truncated: false });
  fireEvent.click(screen.getByRole('button', { name: '继续执行' }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, continueId: '42' }),
    ),
  );
  expect(screen.getByDisplayValue('另一个问题')).toBeTruthy();
});

test('模型请求失败后可从已有结果继续，保留输入框草稿', async () => {
  const { chat, send, projectId } = setup();
  await screen.findByLabelText('消息');
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID();
  act(() =>
    chat.patch(projectId, {
      sessionId,
      draft: '另一个问题',
      choice: { providerId, modelId: 'first', thinking: 'off' },
      snapshot: {
        state: 'failed',
        failure: 'model_error',
        continueId: '42',
        messages: [],
        truncated: false,
      },
    }),
  );
  expect(screen.getByRole('alert').textContent).toContain('模型服务请求失败');
  expect(screen.queryByRole('button', { name: /恢复任务/ })).toBeNull();
  send.mockResolvedValue({ state: 'idle', messages: [], truncated: false });
  fireEvent.click(screen.getByRole('button', { name: '继续执行' }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, continueId: '42' }),
    ),
  );
  expect(screen.getByDisplayValue('另一个问题')).toBeTruthy();
});
