// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { selectModel, setup } from './Conversation.test.setup';

const agent = {
  id: 2,
  name: '审查员',
  tools: ['read', 'subagent'],
  state: 'working' as const,
  archived: false,
  modelId: 'first',
  forked: false,
  through: 5,
  tokens: 60,
  cost: 0,
  partial: '正在核查',
};
test('无需开启协作，进入指定子对话，独立停止、发送，返回不丢主对话草稿', async () => {
  const { chat, projectId, send, queue, emit } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  selectModel();
  expect(screen.queryByRole('button', { name: '子代理协作' })).toBeNull();
  expect(screen.queryByLabelText('子代理权限上限')).toBeNull();
  expect(screen.queryByLabelText('子代理列表')).toBeNull();
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '执行并行检查' },
  });
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  const sent = send.mock.calls[0]?.[0];
  if (!sent) throw Error('没有发出请求');
  expect(sent).not.toHaveProperty('delegation');
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '保留草稿' },
  });
  vi.mocked(chat.source.older).mockResolvedValue({
    messages: [{ id: '5', role: 'user', text: '独立历史' }],
    truncated: false,
  });
  act(() =>
    emit({
      sessionId: sent.runId,
      projectId,
      runId: sent.runId,
      sequence: 1,
      partial: '',
      agents: [agent],
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: /打开子代理 审查员/ }),
  );
  await screen.findByText('独立历史');
  expect(chat.source.older).toHaveBeenCalledWith(
    projectId,
    sent.runId,
    Number.MAX_SAFE_INTEGER,
    2,
  );
  expect(screen.getByText('正在核查')).toBeDefined();
  fireEvent.change(screen.getByLabelText('子代理消息'), {
    target: { value: '补充分析' },
  });
  fireEvent.click(screen.getByRole('button', { name: '发送给子代理' }));
  await waitFor(() =>
    expect(queue).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: { mode: 'agent', action: 'send', id: 2, text: '补充分析' },
      }),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: '停止子代理' }));
  await waitFor(() =>
    expect(queue).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: { mode: 'agent', action: 'stop', id: 2 },
      }),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: '返回主对话' }));
  expect((screen.getByLabelText('消息') as HTMLTextAreaElement).value).toBe(
    '保留草稿',
  );
});

test('追问沿用主代理分配的工具，不显示授权表单或从前端指定权限', async () => {
  const { chat, projectId, send } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  selectModel();
  const sessionId = crypto.randomUUID();
  const choice = chat.store.getState().threads[projectId]?.choice;
  vi.mocked(chat.source.older).mockResolvedValue({
    messages: [],
    truncated: false,
  });
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        sessionId,
        choice,
        state: 'idle',
        truncated: false,
        messages: [],
        agents: [
          { ...agent, tools: ['read', 'write', 'subagent'], state: 'idle' },
        ],
      },
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: /打开子代理 审查员/ }),
  );
  fireEvent.change(screen.getByLabelText('子代理消息'), {
    target: { value: '继续核对' },
  });
  const button = screen.getByRole('button', { name: '发送给子代理' });
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(screen.queryByRole('checkbox', { name: /本次允许/ })).toBeNull();
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.click(button);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId,
      target: 2,
      text: '继续核对',
    }),
  );
  expect(send.mock.calls[0]?.[0]).not.toHaveProperty('delegation');
});

test('所有成员归档后保留归档入口，历史报告仍能打开原成员', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const sessionId = crypto.randomUUID();
  vi.mocked(chat.source.older).mockResolvedValue({
    messages: [],
    truncated: false,
  });
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        sessionId,
        state: 'idle',
        truncated: false,
        messages: [
          {
            id: '10',
            role: 'assistant',
            text: '历史回报',
            sender: { id: agent.id, name: agent.name },
          },
        ],
        agents: [{ ...agent, archived: true, state: 'idle' }],
      },
    }),
  );
  expect(screen.queryByLabelText('子代理列表')).toBeNull();
  expect(screen.getByRole('button', { name: '已归档的子代理' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '审查员' }));
  await screen.findByRole('button', { name: '取消归档' });
  expect(chat.source.older).toHaveBeenCalledWith(
    projectId,
    sessionId,
    Number.MAX_SAFE_INTEGER,
    agent.id,
  );
});

test('独立子代理的目录树和轨迹文件只访问子工作树，回到主对话后恢复项目目录', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  const button = (name: string) => screen.getByRole('button', { name });
  await screen.findByRole('button', { name: '切换项目：示例' });
  const list = vi.fn().mockResolvedValue({ entries: [], truncated: false });
  const read = vi.fn().mockResolvedValue({ text: '子工作树内容' });
  Object.assign(window.lure.files, { list, read });
  vi.mocked(chat.source.older).mockResolvedValue({
    truncated: false,
    messages: [
      { id: '1', role: 'user', text: '检查实现' },
      {
        id: '2',
        role: 'tool',
        name: 'read',
        path: 'main.ts',
        status: 'success',
        preview: '子对话文件',
        text: '已读取',
      },
    ],
  });
  act(() => {
    chat.store.setState({
      sessions: [{ id: 'parent', projectId, title: '主对话' }],
    });
    chat.patch(projectId, {
      sessionId: 'parent',
      snapshot: {
        state: 'idle',
        truncated: false,
        messages: [],
        agents: [{ ...agent, state: 'idle', workspaceId: 'isolated' }],
      },
    });
  });
  fireEvent.click(button('展开右侧栏'));
  expect(list).toHaveBeenCalledWith({ projectId, workspaceId: projectId }, '');
  fireEvent.click(screen.getByRole('button', { name: /打开子代理 审查员/ }));
  await screen.findByText('检查实现');
  expect(list).toHaveBeenLastCalledWith(
    { projectId, workspaceId: 'isolated' },
    '',
  );
  const log = screen.getByRole('log', { name: '子代理对话' });
  const input = screen.getByRole('textbox', { name: '子代理消息' });
  fireEvent.change(input, { target: { value: '继续核查' } });
  fireEvent.click(button('轨迹'));
  expect(screen.queryByRole('log')).toBeNull();
  expect(screen.queryByRole('textbox', { name: '子代理消息' })).toBeNull();
  const trace = screen.getByRole('region', { name: '轨迹记录' });
  fireEvent.click(within(trace).getByRole('button', { name: /main.ts/ }));
  fireEvent.click(button('打开文件'));
  await screen.findByText('子工作树内容');
  expect(read).toHaveBeenCalledWith(
    { projectId, workspaceId: 'isolated' },
    'main.ts',
  );
  expect(
    screen.getByRole('tab', { name: 'main.ts', selected: true }),
  ).toBeDefined();
  expect(screen.queryByRole('button', { name: '轨迹' })).toBeNull();
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: '主对话' }));
  const detail = within(screen.getByRole('region', { name: '轨迹详情' }));
  expect(detail.getByRole('article').textContent).toContain('子对话文件');
  fireEvent.click(detail.getByRole('button', { name: '定位到对话' }));
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log', { name: '子代理对话' })).toBe(log);
  expect(screen.getByRole('textbox', { name: '子代理消息' })).toBe(input);
  expect(input).toHaveProperty('value', '继续核查');
  fireEvent.click(button('返回主对话'));
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith(
      { projectId, workspaceId: projectId },
      '',
    ),
  );
});
