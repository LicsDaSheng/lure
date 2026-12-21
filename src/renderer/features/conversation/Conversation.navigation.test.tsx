// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Bridge } from '../../../shared/ipc';
import { providerId, setup } from './Conversation.test.setup';

test('导航按问题分轮，扫读只预览最终答案，详情切换和流式增量保留刻度', async () => {
  const { chat, projectId, switchTo } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  vi.useFakeTimers();
  const messages = [
    { id: 'q1', role: 'user', text: '第一问' },
    { id: 'note', role: 'assistant', text: '计划' },
    { id: 'thought', role: 'thought', text: '思考' },
    {
      id: 'tool',
      role: 'tool',
      name: 'read',
      path: 'a.ts',
      status: 'success',
      text: '已读取',
      preview: '日志',
    },
    {
      id: 'a1',
      role: 'assistant',
      text: '**结论**：[完成](https://example.org)',
    },
    { id: 'q2', role: 'user', text: '第二问' },
    { id: 'a2', role: 'assistant', text: '第二答' },
  ] as const;
  const snapshot = {
    state: 'idle' as const,
    messages: [...messages],
    truncated: false,
  };
  act(() => chat.patch(projectId, { sessionId: 'one', snapshot }));
  expect(screen.queryByLabelText('对话导航')).toBeNull();
  const run = {
    id: 'live',
    text: '第三问',
    partial: '流式中间文本',
    sequence: 1,
    stopping: false,
  };
  act(() => chat.patch(projectId, { run }));
  const nav = screen.getByLabelText('对话导航');
  const ticks = within(nav).getAllByRole('button');
  expect(ticks).toHaveLength(3);
  switchTo(projectId, 1);
  act(() =>
    chat.patch(projectId, { run: { ...run, partial: '更多中间文本' } }),
  );
  expect(within(nav).getAllByRole('button')).toEqual(ticks);
  const box = screen.getByRole('log').parentElement as HTMLElement;
  const scrollTo = vi.fn();
  box.scrollTo = scrollTo;
  const preview = () => nav.querySelector('.navigator-preview');
  const wait = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const [first, second, last] = ticks;
  if (!first || !second || !last) throw Error('缺少导航刻度');
  fireEvent.mouseEnter(first);
  wait(119);
  expect(preview()).toBeNull();
  wait(1);
  expect(preview()?.textContent).toBe('第一问结论：完成');
  fireEvent.mouseLeave(first);
  fireEvent.mouseEnter(last);
  expect(preview()?.textContent).toBe('第三问正在生成…');
  fireEvent.mouseLeave(last);
  fireEvent.mouseEnter(second);
  expect(preview()?.textContent).toBe('第二问第二答');
  expect(last.getAttribute('aria-current')).toBe('location');
  expect(scrollTo).not.toHaveBeenCalled();
  fireEvent.mouseLeave(second);
  wait(179);
  const card = within(nav).getByText('第二答');
  fireEvent.mouseEnter(card);
  wait(200);
  fireEvent.click(card);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(
    document
      .querySelector('.chat-turn[data-highlighted]')
      ?.getAttribute('data-turn-id'),
  ).toBe('q2');
  expect(preview()).toBeNull();
  fireEvent.mouseEnter(first);
  wait(120);
  fireEvent.mouseLeave(first);
  wait(180);
  expect(preview()).toBeNull();
  fireEvent.mouseEnter(second);
  wait(120);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(preview()).toBeNull();
  fireEvent.mouseEnter(last);
  wait(120);
  act(() => chat.patch(projectId, { sessionId: 'two', snapshot, run }));
  expect(document.querySelector('.navigator-preview')).toBeNull();
});

test('阅读标记跟随视口，导航到达底部也不会恢复跟随，直到用户主动返回', async () => {
  let grow = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(node: Element) {
        if (node.classList.contains('chat-transcript')) grow = this.callback;
      }
      disconnect() {}
    },
  );
  let read = () => {};
  let root: Element | undefined;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: () => void, options: { root: Element }) {
        read = callback;
        root = options.root;
      }
      observe() {}
      disconnect() {}
    },
  );
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const box = screen.getByRole('log').parentElement as HTMLElement;
  let height = 1000;
  Object.defineProperties(box, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
  });
  const scrollTo = vi.fn();
  box.scrollTo = scrollTo;
  const messages = ['甲', '乙', '丙'].map((text) => ({
    id: text,
    role: 'user' as const,
    text,
  }));
  act(() =>
    chat.patch(projectId, {
      sessionId: 'one',
      snapshot: { state: 'idle', truncated: false, messages },
    }),
  );
  const nav = screen.getByLabelText('对话导航');
  const current = () =>
    nav.querySelector('[aria-current]')?.getAttribute('aria-label');
  expect(root).toBe(box);
  box.querySelectorAll('.chat-turn').forEach((section, i) => {
    Object.defineProperty(section, 'offsetTop', { value: 50 + i * 400 });
  });
  box.scrollTop = 400;
  act(read);
  expect(current()).toContain('乙');
  box.scrollTop = 600;
  fireEvent.scroll(box);
  expect(current()).toContain('丙');
  fireEvent.click(within(nav).getByRole('button', { name: /乙/ }));
  expect(scrollTo).toHaveBeenCalledWith({ top: 450, behavior: 'smooth' });
  box.scrollTop = 590;
  fireEvent.scroll(box);
  height += 100;
  act(grow);
  expect(box.scrollTop).toBe(590);
  box.scrollTop = 450;
  fireEvent(box, new Event('scrollend'));
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  fireEvent.click(within(nav).getByRole('button', { name: /丙/ }));
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 700, behavior: 'instant' });
  box.scrollTop = 700;
  fireEvent.scroll(box);
  fireEvent(box, new Event('scrollend'));
  height += 100;
  act(grow);
  expect(box.scrollTop).toBe(700);
  box.scrollTop = 800;
  fireEvent.scroll(box);
  height += 100;
  act(grow);
  expect(box.scrollTop).toBe(height);
});

test('历史前插后保留阅读标记，原刻度仍定位到同一问题', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const messages = ['第二问', '第三问', '第四问'].map((text) => ({
    id: text,
    role: 'user' as const,
    text,
  }));
  act(() =>
    chat.patch(projectId, {
      sessionId: 'one',
      snapshot: { state: 'idle', truncated: true, olderEntryId: 10, messages },
    }),
  );
  const box = screen.getByRole('log').parentElement as HTMLElement;
  Object.defineProperties(box, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1500 },
  });
  const scrollTo = vi.fn();
  box.scrollTo = scrollTo;
  const tick = screen.getByRole('button', { name: /跳转到.*第二问/ });
  const section = screen.getByText('第二问').closest('section');
  const position = { get: () => (screen.queryByText('第一问') ? 470 : 70) };
  Object.defineProperty(section, 'offsetTop', position);
  Object.defineProperty(
    screen.getByText('第二问').closest('article'),
    'offsetTop',
    position,
  );
  for (const item of box.querySelectorAll('.chat-turn:not(:first-child)'))
    Object.defineProperty(item, 'offsetTop', { value: 900 });
  vi.mocked(window.lure.chat.older).mockResolvedValueOnce({
    messages: [{ id: '第一问', role: 'user', text: '第一问' }],
    truncated: false,
  });
  box.scrollTop = 25;
  fireEvent.scroll(box);
  expect(tick.getAttribute('aria-current')).toBe('location');
  await screen.findByText('第一问');
  expect(box.scrollTop).toBe(425);
  expect(tick.getAttribute('aria-current')).toBe('location');
  fireEvent.click(tick);
  expect(scrollTo).toHaveBeenCalledWith({ top: 470, behavior: 'smooth' });
  expect(section?.hasAttribute('data-highlighted')).toBe(true);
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

test('切换会话后，恢复阅读位置和手动展开的工具组，不把状态带到另一会话', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  chat.source.history = async (_, id) => ({
    state: 'idle',
    sessionId: id ?? undefined,
    truncated: false,
    messages: [
      { id: 'q', role: 'user', text: '检查' },
      {
        id: 'tool',
        role: 'tool',
        name: 'read',
        path: 'a.ts',
        text: '已读取',
        preview: '内容',
        status: 'success',
      },
      { id: 'a', role: 'assistant', text: '完成' },
    ],
  });
  const select = async (id: string) =>
    act(async () => {
      await chat.selectSession(projectId, id);
    });
  await select('one');
  const log = screen.getByRole('log').parentElement as HTMLElement;
  Object.defineProperties(log, {
    scrollHeight: { value: 3000 },
    clientHeight: { value: 450 },
  });
  const toggle = () => {
    const node = log.querySelector<HTMLButtonElement>('.work-activity-toggle');
    if (!node) throw Error('缺少工具组');
    return node;
  };
  fireEvent.click(toggle());
  log.scrollTop = 453;
  fireEvent.scroll(log);
  await select('two');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  await select('one');
  expect(log.scrollTop).toBe(453);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
});

test('从笔记定位来源只激活一次，来源高亮期间仍可打开文件或关闭对话标签', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const list = vi.fn().mockResolvedValue({
    entries: [{ path: 'index.ts', directory: false }],
    truncated: false,
  });
  window.lure.files.list = list;
  const height = vi
    .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
    .mockReturnValue(360);
  try {
    act(() => {
      chat.store.setState({
        sessions: [{ id: 'a', projectId, title: '来源' }],
      });
      chat.patch(projectId, {
        sessionId: 'a',
        snapshot: {
          state: 'idle',
          truncated: false,
          messages: [
            { id: 'q', role: 'user', text: '来源问题' },
            { id: 'answer', role: 'assistant', text: '回答' },
          ],
        },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: '展开右侧栏' }));
    const file = await screen.findByRole('button', { name: 'index.ts' });
    fireEvent.click(file);
    await screen.findByText('内容');
    const answer = document.querySelector<HTMLElement>('.chat-answer');
    if (answer) answer.scrollIntoView = vi.fn();
    act(() => chat.patch(projectId, { sourceMessage: 'answer' }));
    expect(
      screen.getByRole('tab', { name: '来源', selected: true }),
    ).toBeDefined();
    fireEvent.click(file);
    expect(
      screen.getByRole('tab', { name: 'index.ts', selected: true }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '关闭标签：来源' }));
    expect(screen.queryByRole('tab', { name: '来源' })).toBeNull();
  } finally {
    height.mockRestore();
  }
});

test('流式输出在滚动事件送达前再次增高时仍跟随底部，用户上滚后不再抢回位置', async () => {
  let grow = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(node: Element) {
        if (node.classList.contains('chat-transcript')) grow = this.callback;
      }
      disconnect() {}
    },
  );
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const box = screen.getByRole('log').parentElement as HTMLElement;
  let height = 1000,
    top = 0;
  Object.defineProperties(box, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
    scrollTop: {
      get: () => top,
      set: (y: number) => {
        top = Math.min(y, height - 400);
      },
    },
  });
  act(() =>
    chat.patch(projectId, {
      sessionId: 'long',
      snapshot: {
        state: 'idle',
        truncated: false,
        messages: [{ id: 'u', role: 'user', text: '长对话' }],
      },
    }),
  );
  expect(box.scrollTop).toBe(600);
  // 浏览器还未派发上一次程序滚动的事件，新回答已经改变布局。
  height += 112;
  fireEvent.scroll(box);
  act(grow);
  expect(box.scrollTop).toBe(712);
  box.scrollTop = 300;
  fireEvent.scroll(box);
  height += 200;
  act(grow);
  expect(box.scrollTop).toBe(300);
});
