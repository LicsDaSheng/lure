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
import type { WorkspaceChoice } from '../../../shared/projects';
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
) {
  vi.stubGlobal('lure', { environment: run });
  const change = vi.fn();
  const input = createRef<HTMLTextAreaElement>();
  render(
    <>
      <textarea ref={input} aria-label="草稿" />
      <WorkspaceTools
        input={input}
        project={project}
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
it('工作树尚未创建时不能查询或打开主目录', () => {
  const run = vi.fn();
  mount(run, '@abc', { kind: 'new' });
  click('工作区文件');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
it('会话浏览、预览与引用仅携带会话标识和相对路径', async () => {
  const run = vi.fn<Bridge['environment']>(async (r) => {
    if (r.action === 'browse')
      return {
        entries: r.path
          ? [{ path: 'docs/demo.md', directory: false }]
          : [{ path: 'docs', directory: true }],
      };
    if (r.action === 'preview') return { text: '文档预览', partial: true };
    throw Error();
  });
  const change = mount(run, '看看');
  click('工作区文件');
  fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
  fireEvent.click(await screen.findByRole('button', { name: 'demo.md' }));
  await screen.findByText('文档预览');
  expect(run).toHaveBeenLastCalledWith({
    action: 'preview',
    path: 'docs/demo.md',
    sessionId,
    projectId: project.id,
  });
  click('引用路径');
  expect(change).toHaveBeenCalledWith('看看 @"docs/demo.md" ');
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('取消 MCP 原生确认不误报已保存，原配置保持不变；端口转发按会话关闭', async () => {
  const handle = crypto.randomUUID();
  const run = vi.fn<Bridge['environment']>(async (r) => {
    switch (r.action) {
      case 'program':
        return { argv: ['old'] };
      case 'mcp':
        return { argv: ['old'], cancelled: true };
      case 'forward':
        return { forwards: [{ handle, local: 33445, port: r.port }] };
      default:
        return { forwards: [] };
    }
  });
  mount(run);
  click('MCP 与端口转发');
  const config = await screen.findByDisplayValue('["old"]');
  fireEvent.change(config, { target: { value: '["new"]' } });
  click('保存 MCP 配置');
  await screen.findByText(/未更改/);
  expect(screen.queryByText(/已保存/)).toBeNull();
  expect(screen.getByDisplayValue('["old"]')).toBe(config);
  fireEvent.change(screen.getByLabelText('远程回环端口'), {
    target: { value: '3000' },
  });
  click('转发到本机');
  await screen.findByText(/127.0.0.1:33445/);
  click('停止转发');
  await waitFor(() => expect(screen.queryByText(/127.0.0.1:33445/)).toBeNull());
  expect(run).toHaveBeenLastCalledWith({
    action: 'stopForward',
    sessionId,
    projectId: project.id,
    handle,
  });
});

it('等待候选时回车不应误发消息，按 Escape 后恢复正常提交', () => {
  const change = mount(vi.fn(), '看 @ts');
  const target = screen.getByLabelText('草稿');
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(false);
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: 'Escape' });
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(true);
});

it('预览失败不允许引用旧内容，查找匹配项后重新预览', async () => {
  const run = vi.fn<Bridge['environment']>(async (r) => {
    if (r.action === 'browse')
      return { entries: [{ path: '不可读', directory: false }] };
    if (r.action === 'search')
      return {
        entries: [{ path: 'data/out.md', directory: false }],
        partial: true,
      };
    if (r.action === 'preview' && r.path === 'data/out.md')
      return { text: '可读内容' };
    throw Error();
  });
  const change = mount(run);
  click('工作区文件');
  fireEvent.click(await screen.findByRole('button', { name: '不可读' }));
  await screen.findByRole('alert');
  click('引用路径');
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('查找项目文件'), {
    target: { value: 'out' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'data/out.md' }));
  await screen.findByText('可读内容');
  click('引用路径');
  expect(change).toHaveBeenCalledWith('@"data/out.md" ');
});

it('MCP 无效 JSON 不发送命令，保存后可停用，端口请求失败会提示', async () => {
  const run = vi.fn<Bridge['environment']>(async (r) => {
    if (r.action === 'mcp') return { argv: r.argv };
    if (r.action === 'forward') throw Error();
    return {};
  });
  mount(run);
  click('MCP 与端口转发');
  const input = screen.getByLabelText(/项目 MCP 服务/);
  const submit = (value: string) => {
    fireEvent.change(input, { target: { value } });
    click('保存 MCP 配置');
  };
  submit('node');
  await screen.findByText(/保存失败/);
  expect(run.mock.calls.some(([r]) => r.action === 'mcp')).toBe(false);
  submit('["node","index.js"]');
  await screen.findByText(/已保存/);
  expect(run).toHaveBeenLastCalledWith({
    action: 'mcp',
    projectId: project.id,
    argv: ['node', 'index.js'],
  });
  submit('');
  await screen.findByText(/MCP 已停用/);
  expect(run).toHaveBeenLastCalledWith({
    action: 'mcp',
    projectId: project.id,
    argv: null,
  });
  fireEvent.change(screen.getByLabelText('远程回环端口'), {
    target: { value: '3000' },
  });
  click('转发到本机');
  await screen.findByText(/无法操作转发端口/);
  click('关闭面板');
  expect(screen.queryByRole('dialog')).toBeNull();
});
