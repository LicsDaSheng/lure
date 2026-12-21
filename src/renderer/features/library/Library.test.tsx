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
import type { Bridge } from '../../../shared/ipc';
import {
  excerpt,
  type LibraryPage,
  type Material,
} from '../../../shared/library';
import { createChatStore } from '../conversation/store';
import { Cite } from './Cite';
import { LibraryWorkspace, SaveAnswer } from './Library';
import { Revisions, SourceLink } from './Organization';
import { LibraryContext, ReferenceChips } from './References';
import { createNotebook } from './store';

const note: Material = {
  id: crypto.randomUUID(),
  kind: 'note',
  body: 'first\r\nsecond\r\nprivate',
  title: '目录项',
  version: 1,
  author: 'user',
  created: 1,
  updated: 1,
  pinned: false,
  tags: '',
  applicability: '',
  abstract: '',
  removed: false,
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});
function setup() {
  const projectId = crypto.randomUUID();
  let item = note;
  let listener = () => {};
  const run = vi
    .fn<Bridge['library']['run']>()
    .mockImplementation(async () => ({ items: [item], total: 1 }));
  vi.stubGlobal('lure', {
    chat: {},
    library: {
      run,
      subscribe(fn: () => void) {
        listener = fn;
        return () => {
          listener = () => {};
        };
      },
    },
  });
  const chat = createChatStore();
  chat.patch(projectId, { draft: '' });
  const props = { chat, projectId, close: vi.fn() };
  const mount = () =>
    render(
      <LibraryWorkspace {...props} visible show={vi.fn()} title="项目">
        {null}
      </LibraryWorkspace>,
    );
  return {
    props,
    mount,
    run,
    update(next: Material) {
      item = next;
      act(() => listener());
    },
  };
}
const click = (text: string) => fireEvent.click(screen.getByText(text));
const edit = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
test('CRLF 选区只发送用户选中的文本，重新核对仍保留局部范围', () => {
  const { props } = setup();
  const view = render(<Cite {...props} item={note} />);
  click('引用到对话');
  const area = screen.getByLabelText('选取正文范围') as HTMLTextAreaElement;
  area.focus();
  area.setSelectionRange(6, 12);
  fireEvent.select(area);
  click('添加引用');
  expect(
    props.chat.store.getState().threads[props.projectId]?.references?.[0]?.body,
  ).toBe('second');
  view.unmount();
  render(<Cite {...props} item={note} />);
  click('引用到对话');
  click('更新引用');
  expect(
    props.chat.store.getState().threads[props.projectId]?.references?.[0]?.body,
  ).toBe('second');
});
test('换版后只恢复可唯一定位的引用，重复片段需重新选择', () => {
  const { props } = setup();
  props.chat.patch(props.projectId, {
    references: [excerpt({ ...note, body: 'first\nsecond\nprivate' }, 6, 12)],
  });
  const { rerender } = render(
    <Cite {...props} item={{ ...note, body: 'pre second post', version: 2 }} />,
  );
  click('引用到对话');
  click('更新引用');
  expect(
    props.chat.store.getState().threads[props.projectId]?.references?.[0],
  ).toMatchObject({ offset: 4, body: 'second' });
  rerender(
    <Cite
      key="v3"
      {...props}
      item={{ ...note, body: 'second second', version: 3 }}
    />,
  );
  click('引用到对话');
  expect(screen.getByText('更新引用').hasAttribute('disabled')).toBe(true);
});
test('新建多个草稿、预览、快捷保存，跨挂载只提交一次', async () => {
  const { mount, run } = setup();
  const view = mount();
  click('新建笔记');
  edit('资料标题', '草稿甲');
  edit('Markdown 正文', '**正文**');
  click('预览');
  expect(screen.getByText('正文').tagName).toBe('STRONG');
  click('新建笔记');
  edit('资料标题', '草稿乙');
  expect(localStorage.length).toBeGreaterThan(0);
  fireEvent.click(screen.getByText(/草稿甲/));
  let done!: (result: LibraryPage) => void;
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  fireEvent.keyDown(screen.getByLabelText('Markdown 正文'), {
    key: 's',
    ctrlKey: true,
  });
  view.unmount();
  mount();
  expect(screen.getByText(/保存中/)).toBeTruthy();
  await act(async () => done({ items: [note], total: 1 }));
  await screen.findByRole('heading', { name: '目录项' });
  expect(screen.queryByLabelText('Markdown 正文')).toBeNull();
  expect(screen.getByText(/草稿乙/)).toBeTruthy();
  expect(
    run.mock.calls.filter(([r]) => r.input.action === 'save'),
  ).toHaveLength(1);
});
test('收到更新后可对照编辑，取消放弃保留草稿，确认后显示最新版', async () => {
  const { mount, update } = setup();
  mount();
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('编辑'));
  edit('Markdown 正文', '手写');
  update({ ...note, version: 2, body: 'Agent 版本' });
  await screen.findByText(/版本冲突/);
  expect(screen.getByText('Agent 版本')).toBeTruthy();
  vi.stubGlobal(
    'confirm',
    vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
  );
  click('放弃草稿');
  expect(
    (screen.getByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
  ).toBe('手写');
  click('放弃草稿');
  await waitFor(() =>
    expect(document.querySelector('.chat-markdown')?.textContent).toBe(
      'Agent 版本',
    ),
  );
});

test('核对时明确确认才能从选段改为全文', () => {
  const { props } = setup();
  const prior = excerpt({ ...note, body: 'first\nsecond\nprivate' }, 6, 12);
  props.chat.patch(props.projectId, { references: [prior] });
  vi.stubGlobal(
    'confirm',
    vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
  );
  render(<Cite {...props} item={note} />);
  click('引用到对话');
  click('选择全文');
  click('更新引用');
  expect(
    props.chat.store.getState().threads[props.projectId]?.references,
  ).toEqual([prior]);
  click('更新引用');
  expect(
    props.chat.store.getState().threads[props.projectId]?.references?.[0]?.body,
  ).toBe('first\nsecond\nprivate');
});
test('回答操作使用带中文名称的图标按钮', () => {
  render(
    <LibraryContext.Provider value={{ save: vi.fn(), open: vi.fn() }}>
      <SaveAnswer id="1:0" body="回答" />
    </LibraryContext.Provider>,
  );
  for (const name of ['保存为笔记', '提炼为全局知识', '选取 Markdown']) {
    const button = screen.getByRole('button', { name });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).not.toBeNull();
  }
});
test('按原始 Markdown 保存包含格式的选段', () => {
  const save = vi.fn();
  render(
    <LibraryContext.Provider value={{ save, open: vi.fn() }}>
      <SaveAnswer id="1:0" body={'## 小节\r\n- **第一**\r\n- 第二'} />
    </LibraryContext.Provider>,
  );
  const toggle = screen.getByRole('button', { name: '选取 Markdown' });
  fireEvent.click(toggle);
  expect(
    screen.getByRole('button', { description: '收起 Markdown 原文' }),
  ).toBe(toggle);
  const area = screen.getByLabelText('回答原文') as HTMLTextAreaElement;
  area.setSelectionRange(6, 14);
  click('保存选段');
  expect(save).toHaveBeenCalledWith('- **第一**', '1:0');
});
test('对照同项目相似笔记不替换正在编辑的草稿', async () => {
  const { mount } = setup();
  mount();
  click('新建笔记');
  edit('资料标题', '候选');
  edit('Markdown 正文', '内容');
  click('查找相似笔记');
  await screen.findByText(/可能重复/);
  expect(
    (screen.getByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
  ).toBe('内容');
  expect(screen.queryByText('选择合并此条')).toBeNull();
});
test('新选区尚未添加时发生换版也不能悄悄扩大范围', () => {
  const { props } = setup();
  const view = render(<Cite {...props} item={note} />);
  click('引用到对话');
  const area = screen.getByLabelText('选取正文范围') as HTMLTextAreaElement;
  area.focus();
  area.setSelectionRange(6, 12);
  fireEvent.select(area);
  view.rerender(
    <Cite {...props} item={{ ...note, version: 2, body: 'private' }} />,
  );
  expect(screen.getByText('添加引用').hasAttribute('disabled')).toBe(true);
});

test('本地草稿跨启动恢复，损坏记录和其他项目的内容不混入', () => {
  const {
    props: { projectId },
  } = setup();
  const draft = {
    kind: 'note' as const,
    operation: crypto.randomUUID(),
    body: '草稿正文',
    title: '标题',
  };
  createNotebook(projectId, 'note').update(draft);
  localStorage.setItem(`lure.draft.v1:${projectId}:note:broken`, '{');
  const recovered = createNotebook(projectId, 'note').store.getState();
  expect(recovered.warning).toBeTruthy();
  expect(recovered.drafts).toEqual([{ draft }]);
  expect(
    createNotebook(projectId, 'knowledge').store.getState().drafts,
  ).toEqual([]);
  expect(
    createNotebook(crypto.randomUUID(), 'note').store.getState().drafts,
  ).toEqual([]);
});
test('保存失败仍可另存，修改后的草稿使用新操作 ID', async () => {
  const { mount, run } = setup();
  mount();
  click('新建笔记');
  edit('资料标题', '本地');
  edit('Markdown 正文', '草稿');
  edit('标签', '项目');
  click('置顶');
  run.mockRejectedValueOnce(Error('conflict'));
  click('保存笔记');
  await screen.findByText(/保存失败/);
  click('转为新笔记');
  click('保存笔记');
  await screen.findByRole('heading', { name: note.title });
  const calls = run.mock.calls
    .map(([r]) => r.input)
    .filter((i) => i.action === 'save');
  expect(calls[1]?.operation).not.toEqual(calls[0]?.operation);
  expect(calls[1]).toMatchObject({ pinned: true, tags: '项目', body: '草稿' });
});
test('搜索失败可重试，标签筛选、翻页、权限和回收站分别请求', async () => {
  const { mount, run } = setup();
  const data = {
    items: [{ ...note, tags: '发布', pinned: true }],
    tags: ['发布'],
    total: 13,
    revision: 2,
  };
  run.mockRejectedValueOnce(Error()).mockResolvedValue(data);
  mount();
  await screen.findByText(/搜索失败/);
  click('刷新');
  await screen.findByText('下一页');
  expect(screen.queryByText(/搜索失败/)).toBeNull();
  click('下一页');
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ page: 1 }) }),
    ),
  );
  click('上一页');
  edit('按标签筛选', '发布');
  edit('搜索资料', '目录');
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          page: 0,
          query: '目录',
          tag: '发布',
          compact: true,
        }),
      }),
    ),
  );
  click('笔记设置');
  edit('Agent 访问项目笔记', 'read');
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ input: { action: 'access', mode: 'read' } }),
    ),
  );
  click('回收站');
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ page: 0, query: '', removed: true }),
      }),
    ),
  );
});
test('较早的来源跨页定位到对应助手回答', async () => {
  const { props } = setup();
  const { chat, projectId, close } = props;
  const source = { sessionId: crypto.randomUUID(), messageId: '2:0' };
  chat.patch(projectId, {
    sessionId: source.sessionId,
    snapshot: {
      messages: [],
      state: 'idle',
      truncated: true,
      olderEntryId: 10,
    },
  });
  const older = vi.fn().mockResolvedValue({
    messages: [{ role: 'assistant', id: '2:0', text: '原文' }],
    truncated: false,
  });
  chat.source.older = older;
  render(<SourceLink source={source} {...props} showNote={vi.fn()} />);
  click('核对来源');
  fireEvent.click(await screen.findByText('跳转来源会话'));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(older).toHaveBeenNthCalledWith(2, projectId, source.sessionId, 10);
  expect(chat.store.getState().threads[projectId]?.sourceMessage).toBe(
    source.messageId,
  );
});
test('历史预览标明 Agent 会话和正文差异，恢复操作绑定当前版本', async () => {
  const { props, run } = setup();
  const mutate = vi.fn(),
    agentSession = crypto.randomUUID();
  vi.stubGlobal('confirm', () => true);
  run.mockResolvedValue({
    items: [{ ...note, author: 'agent', agentSession, body: '旧行' }],
    total: 2,
  });
  render(
    <Revisions
      projectId={props.projectId}
      item={{ ...note, version: 2, body: '新行' }}
      mutate={mutate}
      busy={false}
    />,
  );
  click('修改历史');
  fireEvent.click(await screen.findByText(/v1 · Agent/));
  expect(screen.getByText(/Agent 会话/).textContent).toContain(agentSession);
  expect(document.querySelector('del')?.textContent).toBe('旧行');
  expect(document.querySelector('ins')?.textContent).toBe('新行');
  click('恢复此版');
  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({ from: 1, version: 2, action: 'restore' }),
  );
});
// jsdom 不支持原生 popoverTarget，模拟打开和关闭后的 toggle 事件。
function openReferences(trigger: HTMLElement) {
  fireEvent.click(trigger);
  const box = screen.getByLabelText('引用资料');
  const toggle = (newState: string) =>
    fireEvent(box, Object.assign(new Event('toggle'), { newState }));
  box.style.display = 'block';
  box.hidePopover = () => toggle('closed');
  toggle('open');
  return within(box);
}
test('在输入框核对、更新和移除选段不会打断笔记编辑或覆盖消息草稿', async () => {
  const { props, run } = setup();
  const { chat, projectId } = props;
  const thread = () => chat.store.getState().threads[projectId];
  chat.patch(projectId, {
    draft: '部署',
    references: [excerpt({ ...note, body: 'first\nsecond\nprivate' }, 6, 12)],
  });
  const workspace = (visible: boolean) => (
    <LibraryWorkspace {...props} visible={visible} show={vi.fn()} title="项目">
      <ReferenceChips {...props} />
    </LibraryWorkspace>
  );
  const view = render(workspace(true));
  click('新建笔记');
  edit('资料标题', '保留我');
  view.rerender(workspace(false));
  run.mockResolvedValue({
    items: [{ ...note, version: 2, body: 'pre second post' }],
    total: 1,
  });
  const picker = openReferences(screen.getByTitle('查看项目笔记：目录项'));
  expect(picker.getByText(/second/).textContent).not.toContain('private');
  click('核对最新版');
  await picker.findByText(/版本已变更/);
  expect(thread()?.references?.[0]?.version).toBe(1);
  click('更新引用');
  expect(thread()?.references).toMatchObject([
    { body: 'second', offset: 4, version: 2 },
  ]);
  fireEvent.click(screen.getByLabelText('移除引用：目录项'));
  expect(thread()).toMatchObject({ draft: '部署', references: [] });
  view.rerender(workspace(true));
  expect((screen.getByLabelText('资料标题') as HTMLInputElement).value).toBe(
    '保留我',
  );
});

test('引用选择器按来源搜索和分页，摘要须重新读取全文，超出预算可以改选片段', async () => {
  const { props, run } = setup();
  const { chat, projectId } = props;
  const item = {
    ...note,
    kind: 'knowledge' as const,
    applicability: '测试环境',
  };
  run.mockImplementation(async ({ input }) =>
    input.action === 'read'
      ? { items: [{ ...item, body: '正文'.repeat(4100) }], total: 1 }
      : { items: [{ ...item, body: '搜索摘要' }], total: 13 },
  );
  render(
    <LibraryContext.Provider value={{ open: vi.fn() }}>
      <ReferenceChips {...props} />
    </LibraryContext.Provider>,
  );
  const picker = openReferences(screen.getByText('引用资料'));
  click('按消息推荐');
  expect(picker.getByText(/先在消息框描述任务/)).toBeTruthy();
  click('全局知识');
  edit('搜索资料', '正文');
  await picker.findByText('下一页');
  click('下一页');
  fireEvent.click(await picker.findByText('搜索摘要'));
  expect(run).toHaveBeenCalledWith({
    projectId,
    kind: 'knowledge',
    input: { action: 'search', compact: true, query: '正文', page: 1 },
  });
  const area = (await picker.findByLabelText(
    '选取正文范围',
  )) as HTMLTextAreaElement;
  expect(area.value).toHaveLength(8200);
  expect(picker.getByText('添加引用').hasAttribute('disabled')).toBe(true);
  area.focus();
  area.setSelectionRange(2, 4);
  fireEvent.select(area);
  click('添加引用');
  expect(chat.store.getState().threads[projectId]?.references).toMatchObject([
    { kind: 'knowledge', offset: 2, length: 8200, body: '正文' },
  ]);
});

test('只按停顿后的当前草稿匹配，迟到的结果、空白和超长消息不产生推荐', async () => {
  const { props, run } = setup();
  const { chat, projectId } = props;
  vi.useFakeTimers();
  const change = (draft: string) => act(() => chat.patch(projectId, { draft }));
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(501);
    });
  let resolve!: (page: LibraryPage) => void;
  run.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  render(
    <LibraryContext.Provider value={{ open: vi.fn() }}>
      <ReferenceChips {...props} />
    </LibraryContext.Provider>,
  );
  change('旧');
  change('旧问题');
  await tick();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith({
    projectId,
    kind: 'knowledge',
    input: { action: 'recommend', query: '旧问题' },
  });
  change('新问题');
  await act(async () => resolve({ items: [note], total: 1 }));
  expect(screen.queryByText(/条相关知识/)).toBeNull();
  await tick();
  expect(screen.getByText(/查看 1 条相关知识/)).toBeTruthy();
  change(' ');
  await tick();
  change('a'.repeat(2001));
  await tick();
  expect(run).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/条相关知识/)).toBeNull();
  expect(chat.store.getState().threads[projectId]?.references).toBeUndefined();
});
test('目录选中笔记可导出、提炼、核对相似知识和审核发布', async () => {
  const { mount, run } = setup();
  vi.stubGlobal('confirm', () => true);
  run.mockImplementation(async ({ input }) =>
    input.action === 'publish'
      ? { items: [{ ...note, kind: 'knowledge', title: '共享' }], total: 1 }
      : { items: [note], total: 1 },
  );
  mount();
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('更多操作'));
  click('导出 Markdown');
  await screen.findByText('已导出 Markdown');
  click('提炼为全局知识');
  edit('知识摘要', '摘要');
  edit('适用条件', '用于测试');
  await screen.findByText(/可能重复/);
  click('选择合并此条');
  click('取消合并');
  click('审核并确认发布');
  await screen.findByRole('heading', { name: '共享' });
  click('项目笔记');
  click('返回列表');
  expect(screen.queryByRole('heading', { name: '共享' })).toBeNull();
});

test('取消删除保留笔记，回收后可恢复或明确永久删除', async () => {
  const { mount, run } = setup();
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  let item = note;
  run.mockImplementation(async ({ input }) => {
    if (input.action === 'purge') return { items: [], total: 0 };
    if (input.action === 'remove' || input.action === 'restore')
      item = {
        ...item,
        version: item.version + 1,
        removed: input.action === 'remove',
      };
    return { items: [item], total: 1 };
  });
  mount();
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('更多操作'));
  click('删除');
  expect(item.removed).toBe(false);
  click('删除');
  await screen.findByText(/从目录选择/);
  click('回收站');
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('恢复笔记'));
  await screen.findByText('编辑');
  expect(item.version).toBe(3);
  click('删除');
  await screen.findByText(/从目录选择/);
  click('回收站');
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('更多操作'));
  click('永久删除');
  await screen.findByText(/从目录选择/);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      input: { action: 'purge', id: note.id, version: 4 },
    }),
  );
});
test('引用记录区分已入队和对话提交，折叠后重试失败的读取', async () => {
  const { props, run } = setup();
  const sessionId = crypto.randomUUID();
  run.mockRejectedValueOnce(Error()).mockResolvedValue({
    items: [],
    total: 2,
    citations: [true, false].map((queued) => ({
      queued,
      created: 1,
      version: 1,
      offset: 6,
      size: 6,
      sessionId,
    })),
  });
  render(
    <Revisions
      action="citations"
      projectId={props.projectId}
      item={note}
      mutate={vi.fn()}
      busy={false}
    />,
  );
  click('引用记录');
  await screen.findByText('历史读取失败');
  click('引用记录');
  await waitFor(() =>
    expect(
      screen.getByText('引用记录').parentElement?.hasAttribute('open'),
    ).toBe(false),
  );
  click('引用记录');
  await screen.findByText(/入队 · v1/);
  expect(screen.getByText(/对话提交 · v1/).textContent).toContain('第 7–12 位');
});
test('核对笔记来源先显示不可用，恢复后可打开新版本', async () => {
  const { props, run } = setup();
  const showNote = vi.fn();
  run.mockResolvedValueOnce({ items: [{ ...note, removed: true }], total: 1 });
  render(
    <SourceLink
      source={{ id: note.id, version: 2 }}
      {...props}
      showNote={showNote}
    />,
  );
  click('核对来源');
  await screen.findByText('来源不可用');
  click('核对来源');
  fireEvent.click(await screen.findByText(/当前 v1/));
  expect(showNote).toHaveBeenCalledWith(note);
});
test('冲突手动合并后以最新版本提交，编辑内容保持不变', async () => {
  const { mount, run, update } = setup();
  vi.stubGlobal('confirm', () => true);
  mount();
  fireEvent.click(await screen.findByText('目录项'));
  fireEvent.click(await screen.findByText('编辑'));
  update({ ...note, version: 3, body: '来自 Agent' });
  await screen.findByText(/版本冲突/);
  edit('Markdown 正文', '来自 Agent 和用户');
  click('已手动合并，基于最新版继续');
  click('保存笔记');
  await screen.findByText(/已保存/);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        action: 'save',
        base: { id: note.id, version: 3 },
        body: '来自 Agent 和用户',
      }),
    }),
  );
});
