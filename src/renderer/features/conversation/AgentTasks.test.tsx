// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AgentInfo } from '../../../../plugins/subagents/contract';
import type { ToolRecord } from '../../../shared/chat';
import { selectModel, setup } from './Conversation.test.setup';

const check: AgentInfo = {
  id: 2,
  name: '代码审查',
  modelId: 'first',
  state: 'idle',
  tools: ['read', 'subagent'],
  archived: false,
  forked: false,
  through: 3,
  cost: 0,
  tokens: 10,
};
const testAgent: AgentInfo = {
  ...check,
  id: 3,
  name: '回归测试',
  state: 'working',
  activeTools: [{ callId: 'running', name: 'bash', status: 'running' }],
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
function spawn({ id, name }: AgentInfo): ToolRecord {
  return {
    role: 'tool',
    name: 'subagent',
    agentAction: 'spawn',
    agent: { id, name, deliveryId: id },
    id: `1:${id}`,
    delegation: { task: `任务-${name}`, startedAt: 1000 },
    status: 'success',
    path: name,
    text: '已完成',
  };
}
function report({ id, name }: AgentInfo, text: string) {
  return {
    role: 'assistant' as const,
    id: `report:${id}`,
    sender: {
      id,
      name,
      deliveryId: id,
      outcome: 'answered' as const,
      reportedAt: 15000,
      answerId: 3,
    },
    text,
  };
}

test('创建回执增量到达后组装并行任务，独立停止，手动展开后终态不收起，报告不重复', async () => {
  const { projectId, send, queue, emit } = setup();
  await screen.findByLabelText('消息');
  selectModel();
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '并行排查' },
  });
  fireEvent.click(button('发送消息'));
  const runId = send.mock.calls[0]?.[0].runId;
  if (!runId) throw Error('未发出请求');
  const frame = {
    projectId,
    runId,
    sessionId: runId,
    partial: '',
    agents: [check, testAgent],
  };
  const outcome = report(check, '**旧请求覆盖新结果**');
  const records = [spawn(check), spawn(testAgent), outcome];
  act(() =>
    emit({
      ...frame,
      sequence: 1,
      records: [
        { ...spawn(check), status: 'pending', agent: undefined },
        spawn(testAgent),
        outcome,
      ],
    }),
  );
  act(() => emit({ ...frame, sequence: 2, replacements: [[0, spawn(check)]] }));
  const group = button(/并行任务/);
  expect(group.textContent).toContain('1 / 2 已完成');
  expect(button('代码审查').textContent).toContain('14 秒');
  expect(screen.getAllByText('旧请求覆盖新结果')).toHaveLength(1);
  expect(button('回归测试').textContent).toContain('正在执行命令');
  expect(button('停止全部').textContent).toBe('停止全部');
  fireEvent.click(button('仅停止 回归测试'));
  await waitFor(() =>
    expect(queue).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: { mode: 'agent', action: 'stop', id: 3 },
      }),
    ),
  );
  fireEvent.click(group);
  expect(screen.queryByText('旧请求覆盖新结果')).toBeNull();
  fireEvent.click(group);
  fireEvent.click(button('展开 代码审查 的报告'));
  expect(screen.getByText('旧请求覆盖新结果').tagName).toBe('STRONG');
  act(() =>
    emit({
      ...frame,
      sequence: 3,
      records: [...records, report(testAgent, '已通过')],
      agents: [check, { ...testAgent, state: 'idle' }],
    }),
  );
  expect(group.getAttribute('aria-expanded')).toBe('true');
  expect(group.textContent).toContain('2 / 2 已完成');
  expect(screen.getByText('已通过')).toBeDefined();
  expect(screen.queryByText('停止全部')).toBeNull();
});

test('主对话按轮分组，跨轮仅配对第一次回报；同名不同 ID、提问、追加回报和失败不会被错误隐藏', async () => {
  const { chat, projectId } = setup();
  await screen.findByLabelText('消息');
  const sessionId = crypto.randomUUID();
  const another = { ...check, id: 4, state: 'failed' as const };
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        sessionId,
        state: 'idle',
        truncated: false,
        agents: [
          { ...check, archived: true },
          { ...testAgent, state: 'idle' },
          another,
        ],
        messages: [
          { role: 'user', text: '第一轮', id: 'u1' },
          spawn(check),
          spawn(testAgent),
          {
            role: 'assistant',
            id: 'question',
            sender: { id: 2, name: check.name },
            text: '需要确认范围',
          },
          report(testAgent, '已检查'),
          { role: 'user', text: '第二轮', id: 'u2' },
          report(check, '历史结论'),
          { ...report(check, '补充结论'), id: 'supplement' },
          spawn(another),
          {
            role: 'assistant',
            id: 'failure',
            sender: {
              id: 4,
              name: check.name,
              deliveryId: 4,
              outcome: 'failed',
            },
            text: '模型不可用',
          },
        ],
      },
    }),
  );
  const first = button(/并行任务/);
  expect(first.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByText('需要确认范围')).toBeDefined();
  expect(screen.getByText('补充结论')).toBeDefined();
  expect(screen.getByText('模型不可用')).toBeDefined();
  fireEvent.click(first);
  expect(screen.getAllByText('历史结论')).toHaveLength(1);
  expect(
    within(screen.getByLabelText('第 1 轮对话')).getByText('历史结论'),
  ).toBeDefined();
});

test('同一个成员的追加委派不并入已停止或仍在等待的创建任务', async () => {
  const { chat, projectId } = setup();
  await screen.findByLabelText('消息');
  const sessionId = crypto.randomUUID();
  const followUp = report(testAgent, '新的回归报告');
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        state: 'idle',
        truncated: false,
        agents: [check, testAgent],
        messages: [
          { role: 'user', id: 'u1', text: '检查' },
          spawn(check),
          {
            ...spawn(testAgent),
            agent: { id: 3, name: testAgent.name, deliveryId: 30 },
          },
          {
            ...spawn(check),
            id: 'stop:2',
            delegation: undefined,
            agentAction: 'stop',
            agent: { id: 2, name: check.name },
          },
          { role: 'user', id: 'u2', text: '重新委派' },
          report(check, '新的审查报告'),
          { ...followUp, sender: { ...followUp.sender, deliveryId: 31 } },
        ],
      },
    }),
  );
  const first = within(screen.getByLabelText('第 1 轮对话'));
  expect(first.getByRole('button', { name: '代码审查' }).textContent).toContain(
    '已停止',
  );
  expect(first.getByRole('button', { name: '回归测试' }).textContent).toContain(
    '运行中',
  );
  const second = within(screen.getByLabelText('第 2 轮对话'));
  expect(second.getByText('新的回归报告')).toBeDefined();
  expect(second.getByText('新的审查报告')).toBeDefined();
});

test('停止后按顺序复用成员：管理操作归入执行步骤，重新委派按新投递展示，详细模式也不单列成员链接', async () => {
  const { chat, projectId, switchTo } = setup(undefined, undefined, 1);
  await screen.findByLabelText('消息');
  const sessionId = crypto.randomUUID();
  const { id, name } = testAgent;
  const stop: ToolRecord = {
    id: '3:stop',
    role: 'tool',
    name: 'subagent',
    agentAction: 'stop',
    agent: { id, name },
    text: '已完成',
    path: name,
    status: 'success',
  };
  const send = (
    agent: AgentInfo,
    deliveryId: number,
    task: string,
  ): ToolRecord => ({
    ...spawn(agent),
    id: `send:${deliveryId}`,
    agentAction: 'send',
    agent: { id: agent.id, name: agent.name, deliveryId },
    delegation: { task },
  });
  const answer = report(check, '本轮结论');
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        state: 'idle',
        truncated: false,
        agents: [check, testAgent],
        messages: [
          { role: 'user', id: 'u1', text: '并行分析' },
          spawn(check),
          spawn(testAgent),
          report(check, '上轮结论'),
          { role: 'user', id: 'u2', text: '先审查再测试' },
          stop,
          {
            ...stop,
            id: '3:list',
            agentAction: 'list',
            agent: undefined,
            path: '',
          },
          {
            ...stop,
            id: '4:answer',
            agentAction: 'answer',
            agent: { id: check.id, name: check.name },
            path: check.name,
          },
          { ...stop, id: '5:configure', agentAction: 'configure' },
          send(check, 10, '重新审查'),
          {
            ...answer,
            id: 'r10',
            sender: { ...answer.sender, deliveryId: 10 },
          },
          send(testAgent, 11, '重新测试'),
          send(testAgent, 12, '补充要求'),
        ],
      },
    }),
  );
  const first = within(screen.getByLabelText('第 1 轮对话'));
  const next = within(screen.getByLabelText('第 2 轮对话'));
  expect(first.getByRole('button', { name: /并行任务/ }).textContent).toContain(
    '1 / 2',
  );
  expect(first.getByRole('button', { name }).textContent).toContain('已停止');
  expect(first.getByText('上轮结论')).toBeDefined();
  expect(
    next.getByRole('button', { name: /子代理任务/ }).textContent,
  ).toContain('1 / 2');
  expect(next.getByText('本轮结论')).toBeDefined();
  expect(next.getByRole('button', { name }).textContent).toContain('重新测试');
  expect(
    screen.getAllByRole('button', { name: `仅停止 ${name}` }),
  ).toHaveLength(1);
  expect(next.queryByLabelText(`停止子代理 ${name}`)).toBeNull();
  fireEvent.click(next.getByRole('button', { name: /4 次子代理操作/ }));
  expect(next.getByLabelText(`停止子代理 ${name}`)).toBeDefined();
  expect(next.getByLabelText('查看子代理列表')).toBeDefined();
  expect(next.getByLabelText(`读取子代理回复 ${check.name}`)).toBeDefined();
  expect(next.getByLabelText(`调整子代理配置 ${name}`)).toBeDefined();
  expect(next.queryByRole('button', { name: /^子代理 ·/ })).toBeNull();
  switchTo(projectId, 4);
  expect(next.getByLabelText(`停止子代理 ${name}`)).toBeDefined();
  expect(next.queryByRole('button', { name: /^子代理 ·/ })).toBeNull();
});

test('同标签内切换保留草稿，回报标记按回答 ID，追问只追加引用，Esc 回主对话', async () => {
  const { chat, projectId, send, queue } = setup(undefined, undefined, 1, true);
  await screen.findByLabelText('消息');
  const sessionId = crypto.randomUUID();
  const first = report(check, '相同回复');
  const messages = [
    spawn(check),
    first,
    {
      ...first,
      id: 'again',
      text: '追加报告',
      sender: { ...first.sender, answerId: 7 },
    },
  ];
  vi.mocked(chat.source.older).mockImplementation(
    async (_project, _session, _older, id) => ({
      truncated: false,
      messages:
        id === 2
          ? [
              {
                role: 'assistant',
                id: '2',
                sender: { id: 1, name: 'main' },
                text: '查代码',
              },
              { role: 'assistant', id: '3:0', text: '相同回复' },
              { role: 'user', id: '4', text: '追问' },
              { role: 'assistant', id: '5:0', text: '相同回复\n第二行' },
              {
                role: 'assistant',
                id: '6',
                sender: { id: 1, name: 'main' },
                text: '追加委派',
              },
              { role: 'assistant', id: '7:0', text: '追加报告' },
            ]
          : [{ role: 'assistant', id: '3:0', text: '其他回复' }],
    }),
  );
  act(() =>
    chat.patch(projectId, {
      sessionId,
      draft: '已有主草稿',
      snapshot: {
        sessionId,
        state: 'idle',
        truncated: false,
        messages,
        agents: [check, { ...testAgent, state: 'idle' }],
      },
    }),
  );
  const originalTask = () =>
    within(screen.getByRole('listitem')).getByRole('button', {
      name: '代码审查',
    });
  fireEvent.click(originalTask());
  expect(await screen.findAllByText('已回报主对话')).toHaveLength(2);
  expect(screen.getAllByText('主对话分派')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('子代理消息'), {
    target: { value: '保留追问' },
  });
  act(() => chat.patch(projectId, { agentId: 3 }));
  await screen.findByText('其他回复');
  expect(screen.getByLabelText('子代理消息')).toHaveProperty('value', '');
  expect(screen.queryByText('已回报主对话')).toBeNull();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByLabelText('消息')).toHaveProperty('value', '已有主草稿');
  fireEvent.click(originalTask());
  const cite = await screen.findByRole('button', { name: '引用到主对话' });
  expect(screen.getByLabelText('子代理消息')).toHaveProperty(
    'value',
    '保留追问',
  );
  fireEvent.click(cite);
  expect(screen.getByLabelText('消息')).toHaveProperty(
    'value',
    '已有主草稿\n\n> 子代理「代码审查」\n> 相同回复\n> 第二行\n\n',
  );
  expect(chat.store.getState().threads[projectId]?.agentDrafts?.[2]).toBe(
    '保留追问',
  );
  const fullDraft = '保'.repeat(64000);
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: fullDraft },
  });
  fireEvent.click(originalTask());
  fireEvent.click(await screen.findByRole('button', { name: '引用到主对话' }));
  expect(screen.getByRole('alert').textContent).toContain('超过 64,000 字符');
  expect(screen.getByLabelText('子代理消息')).toHaveProperty(
    'value',
    '保留追问',
  );
  fireEvent.click(button('返回主对话'));
  expect(screen.getByLabelText('消息')).toHaveProperty('value', fullDraft);
  expect(send).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
});

test('子对话展开执行步骤暂停跟随，切换后保留历史分页、阅读位置和展开状态', async () => {
  let resize = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(node: Element) {
        if (node.matches('.agent-thread .chat-transcript'))
          resize = this.callback;
      }
      disconnect() {}
      unobserve() {}
    },
  );
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByLabelText('消息');
  const sessionId = crypto.randomUUID();
  vi.mocked(chat.source.older).mockImplementation(
    async (_project, _session, cursor) =>
      cursor === 10
        ? {
            truncated: false,
            messages: [{ id: '1', role: 'user', text: '更早的问题' }],
          }
        : {
            truncated: true,
            olderEntryId: 10,
            messages: [
              { id: '11', role: 'user', text: '检查实现' },
              {
                id: '12',
                role: 'tool',
                name: 'read',
                path: 'main.ts',
                status: 'success',
                text: '已读取',
              },
              { id: '13:0', role: 'assistant', text: '结果' },
            ],
          },
  );
  act(() =>
    chat.patch(projectId, {
      sessionId,
      snapshot: {
        state: 'idle',
        truncated: false,
        agents: [check],
        messages: [spawn(check)],
      },
    }),
  );
  fireEvent.click(button('代码审查'));
  fireEvent.click(
    await screen.findByRole('button', { name: '加载更早的消息' }),
  );
  await screen.findByText('更早的问题');
  const log = () =>
    screen.getByLabelText('子代理对话').parentElement as HTMLElement;
  const box = log();
  let height = 500;
  Object.defineProperties(box, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => height },
  });
  box.scrollTop = 200;
  fireEvent.scroll(box);
  fireEvent.click(button(/读取 1 个文件/));
  height = 800;
  act(resize);
  expect(box.scrollTop).toBe(200);
  fireEvent.click(button('返回主对话'));
  fireEvent.click(button('代码审查'));
  await screen.findByText('更早的问题');
  expect(button(/读取 1 个文件/).getAttribute('aria-expanded')).toBe('true');
  expect(log().scrollTop).toBe(200);
});
