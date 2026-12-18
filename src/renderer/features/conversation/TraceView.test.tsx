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

test('轨迹不受精简模式限制，支持概览定位、详情、显示列和搜索，返回对话保留草稿', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  act(() =>
    chat.patch(projectId, { sessionId: 'a', snapshot, draft: '继续检查' }),
  );
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    '对话',
    '轨迹',
    '笔记',
  ]);
  const tab = screen.getByRole('tab', { name: '轨迹' });
  fireEvent.click(tab);
  fireEvent.keyDown(tab, { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: '笔记', selected: true })).toBe(
    document.activeElement,
  );
  fireEvent.keyDown(document.activeElement as HTMLElement, {
    key: 'ArrowLeft',
  });
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('log')).toBeNull();
  const list = within(screen.getByRole('region', { name: '轨迹记录' }));
  expect(list.getByText(/初始系统提示词/)).toBeDefined();
  expect(list.getByText(/123 字符/)).toBeDefined();
  expect(list.getByText('先读取源码')).toBeDefined();
  expect(list.getByText('第 1 轮')).toBeDefined();
  for (const name of ['时长', '调用', '子调用'])
    fireEvent.click(screen.getByRole('button', { name }));
  expect(list.getByText('调用 2')).toBeDefined();
  expect(list.getByText('子 2')).toBeDefined();
  expect(list.getAllByText('2.0s')).toHaveLength(2);
  const segment = screen.getByRole('button', { name: /定位工具.*main.ts/ });
  fireEvent.click(segment);
  const row = list.getByRole('button', { name: /main.ts/ });
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(list.getByRole('article').querySelector('details')?.open).toBe(true);
  const search = screen.getByRole('searchbox', { name: '搜索轨迹' });
  fireEvent.change(search, { target: { value: 'enoent' } });
  expect(list.getAllByRole('button')).toHaveLength(1);
  expect(list.getByText(/other.ts/)).toBeDefined();
  fireEvent.change(search, { target: { value: '没有这段话' } });
  expect(list.getByText('没有匹配的记录')).toBeDefined();
  fireEvent.keyDown(tab, { key: 'ArrowLeft' });
  expect(screen.getByRole('log')).toBeDefined();
  expect(
    (screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement)
      .value,
  ).toBe('继续检查');
});

test('轨迹加载更早记录，接收不改变布局的增量帧并在切换会话时清空', async () => {
  const { chat, projectId } = setup(undefined, undefined, 4, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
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
  fireEvent.click(screen.getByRole('tab', { name: '轨迹' }));
  const list = within(screen.getByRole('region', { name: '轨迹记录' }));
  fireEvent.click(list.getByRole('button', { name: '加载更早的消息' }));
  await list.findByText('历史提问');
  expect(older).toHaveBeenCalledWith(projectId, 'a', 10);
  expect(list.getByText('第 3 轮')).toBeDefined();
  const thread = chat.store.getState().threads[projectId];
  act(() =>
    thread?.model.update(thread.snapshot?.messages, {
      ...run,
      partial: '开始回答问题',
    }),
  );
  expect(list.getByText('开始回答问题')).toBeDefined();
  act(() =>
    chat.patch(projectId, { sessionId: 'b', run: undefined, snapshot }),
  );
  expect(
    screen.getByRole('tab', { name: '对话' }).getAttribute('aria-selected'),
  ).toBe('true');
  expect(screen.queryByRole('searchbox')).toBeNull();
});
