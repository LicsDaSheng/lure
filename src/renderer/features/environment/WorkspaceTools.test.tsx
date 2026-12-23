// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/ipc';
import type { Project, WorkspaceChoice } from '../../../shared/projects';
import { WorkspaceTools } from './WorkspaceTools';

const project = {
  id: crypto.randomUUID(),
  name: 'repo',
  path: '/home/project',
  machine: { id: crypto.randomUUID(), name: 'GPU' },
};
const sessionId = crypto.randomUUID();
function mount(
  run: Bridge['environment'],
  draft = '',
  workspace?: WorkspaceChoice,
  currentProject: Project = project,
) {
  vi.stubGlobal('lure', { environment: run });
  const change = vi.fn();
  const input = createRef<HTMLTextAreaElement>();
  render(
    <>
      <textarea ref={input} aria-label="草稿" />
      <WorkspaceTools
        input={input}
        project={currentProject}
        draft={draft}
        change={change}
        sessionId={workspace ? null : sessionId}
        workspace={workspace}
      />
    </>,
  );
  return change;
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('候选引用使用草稿选择的工作树，支持键盘选中、带空格的路径和输入法确认', async () => {
  const id = crypto.randomUUID();
  const run = vi.fn<Bridge['environment']>(async () => ({
    entries: [
      { path: 'src/docs', directory: true },
      { path: 'src/a b.md', directory: false },
    ],
  }));
  const change = mount(run, '读 @src', { kind: 'existing', id });
  await screen.findByRole('option', { name: 'src/docs' });
  expect(run).toHaveBeenCalledWith({
    action: 'search',
    query: 'src',
    projectId: project.id,
    workspaceId: id,
  });
  const target = screen.getByLabelText('草稿');
  fireEvent.keyDown(target, { key: 'Enter', isComposing: true });
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: 'ArrowDown' });
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(false);
  expect(change).toHaveBeenCalledWith('读 @"src/a b.md" ');
  fireEvent.keyDown(target, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
});
it('本机项目保留工作区终端，不显示端口转发或 MCP 入口', () => {
  mount(vi.fn(), '', undefined, { ...project, machine: undefined });
  expect(screen.getByRole('button', { name: '工作区终端' })).toBeDefined();
  expect(screen.queryByRole('button', { name: /端口转发|MCP/ })).toBeNull();
});
it('远程项目显示终端和端口转发图标按钮，不提供 MCP 或独立文件入口', () => {
  mount(vi.fn());
  expect(screen.queryByRole('button', { name: /工作区文件|MCP/ })).toBeNull();
  expect(screen.getByRole('button', { name: '工作区终端' })).toBeDefined();
  const button = screen.getByRole('button', { name: '端口转发' });
  expect(button.textContent).toBe('');
  expect(button.querySelector('svg')).not.toBeNull();
});
it('工作树尚未创建时不显示文件候选，也不能打开主目录终端', () => {
  const run = vi.fn();
  mount(run, '@abc', { kind: 'new' });
  expect(screen.queryByRole('listbox')).toBeNull();
  click('工作区终端');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
it('会话内点击 @ 候选仅搜索文件并插入相对路径', async () => {
  const run = vi.fn<Bridge['environment']>(async () => ({
    entries: [{ path: 'docs/demo.md', directory: false }],
  }));
  const change = mount(run, '看看 @demo');
  fireEvent.click(await screen.findByRole('option', { name: 'docs/demo.md' }));
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith({
    action: 'search',
    query: 'demo',
    sessionId,
    projectId: project.id,
  });
  expect(change).toHaveBeenCalledWith('看看 @"docs/demo.md" ');
});
it('远程面板只按当前会话读取、创建和停止端口转发，不请求 MCP 配置', async () => {
  const scope = { projectId: project.id, sessionId };
  const handle = crypto.randomUUID();
  const run = vi
    .fn<Bridge['environment']>()
    .mockResolvedValueOnce({ forwards: [] })
    .mockResolvedValueOnce({ forwards: [{ handle, local: 33445, port: 3000 }] })
    .mockResolvedValueOnce({ forwards: [] });
  mount(run);
  click('端口转发');
  expect(screen.queryByText(/MCP/)).toBeNull();
  fireEvent.change(screen.getByLabelText('远程回环端口'), {
    target: { value: '3000' },
  });
  click('转发到本机');
  await screen.findByText(/127.0.0.1:33445/);
  click('停止转发');
  await waitFor(() => expect(screen.queryByText(/127.0.0.1:33445/)).toBeNull());
  expect(run.mock.calls).toEqual([
    [{ ...scope, action: 'forwards' }],
    [{ ...scope, action: 'forward', port: 3000 }],
    [{ ...scope, action: 'stopForward', handle }],
  ]);
});

it('等待候选时回车不应误发消息，按 Escape 后恢复正常提交', () => {
  const change = mount(vi.fn(), '看 @ts');
  const target = screen.getByLabelText('草稿');
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(false);
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: 'Escape' });
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(true);
});

it('仅输入 @ 也会搜索，部分结果为空时重试一次', async () => {
  const run = vi
    .fn<Bridge['environment']>()
    .mockResolvedValueOnce({ entries: [], partial: true })
    .mockResolvedValueOnce({
      entries: [{ path: 'data/out.md', directory: false }],
    });
  const change = mount(run, '@');
  fireEvent.click(await screen.findByRole('option', { name: 'data/out.md' }));
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith({
    action: 'search',
    query: '',
    projectId: project.id,
    sessionId,
  });
  expect(change).toHaveBeenCalledWith('@"data/out.md" ');
});

it('读取端口列表失败时提示错误', async () => {
  mount(vi.fn<Bridge['environment']>().mockRejectedValueOnce(Error()));
  click('端口转发');
  await screen.findByText(/端口读取失败/);
});

it('创建转发失败时提示错误，仍能关闭面板', async () => {
  const run = vi
    .fn<Bridge['environment']>()
    .mockResolvedValueOnce({ forwards: [] })
    .mockRejectedValueOnce(Error());
  mount(run);
  click('端口转发');
  fireEvent.change(screen.getByLabelText('远程回环端口'), {
    target: { value: '3000' },
  });
  click('转发到本机');
  await screen.findByText(/无法操作转发端口/);
  click('关闭面板');
  expect(screen.queryByRole('dialog')).toBeNull();
});
