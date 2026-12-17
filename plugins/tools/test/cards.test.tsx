// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Blocks } from 'lucide-react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ToolRecord } from '../../../src/shared/chat';
import type { LoadToolDetail } from '../contract';
import { registerToolCard, ToolCard, ToolResult } from '../web';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const edit: ToolRecord = {
  role: 'tool',
  name: 'edit',
  id: '1:edit',
  path: 'app.ts',
  status: 'running',
  text: '正在修改',
  changes: {
    source: 'proposed',
    code: '@@\n-a\n+b',
    additions: 1,
    deletions: 1,
  },
};

test('展开时区分计划、失败和实际修改，按文件语言分别高亮两侧，代码始终是文本', async () => {
  const { container, rerender } = render(<ToolCard message={edit} />);
  expect(container.querySelector('pre')).toBeNull();
  fireEvent.click(screen.getByText('正在修改'));
  await screen.findByText('计划变更');
  expect(
    container.querySelector('.diff-line[data-diff=remove]')?.textContent,
  ).toBe('-a');
  rerender(
    <ToolCard
      message={{
        ...edit,
        status: 'failed',
        text: '工具调用失败',
        editError: '无法匹配',
      }}
    />,
  );
  expect(screen.getByText('尝试的变更（执行失败）')).toBeDefined();
  expect(screen.getByText('无法匹配')).toBeDefined();
  rerender(
    <ToolCard
      message={{
        ...edit,
        status: 'success',
        text: '已修改',
        changes: {
          source: 'applied',
          code: '    ...\n  9 old\n-10 /*\n+10 const v = "<img>";',
          additions: 1,
          deletions: 1,
        },
      }}
    />,
  );
  expect(screen.getByText('实际变更')).toBeDefined();
  await waitFor(() =>
    expect(
      container.querySelector('.diff-line[data-diff=add] .hljs-keyword')
        ?.textContent,
    ).toBe('const'),
  );
  expect(container.querySelector('img')).toBeNull();
  expect(
    container.querySelector('.diff-line[data-diff=add]')?.textContent,
  ).toBe('+10 const v = "<img>";');
  expect(
    container.querySelector('.diff-line[data-diff=same]')?.textContent,
  ).toBe('  9 old');
});

test('默认只绘制 12 行，按需续读和重试，收起后仍复制完整差异', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const code = Array.from({ length: 14 }, (_, i) => `+${i + 1} test`).join(
    '\n',
  );
  const more = { entryId: 7, callId: 'edit' };
  const load = vi
    .fn<LoadToolDetail>()
    .mockRejectedValueOnce(Error('retry'))
    .mockResolvedValue({ code: '\n+15 last', truncated: false });
  const { container } = render(
    <ToolCard
      message={{
        ...edit,
        status: 'success',
        text: '已修改',
        changes: { source: 'applied', code, more, additions: 15, deletions: 0 },
      }}
      load={load}
    />,
  );
  fireEvent.click(screen.getByText('已修改'));
  await screen.findByText('复制已加载内容');
  expect(container.querySelectorAll('.diff-line')).toHaveLength(12);
  fireEvent.click(screen.getByText('展开已加载的 14 行'));
  expect(container.querySelectorAll('.diff-line')).toHaveLength(14);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/加载更多/));
  fireEvent.click(await screen.findByText(/加载失败/));
  await screen.findByText('复制');
  expect(load).toHaveBeenCalledWith({ ref: more, offset: code.length });
  expect(container.querySelectorAll('.diff-line')).toHaveLength(15);
  fireEvent.click(screen.getByText('收起至前 12 行'));
  fireEvent.click(screen.getByText('复制'));
  await screen.findByText('已复制');
  expect(writeText).toHaveBeenCalledWith(`${code}\n+15 last`);
});

test('写入按需加载，可重试，按文件类型高亮，折叠不丢原文', async () => {
  const detailRef = { entryId: 2, callId: 'write', kind: 'write' as const };
  const code = Array.from(
    { length: 14 },
    (_, i) => `const value${i} = ${i};`,
  ).join('\n');
  const load = vi
    .fn<LoadToolDetail>()
    .mockRejectedValueOnce(Error('私密错误'))
    .mockResolvedValue({ code, truncated: false });
  const { container } = render(
    <ToolCard
      load={load}
      message={{
        ...edit,
        name: 'write',
        text: '已写入',
        changes: undefined,
        status: 'success',
        detailRef,
      }}
    />,
  );
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('已写入'));
  fireEvent.click(await screen.findByText('加载失败，点击重试'));
  await screen.findByText('写入内容');
  expect(load).toHaveBeenLastCalledWith({ ref: detailRef, offset: 0 });
  expect(container.textContent).not.toContain('私密错误');
  await waitFor(() =>
    expect(container.querySelector('.hljs-keyword')?.textContent).toBe('const'),
  );
  expect(container.querySelector('pre')?.textContent).not.toContain('value13');
  fireEvent.click(screen.getByText('展开全部 14 行'));
  expect(container.querySelector('pre')?.textContent).toBe(code);
});

test('图片只在打开读取步骤时加载，不引用本机路径', async () => {
  const detailRef = { entryId: 3, callId: 'image', kind: 'image' as const };
  const load = vi.fn<LoadToolDetail>().mockResolvedValue({
    code: '',
    truncated: false,
    image: { data: 'YQ==', mimeType: 'image/png' },
  });
  render(
    <ToolCard
      load={load}
      message={{
        ...edit,
        name: 'read',
        path: 'pictures/demo.png',
        text: '已读取',
        changes: undefined,
        status: 'success',
        detailRef,
      }}
    />,
  );
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('demo.png'));
  const image = await screen.findByRole('img');
  expect(image.getAttribute('src')).toBe('data:image/png;base64,YQ==');
  fireEvent.click(image);
  expect(image.closest('button')?.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByText('（空内容）')).toBeNull();
});

test('搜索命令保留提示符和末尾十行，可向前追加，完整输出路径仅展示', async () => {
  const detailRef = { entryId: 4, callId: 'bash', kind: 'bash' as const };
  const preview = Array.from({ length: 13 }, (_, i) => `line ${i}\n`).join('');
  const load = vi
    .fn<LoadToolDetail>()
    .mockResolvedValue({ code: 'first\n', truncated: false });
  const { container } = render(
    <ToolCard
      load={load}
      message={{
        ...edit,
        name: 'bash',
        path: 'rg example',
        text: '退出码 0',
        changes: undefined,
        status: 'success',
        detailRef,
        preview,
        outputLimited: true,
        fullOutputPath: '/tmp/log',
      }}
    />,
  );
  fireEvent.click(screen.getByText('搜索'));
  await screen.findByText('加载更早输出');
  expect(container.querySelector('pre')?.textContent).toBe(
    `$ rg example\n${preview.slice(preview.indexOf('line 3')).trimEnd()}`,
  );
  expect(screen.getByText('/tmp/log').closest('a')).toBeNull();
  fireEvent.click(screen.getByText('加载更早输出'));
  await waitFor(() =>
    expect(container.querySelector('pre')?.textContent).toBe(
      `$ rg example\nfirst\n${preview}`,
    ),
  );
  expect(load).toHaveBeenCalledWith({ ref: detailRef, offset: preview.length });
  expect(screen.getByText('复制已加载内容')).toBeDefined();
});

test('未知工具有通用输出，独立注册卡片可提供输入、详情和结果，失败不显示结果', async () => {
  const tool: ToolRecord = {
    ...edit,
    name: 'constructor',
    path: '',
    status: 'success',
    changes: undefined,
    text: '已完成',
    preview: '<script>原文</script>',
  };
  const first = render(<ToolCard message={tool} />);
  fireEvent.click(screen.getByText('constructor'));
  await screen.findByText('<script>原文</script>');
  expect(first.container.querySelector('script')).toBeNull();
  first.unmount();
  const release = registerToolCard(tool.name, {
    describe: () => ({ icon: Blocks, label: '插件标题' }),
    input: () => ({ code: '安全摘要' }),
    detail: () => <p>独立详情</p>,
    result: () => <p>独立结果</p>,
  });
  try {
    const view = render(
      <>
        <ToolCard message={tool} />
        <ToolResult message={tool} />
      </>,
    );
    fireEvent.click(screen.getByText('插件标题'));
    await screen.findByText('独立详情');
    expect(screen.getByText('安全摘要')).toBeDefined();
    expect(screen.getByText('独立结果')).toBeDefined();
    view.rerender(<ToolResult message={{ ...tool, status: 'failed' }} />);
    expect(screen.queryByText('独立结果')).toBeNull();
  } finally {
    release();
  }
});

test('旧记录或 write 没有差异时只显示摘要', () => {
  const { container } = render(
    <>
      <ToolCard
        message={{
          ...edit,
          changes: undefined,
          status: 'success',
          text: '已修改',
        }}
      />
      <ToolCard
        message={{
          ...edit,
          name: 'write',
          changes: undefined,
          status: 'success',
          text: '已写入',
        }}
      />
    </>,
  );
  expect(container.querySelector('details')).toBeNull();
});
