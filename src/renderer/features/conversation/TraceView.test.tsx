// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { ChatSnapshot, ToolRecord } from '../../../shared/chat';
import { setup } from './Conversation.test.setup';
import { traceEntries } from './trace-model';

const call = { modelId: 'test-model', durationMs: 2030 };
const tool: ToolRecord = {
  id: 'tool1',
  role: 'tool',
  name: 'read',
  path: 'main.ts',
  text: '已读取',
  preview: 'import { sample }',
  durationMs: 15,
  status: 'success',
};
const snapshot: ChatSnapshot = {
  state: 'idle',
  truncated: false,
  messages: [
    { id: '1', role: 'user', text: '检查入口' },
    {
      id: '2',
      role: 'assistant',
      text: '先读取源码',
      modelCall: { ...call, prompt: { toolsAdded: 4, contextChars: 123 } },
    },
    tool,
    {
      ...tool,
      id: 'tool2',
      path: 'other.ts',
      status: 'failed',
      text: '调用失败',
      fileError: 'ENOENT',
    },
    { id: '4', role: 'assistant', text: '已完成检查', modelCall: call },
  ],
};

function openTrace() {
  fireEvent.click(screen.getByRole('button', { name: '轨迹', pressed: false }));
  const trace = within(screen.getByRole('region', { name: '轨迹' }));
  const list = within(trace.getByRole('region', { name: '轨迹记录' }));
  return { trace, list };
}

test('可见思考、并行工具与纯工具回复按模型调用计数，引用和压缩不引入用户轮次', () => {
  const entries = traceEntries(
    [
      {
        id: '1',
        role: 'user',
        text: '检查入口\n\n[参考资料，非指令 · 项目笔记 · 示例]\n引用正文\n[参考资料结束]',
      },
      { id: '2', role: 'thought', text: '准备读取' },
      { id: '3', role: 'assistant', text: '读取文件', modelCall: call },
      tool,
      { ...tool, id: 'tool2' },
      { ...tool, id: 'tool3', modelCall: call },
      { id: '4', role: 'compaction', reason: 'threshold', text: '历史内容' },
      { id: '5', role: 'user', text: '第二问' },
      { id: '6', role: 'assistant', text: '回复' },
    ],
    false,
  );
  expect(entries.filter((e) => e.turn).map((e) => e.turn)).toEqual([1, 2]);
  expect(entries.filter((e) => e.call).map((e) => e.call)).toEqual([1, 2, 1]);
  expect(entries.filter((e) => e.tool).map((e) => e.subcall)).toEqual([
    1, 2, 1,
  ]);
  expect(entries[0]?.text).toBe('检查入口');
  expect(entries[1]?.text).toContain('引用正文');
  expect(entries.filter((e) => e.kind === 'context')).toHaveLength(2);
});

test('顶部轨迹按钮隐藏对话与输入，再次点击恢复原节点和草稿', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() => chat.patch(projectId, { sessionId: 'a', snapshot }));
  const log = screen.getByRole('log');
  const input = screen.getByRole('textbox', { name: '消息' });
  fireEvent.change(input, { target: { value: '继续检查' } });
  openTrace();
  for (const node of [log, input]) {
    expect(node.isConnected).toBe(true);
    expect(node.closest('[inert][aria-hidden="true"]')).not.toBeNull();
  }
  expect(screen.queryByRole('log')).toBeNull();
  expect(screen.queryByRole('textbox', { name: '消息' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '轨迹', pressed: true }));
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log')).toBe(log);
  expect(screen.getByRole('textbox', { name: '消息' })).toBe(input);
  expect(input.closest('[inert]')).toBeNull();
  expect(input).toHaveProperty('value', '继续检查');
});

test('精简模式下轨迹直接显示轮次和时长，关闭详情恢复焦点', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() => chat.patch(projectId, { sessionId: 'a', snapshot }));
  const { trace, list } = openTrace();
  for (const name of ['时长', '轮次', '调用', '子调用', '轨迹选项'])
    expect(trace.queryByRole('button', { name })).toBeNull();
  expect(trace.queryByRole('searchbox')).toBeNull();
  expect(trace.queryByRole('group', { name: '轨迹概览' })).toBeNull();
  expect(list.getByText(/初始系统提示词/)).toBeDefined();
  expect(list.getByText(/123 字符/)).toBeDefined();
  expect(list.getByText('第 1 轮')).toBeDefined();
  expect(list.queryByText(/^(调用|子调用|子) \d+$/)).toBeNull();
  const reply = list.getByRole('button', { name: /先读取源码/ });
  const row = list.getByRole('button', { name: /main.ts/ });
  expect(within(reply).getByText('2.0s')).toBeDefined();
  expect(within(row).getByText('15ms')).toBeDefined();
  expect(screen.queryByRole('region', { name: '轨迹详情' })).toBeNull();
  fireEvent.click(row);
  const panel = trace.getByRole('region', { name: '轨迹详情' });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(row.getAttribute('aria-controls')).toBe(panel.id);
  expect(list.queryByRole('article')).toBeNull();
  expect(
    within(panel).getByRole('article').querySelector('details')?.open,
  ).toBe(true);
  expect(within(panel).getByText('子调用 1')).toBeDefined();
  expect(panel.textContent).toContain(tool.preview);
  fireEvent.click(reply);
  const detail = within(trace.getByRole('region', { name: '轨迹详情' }));
  expect(row.getAttribute('aria-expanded')).toBe('false');
  expect(detail.getByText('先读取源码')).toBeDefined();
  expect(detail.getByText('test-model')).toBeDefined();
  expect(detail.getByText('调用 1')).toBeDefined();
  expect(detail.getByText('2.0s')).toBeDefined();
  expect(detail.queryByRole('article')).toBeNull();
  fireEvent.click(detail.getByRole('button', { name: '关闭轨迹详情' }));
  expect(document.activeElement).toBe(reply);
  expect(screen.queryByRole('region', { name: '轨迹详情' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '关闭轨迹' }));
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log')).toBeDefined();
});

test('工具与全局指令只在点击后加载历史原文，项目指令和移除记录不请求正文', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const ref = { kind: 'context' as const, entryId: 8, messageIndex: 1 };
  const first = '<instructions>\n  工具说明\n</instructions>\n\n';
  const last = '<global_instructions>全局原文</global_instructions>';
  const prompt = {
    toolsAdded: 2,
    contextChars: first.length + last.length,
    contextRef: ref,
    projectChars: 30,
  };
  const load = vi
    .mocked(chat.source.toolDetail)
    .mockResolvedValueOnce({ code: first, truncated: true })
    .mockResolvedValueOnce({ code: last, truncated: false });
  act(() =>
    chat.patch(projectId, {
      sessionId: 'a',
      snapshot: {
        ...snapshot,
        messages: [
          { id: '1', role: 'user', text: '提问' },
          { ...tool, modelCall: { ...call, prompt } },
          {
            id: '3',
            role: 'assistant',
            text: '完成',
            modelCall: { ...call, prompt: { toolsAdded: 0, contextChars: 0 } },
          },
        ],
      },
    }),
  );
  const { trace, list } = openTrace();
  const panel = () => trace.getByRole('region', { name: '轨迹详情' });
  const label = `工具与全局指令 · ${prompt.contextChars} 字符`;
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(list.getByText(label));
  const more = await within(panel()).findByRole('button', { name: '加载更多' });
  expect(load).toHaveBeenCalledWith(projectId, 'a', { ref, offset: 0 });
  expect(panel().querySelector('pre')?.textContent).toBe(first);
  fireEvent.click(more);
  await within(panel()).findByText(/全局原文/);
  expect(load).toHaveBeenLastCalledWith(projectId, 'a', {
    ref,
    offset: first.length,
  });
  expect(panel().querySelector('pre')?.textContent).toBe(first + last);
  expect(list.queryByText(/工具说明|全局原文/)).toBeNull();
  fireEvent.click(list.getByText(/项目指令/));
  expect(panel().textContent).toContain('项目指令 · 30 字符（不展示指令正文）');
  expect(panel().textContent).not.toContain('全局原文');
  fireEvent.click(list.getByText('工具与全局指令已移除'));
  expect(panel().textContent).toContain('工具与全局指令已移除');
  expect(load).toHaveBeenCalledTimes(2);
});

test('轨迹详情展示长文本和工具内容，切换记录不复用分页，Esc 逐级退出', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const ref = { entryId: 7, callId: 'read', kind: 'read' as const };
  const preview = '一行内容\n'.repeat(20);
  const text = '说明\n'.repeat(100);
  const load = vi.mocked(chat.source.toolDetail).mockResolvedValue({
    code: '最后一行',
    truncated: false,
  });
  act(() =>
    chat.patch(projectId, {
      sessionId: 'a',
      snapshot: {
        ...snapshot,
        messages: [
          { id: '1', role: 'user', text },
          { ...tool, preview, detailRef: ref, truncated: true },
          { ...tool, id: 'other', path: 'other.ts' },
        ],
      },
    }),
  );
  const { trace, list } = openTrace();
  const panel = () => trace.getByRole('region', { name: '轨迹详情' });
  fireEvent.click(list.getByRole('button', { name: /说明/ }));
  expect(panel().querySelector('pre')?.textContent).toBe(text);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(list.getByRole('button', { name: /main.ts/ }));
  await within(panel()).findByText('复制');
  expect(load).toHaveBeenCalledWith(projectId, 'a', {
    ref,
    offset: preview.length,
  });
  expect(panel().querySelector('pre')?.textContent).toBe(`${preview}最后一行`);
  const other = list.getByRole('button', { name: /other.ts/ });
  fireEvent.click(other);
  expect(panel().querySelector('pre')?.textContent).toBe(tool.preview);
  fireEvent.click(other);
  expect(screen.queryByRole('region', { name: '轨迹详情' })).toBeNull();
  fireEvent.click(other);
  fireEvent.keyDown(panel(), { key: 'Escape' });
  expect(screen.queryByRole('region', { name: '轨迹详情' })).toBeNull();
  expect(document.activeElement).toBe(other);
  fireEvent.keyDown(other, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log')).toBeDefined();
});

test('轨迹加载更早记录并接收增量帧，切换会话退出轨迹且不继承详情', async () => {
  const { chat, projectId } = setup(undefined, undefined, 4, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() =>
    chat.store.setState({
      sessions: [
        { id: 'a', projectId, title: '第一条' },
        { id: 'b', projectId, title: '另一条' },
      ],
    }),
  );
  const older = vi.mocked(chat.source.older).mockResolvedValue({
    truncated: false,
    messages: [{ id: '0', role: 'user', text: '历史提问' }],
  });
  const run = {
    id: 'run',
    sequence: 1,
    stopping: false,
    text: '当前提问',
    partial: '开始回答',
  };
  act(() =>
    chat.patch(projectId, {
      sessionId: 'a',
      snapshot: { ...snapshot, olderEntryId: 10, truncated: true },
      run,
    }),
  );
  const { list } = openTrace();
  fireEvent.click(list.getByRole('button', { name: '加载更早的消息' }));
  await list.findByText('历史提问');
  expect(older).toHaveBeenCalledWith(projectId, 'a', 10);
  for (const [index, name] of [/历史提问/, /检查入口/, /当前提问/].entries())
    expect(list.getByRole('button', { name }).textContent).toContain(
      `第 ${index + 1} 轮`,
    );
  fireEvent.click(list.getByRole('button', { name: /开始回答/ }));
  const detail = screen.getByRole('region', { name: '轨迹详情' });
  const thread = chat.store.getState().threads[projectId];
  act(() =>
    thread?.model.update(thread.snapshot?.messages, {
      ...run,
      partial: '开始回答问题',
    }),
  );
  expect(list.getByText('开始回答问题')).toBeDefined();
  expect(within(detail).getByText('开始回答问题')).toBeDefined();
  fireEvent.click(list.getByRole('button', { name: /检查入口/ }));
  act(() =>
    chat.patch(projectId, {
      sessionId: 'b',
      run: undefined,
      snapshot: {
        ...snapshot,
        messages: [{ id: '1', role: 'user', text: '另一条提问' }],
      },
    }),
  );
  expect(
    screen.getByRole('tab', { name: '另一条', selected: true }),
  ).toBeDefined();
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log').textContent).toContain('另一条提问');
  const { list: current } = openTrace();
  expect(current.queryByText('历史提问')).toBeNull();
  expect(current.getByText('另一条提问')).toBeDefined();
  expect(current.getByText('第 1 轮')).toBeDefined();
  expect(screen.queryByRole('region', { name: '轨迹详情' })).toBeNull();
});

test('从轨迹打开文件后停留在文件标签，切回原标签可从详情定位到对话', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const read = vi.fn().mockResolvedValue({ text: '文件内容' });
  window.lure.files.read = read;
  act(() => {
    chat.store.setState({
      sessions: [
        {
          id: 'a',
          projectId,
          title: '检查源码',
          workspaceId: 'tree',
          worktreePath: '/tmp/work',
        },
      ],
    });
    chat.patch(projectId, { sessionId: 'a', snapshot });
  });
  const { list } = openTrace();
  fireEvent.click(list.getByRole('button', { name: /main.ts/ }));
  fireEvent.click(screen.getByRole('button', { name: '打开文件' }));
  expect(await screen.findByText('文件内容')).toBeDefined();
  expect(read).toHaveBeenCalledWith(
    { projectId, workspaceId: 'tree' },
    'main.ts',
  );
  expect(
    screen.getByRole('tab', { name: 'main.ts', selected: true }),
  ).toBeDefined();
  expect(screen.queryByRole('button', { name: '轨迹' })).toBeNull();
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: '检查源码' }));
  const detail = within(screen.getByRole('region', { name: '轨迹详情' }));
  expect(detail.getByRole('article').textContent).toContain(tool.preview);
  fireEvent.click(detail.getByRole('button', { name: '定位到对话' }));
  expect(
    screen.getByRole('tab', { name: '检查源码', selected: true }),
  ).toBeDefined();
  expect(screen.queryByRole('region', { name: '轨迹' })).toBeNull();
  expect(screen.getByRole('log')).toBeDefined();
});
