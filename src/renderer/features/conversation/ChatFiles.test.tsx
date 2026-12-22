// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { FileBridge } from '../../../shared/files';
import { localReference } from '../environment/file-reference';
import { selectModel, setup } from './Conversation.test.setup';

const button = (name: string) => screen.getByRole('button', { name });
const attach = () => fireEvent.click(button('添加文件'));
const picker = () => screen.getByLabelText('选择本机文件') as HTMLInputElement;
const pick = (...files: File[]) =>
  fireEvent.change(picker(), { target: { files } });
const png = new File(['png'], 'image.png', { type: 'image/png' });
const doc = new File(['不要自动发送这段正文'], '说明 文档.md', {
  type: 'text/markdown',
});

async function start(remote = false) {
  const view = setup(
    undefined,
    undefined,
    4,
    true,
    remote ? { id: crypto.randomUUID(), name: 'GPU' } : undefined,
  );
  await screen.findByRole('button', {
    name: remote ? '切换项目：示例 · GPU' : '切换项目：示例',
  });
  selectModel();
  const input = screen.getByLabelText('消息') as HTMLTextAreaElement;
  const pathForFile = vi.fn<FileBridge['pathForFile']>(
    (file) => `/demo/${file.name}`,
  );
  window.lure.files.pathForFile = pathForFile;
  view.send.mockReturnValue(new Promise(() => {}));
  return { ...view, input, pathForFile };
}

test('多选在光标处插入带转义的路径，图文混选只读取图片，消息不含文件正文', async () => {
  const { input, pathForFile, send } = await start();
  const other = new File(['secret'], 'a"b.txt');
  pathForFile
    .mockReturnValueOnce('/demo/说明 文档.md')
    .mockReturnValueOnce('/demo-2/a"b.txt');
  fireEvent.change(input, { target: { value: '请对比这些文件' } });
  input.setSelectionRange(3, 3);
  attach();
  expect(picker().multiple).toBe(true);
  pick(doc, png, other);
  const prefix = '请对比 @"说明 文档.md" @"/demo-2/a\\"b.txt" ';
  const text = `${prefix}这些文件`;
  await screen.findByAltText('图片 1');
  await waitFor(() => expect(input.selectionStart).toBe(prefix.length));
  expect(input.value).toBe(text);
  expect(document.activeElement).toBe(input);
  expect(pathForFile.mock.calls.map(([file]) => file)).toEqual([doc, other]);
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      text,
      images: [{ mimeType: 'image/png', data: btoa('png') }],
    }),
  );
  expect(input.value).toBe('');
});

test('取消、缺失系统路径、超过消息或图片限制均保留原草稿，不创建部分附件', async () => {
  const { input, pathForFile, send } = await start();
  fireEvent.change(input, { target: { value: '保留草稿' } });
  attach();
  pick();
  expect(pathForFile).not.toHaveBeenCalled();
  pathForFile.mockReturnValueOnce('');
  pick(png, doc);
  expect(screen.getByRole('alert').textContent).toContain('无法获取文件路径');
  pick(doc, png, png, png, png, png);
  expect(screen.getByRole('alert').textContent).toContain('最多添加 4 张');
  expect(input.value).toBe('保留草稿');
  const long = '长'.repeat(64000);
  fireEvent.change(input, { target: { value: long } });
  pick(doc, png);
  expect(screen.getByRole('alert').textContent).toContain('消息过长');
  expect(input.value).toBe(long);
  expect(screen.queryByLabelText('移除图片 1')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

test('只发路径也能发送、补充和加入后续队列；单独添加图片仍需视觉模型', async () => {
  const { input, send, queue } = await start();
  selectModel('second');
  pick(png);
  await screen.findByAltText('图片 1');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('alert').textContent).toContain('不支持图片');
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(button('移除图片 1'));
  pick(doc);
  const text = '@"说明 文档.md" ';
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send.mock.calls[0]?.[0].text).toBe(text);
  expect(send.mock.calls[0]?.[0].images).toBeUndefined();
  for (const mode of ['steer', 'followUp']) {
    pick(doc);
    fireEvent.keyDown(input, { key: 'Enter', altKey: mode === 'followUp' });
    expect(queue).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: { mode, text } }),
    );
    await waitFor(() => expect(input.value).toBe(''));
  }
});

test('新工作树就绪前不可选，复用工作树按其根目录插入；迟到的选择不能落入其他对话', async () => {
  const { chat, projectId, input, pathForFile } = await start();
  act(() => chat.patch(projectId, { workspace: { kind: 'new' } }));
  expect(button('添加文件').hasAttribute('disabled')).toBe(true);
  const id = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  act(() => {
    chat.store.setState({
      sessions: [
        {
          id: sessionId,
          projectId,
          title: '另一个对话',
          workspaceId: id,
          worktreePath: '/tree',
        },
      ],
    });
    chat.patch(projectId, { workspace: { kind: 'existing', id } });
  });
  pathForFile.mockReturnValue('/tree/src/test.ts');
  pick(doc);
  expect(input.value).toBe('@"src/test.ts" ');
  const stale = picker();
  await act(async () => chat.selectSession(projectId, sessionId));
  fireEvent.change(stale, { target: { files: [doc] } });
  expect(input.value).toBe('');
  expect(pathForFile).toHaveBeenCalledOnce();
});

test('SSH 对话浏览目录、跨查询多选，只插入远端相对路径；取消不改草稿', async () => {
  const { projectId, input, pathForFile, send } = await start(true);
  expect(screen.queryByLabelText('选择本机文件')).toBeNull();
  const list = vi.fn<FileBridge['list']>(async (_, path) => ({
    entries: [
      path
        ? { path: 'src/demo.ts', directory: false }
        : { path: 'src', directory: true },
    ],
    truncated: false,
  }));
  const search = vi.fn<FileBridge['search']>().mockResolvedValue({
    entries: [{ path: 'img/pic.png', directory: false }],
    truncated: false,
  });
  const read = vi.fn<FileBridge['read']>();
  Object.assign(window.lure.files, { list, search, read });
  fireEvent.change(input, { target: { value: '检查' } });
  attach();
  fireEvent.click(button('关闭面板'));
  expect(input.value).toBe('检查');
  attach();
  const panel = within(
    screen.getByRole('dialog', { name: '选择远程文件 · GPU' }),
  );
  fireEvent.click(await panel.findByRole('button', { name: 'src' }));
  fireEvent.click(await panel.findByRole('button', { name: 'src/demo.ts' }));
  const scope = { projectId, workspaceId: projectId };
  expect(list).toHaveBeenLastCalledWith(scope, 'src');
  fireEvent.change(panel.getByRole('searchbox'), { target: { value: 'pic' } });
  fireEvent.click(await panel.findByRole('button', { name: 'img/pic.png' }));
  expect(search).toHaveBeenCalledWith(scope, 'pic');
  fireEvent.click(button('添加引用（2）'));
  expect(input.value).toBe('检查 @"src/demo.ts" @"img/pic.png" ');
  expect(send).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(pathForFile).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('移除图片 1')).toBeNull();
});

test('本机引用识别 Windows 工作树和根目录，不混淆同名前缀或 POSIX 文件名', () => {
  expect(localReference('C:\\project\\a\\b.ts', 'C:\\project\\')).toBe(
    'a/b.ts',
  );
  expect(localReference('C:\\project2\\a', 'C:\\project')).toBe(
    'C:\\project2\\a',
  );
  expect(localReference('/a\\b', '/')).toBe('a\\b');
});
