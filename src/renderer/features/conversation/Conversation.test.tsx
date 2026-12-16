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
    fileAccess: async (_, enabled) => enabled,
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
      projectId={id}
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
  await screen.findByText('开始对话');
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
  await screen.findByText('开始对话');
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
  await screen.findByText('开始对话');
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '未发送的草稿' },
  });
  act(() => {
    emit({ projectId, runId, partial: '项目一输出' });
    emit({ projectId, runId: '旧请求', partial: '无效输出' });
  });
  expect(screen.queryByText('项目一输出')).toBeNull();
  switchTo(projectId);
  expect(screen.getByText('项目一输出')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  expect(stop).toHaveBeenCalledWith(projectId, runId);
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

test('项目读写默认关闭，授权后按序展示工具状态、受限预览和最终结果', async () => {
  const { projectId, send, emit } = setup();
  await screen.findByText('开始对话');
  const toggle = screen.getByRole('button', { name: '项目读写' });
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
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
  expect(sent?.fileAccess).toBe(true);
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
