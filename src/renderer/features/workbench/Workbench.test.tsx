// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { FileBridge } from '../../../shared/files';
import { createChatStore } from '../conversation/store';
import { FileExplorer } from './FileExplorer';
import { FileViewer } from './FileViewer';
import { TabBar } from './TabBar';
import { createTabs, type FileTab } from './tabs';
import { useFiles } from './useFiles';
import { useWorkbenchTabs } from './useWorkbenchTabs';

const scope = { projectId: 'p', workspaceId: 'p' };
const entry = (path: string, directory = false) => ({ path, directory });
const button = (name: string) => screen.getByRole('button', { name });
function bridge() {
  const files = {
    list: vi.fn<FileBridge['list']>().mockImplementation(async (_, path) => ({
      entries: path
        ? [entry('src/one.ts')]
        : [
            entry('src', true),
            ...Array.from({ length: 1000 }, (_, i) => entry(`file${i}.md`)),
          ],
      truncated: false,
    })),
    read: vi.fn<FileBridge['read']>().mockResolvedValue({ text: '# 示例' }),
    search: vi
      .fn<FileBridge['search']>()
      .mockResolvedValue({ entries: [entry('src/one.ts')], truncated: true }),
    watch: vi.fn<FileBridge['watch']>().mockReturnValue(vi.fn()),
  };
  vi.stubGlobal('lure', {
    files,
    projects: {
      gitStatus: async () => ({ state: 'not-repository' }),
      workspaces: async () => ({
        worktrees: [{ id: 'tree', branch: 'dev', path: '/checkout' }],
      }),
    },
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320);
  return files;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('目录按需加载且虚拟化，键盘导航、预览、搜索与复制路径都指向当前工作树', async () => {
  const files = bridge();
  const open = vi.fn(),
    refresh = vi.fn();
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  const props = {
    scope: { ...scope, workspaceId: 'tree' },
    name: '项目',
    offline: false,
    revision: 0,
    open,
    refresh,
  };
  const view = render(<FileExplorer {...props} />);
  const folder = await screen.findByRole('button', { name: 'src' });
  expect(screen.getByText('dev')).toBeDefined();
  expect(screen.queryByText('file999.md')).toBeNull();
  expect(files.list).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(folder, { key: 'ArrowRight' });
  const row = await screen.findByRole('button', { name: 'src/one.ts' });
  fireEvent.keyDown(folder, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  expect(open).toHaveBeenCalledWith('src/one.ts');
  fireEvent.doubleClick(row);
  expect(open).toHaveBeenCalledWith('src/one.ts', true);
  fireEvent.contextMenu(row);
  fireEvent.click(button('复制路径'));
  await screen.findByText('已复制完整路径');
  expect(copy).toHaveBeenCalledWith('/checkout/src/one.ts');
  fireEvent.contextMenu(row);
  fireEvent.click(button('复制相对路径'));
  await screen.findByText('已复制相对路径');
  expect(copy).toHaveBeenCalledWith('src/one.ts');
  fireEvent.click(folder);
  expect(screen.queryByText('one.ts')).toBeNull();
  fireEvent.click(folder);
  expect(files.list).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'one' } });
  await screen.findByText('src/one.ts');
  expect(files.search).toHaveBeenCalledWith(props.scope, 'one');
  view.rerender(<FileExplorer {...props} current="src/one.ts" />);
  fireEvent.click(button('定位当前文件'));
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  expect(button('src/one.ts').getAttribute('data-active')).toBe('true');
  fireEvent.click(button('刷新文件'));
  expect(refresh).toHaveBeenCalledOnce();
});

test('引用路径只返回同一工作树的已打开对话，不覆盖已有草稿', () => {
  bridge();
  const project = { id: 'p', name: '项目', path: '/repo' };
  const chat = createChatStore();
  chat.patch('p', {
    sessionId: null,
    draft: '查看',
    workspace: { kind: 'existing', id: 'tree' },
  });
  const tabs = createTabs();
  tabs.chat('p', null);
  tabs.file('p', 'p', 'a b.md');
  const { result } = renderHook(() =>
    useWorkbenchTabs(project, chat, tabs, false),
  );
  expect(result.current.citeFile).toBeUndefined();
  act(() => tabs.file('p', 'tree', 'a b.md'));
  act(() => result.current.citeFile?.());
  expect(result.current.showChat).toBe(true);
  expect(chat.store.getState().threads.p?.draft).toBe('查看 @"a b.md" ');
  act(() => tabs.close('p', 'chat:blank'));
  expect(result.current.citeFile).toBeUndefined();
});

function Preview({ keep, cite }: { keep: () => void; cite?: () => void }) {
  const tab: FileTab = {
    id: 'md',
    kind: 'file',
    workspaceId: 'p',
    path: 'README.md',
    preview: true,
  };
  const [position] = useState(() => ({ expanded: new Map<string, boolean>() }));
  const api = useFiles('p', 'p', true);
  return api.scope ? (
    <FileViewer
      {...api}
      scope={api.scope}
      tab={tab}
      cite={cite}
      keep={keep}
      position={position}
    />
  ) : null;
}

test('远程预览被截断时提示范围，重新读取到完整内容后清除提示', async () => {
  const files = bridge();
  files.read.mockResolvedValueOnce({ text: '部分内容', partial: true });
  render(<Preview keep={vi.fn()} />);
  await screen.findByText('部分内容');
  expect(screen.getByText(/仅预览前 64 KiB/)).toBeDefined();
  fireEvent.click(button('重新读取文件'));
  await screen.findByRole('heading', { name: '示例' });
  expect(screen.queryByText(/仅预览前 64 KiB/)).toBeNull();
});

test('读取失败可刷新，失效请求不能覆盖新版本，收起最后一个文件视图释放监听', async () => {
  const files = bridge();
  const stop = vi.fn();
  let refresh = () => {};
  files.watch.mockImplementation((_, update) => {
    refresh = update;
    return stop;
  });
  let finish!: (data: { text: string }) => void;
  files.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const keep = vi.fn();
  const cite = vi.fn();
  const view = render(<Preview keep={keep} cite={cite} />);
  fireEvent.click(button('引用路径'));
  expect(cite).not.toHaveBeenCalled();
  act(() => refresh());
  await screen.findByRole('heading', { name: '示例' });
  await act(async () => finish({ text: '过期' }));
  expect(screen.queryByText('过期')).toBeNull();
  fireEvent.click(button('源码'));
  expect(screen.getByText('# 示例')).toBeDefined();
  fireEvent.click(button('保留'));
  expect(keep).toHaveBeenCalledOnce();
  fireEvent.click(button('引用路径'));
  expect(cite).toHaveBeenCalledOnce();
  files.read.mockRejectedValueOnce(Error('missing'));
  fireEvent.click(button('重新读取文件'));
  await screen.findByRole('alert');
  fireEvent.click(button('引用路径'));
  expect(cite).toHaveBeenCalledOnce();
  files.read.mockResolvedValueOnce({ reason: 'binary' });
  act(() => refresh());
  await screen.findByText(/二进制/);
  files.read.mockResolvedValueOnce({ reason: 'large' });
  act(() => refresh());
  await screen.findByText(/1 MiB/);
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

test('标签条支持方向键选择、快捷键移动、拖动排序和双击保留；关闭当前标签不删除会话', async () => {
  const tabs = createTabs();
  tabs.chat('p', 'one');
  tabs.file('p', 'p', 'index.ts');
  const actions = {
    activate: vi.fn(),
    move: vi.fn(),
    close: vi.fn(),
    keep: vi.fn(),
    create: vi.fn(),
    showTools: vi.fn(),
  };
  render(
    <TabBar
      {...actions}
      group={tabs.get('p')}
      sessions={[{ id: 'one', title: '查看代码', projectId: 'p' }]}
      running={['one']}
      unread={new Set(['one'])}
      busy={false}
    />,
  );
  const first = screen.getByRole('tab', { name: '查看代码' }),
    second = screen.getByRole('tab', { name: 'index.ts' });
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(second);
  expect(actions.activate).toHaveBeenCalledWith(tabs.get('p').items[1]);
  fireEvent.keyDown(second, { key: 'ArrowLeft', altKey: true });
  expect(actions.move).toHaveBeenCalledWith('file:p:index.ts', 'chat:one');
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(first, { dataTransfer });
  fireEvent.dragOver(second, { dataTransfer });
  fireEvent.drop(second, { dataTransfer });
  fireEvent.dragEnd(first);
  expect(actions.move).toHaveBeenLastCalledWith('chat:one', 'file:p:index.ts');
  fireEvent.doubleClick(second);
  expect(actions.keep).toHaveBeenCalledWith('file:p:index.ts');
  fireEvent.click(button('关闭标签：查看代码'));
  expect(actions.close).toHaveBeenCalledWith('chat:one');
  fireEvent.keyDown(window, { ctrlKey: true, key: 'w' });
  await waitFor(() =>
    expect(actions.close).toHaveBeenLastCalledWith('file:p:index.ts'),
  );
});
