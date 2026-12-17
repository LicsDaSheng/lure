// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { Timeline } from './Timeline';

afterEach(cleanup);

test('只对助手回复排版，保留表格、引用、任务列表及代码原文', () => {
  render(
    <Timeline
      messages={[
        { id: 'u', role: 'user', text: '**原文**' },
        {
          id: 'a',
          role: 'assistant',
          text: [
            '## 结果',
            '',
            '> **说明**',
            '',
            '- [x] 已完成',
            '',
            '| 文件 | 状态 |',
            '| --- | --- |',
            '| `a.ts` | 已修改 |',
            '',
            '```ts',
            'const a = "<div>";',
            '```',
          ].join('\n'),
        },
      ]}
    />,
  );
  expect(screen.getByText('**原文**')).toBeDefined();
  expect(screen.getByRole('heading', { name: '结果', level: 2 })).toBeDefined();
  expect(screen.getByText('说明').closest('blockquote strong')).not.toBeNull();
  expect(screen.getByRole('checkbox').hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('table').textContent).toContain('a.ts');
  expect(screen.getByText('ts')).toBeDefined();
  expect(
    screen.getByText('const a = "<div>";').closest('pre code'),
  ).not.toBeNull();
});

test('失败命令折叠时显示 exit 127 和错误摘要，展开后保留命令与原始输出', async () => {
  const command = './deploy.sh --dry-run';
  const reason = '/bin/bash: line 1: ./deploy.sh: No such file or directory';
  render(
    <Timeline
      messages={[
        {
          id: 'bash',
          role: 'tool',
          name: 'bash',
          path: command,
          status: 'failed',
          text: 'exit 127',
          durationMs: 240,
          description: reason,
          preview: `${reason}\n`,
        },
      ]}
    />,
  );
  const entry = screen.getByRole('article', { name: `执行 ${command}` });
  expect(entry.dataset.status).toBe('failed');
  const summary = screen.getByText('exit 127').closest('summary');
  expect(summary?.textContent).toContain('exit 127 · 240ms');
  expect(summary?.textContent).toContain(reason);
  expect(entry.querySelector('details')?.open).toBe(false);
  summary?.click();
  expect(entry.querySelector('details')?.open).toBe(true);
  await screen.findByText('Terminal');
  expect(entry.querySelector('pre')?.textContent).toBe(
    `$ ${command}\n${reason}\n`,
  );
  expect(entry.textContent).not.toMatch(
    /失败：|Command exited|<harness>|\[error\]/,
  );
});

test('失败步骤聚合，超时原因显示在 Terminal 输出之外，无输出的命令仍可展开', async () => {
  const command = {
    id: 'timeout',
    role: 'tool',
    name: 'bash',
    status: 'failed',
  } as const;
  const reason = 'Command timed out after 30 seconds';
  render(
    <Timeline
      messages={[
        {
          ...command,
          path: 'sleep 60',
          text: 'timed out',
          preview: 'starting\n',
          description: reason,
          commandError: reason,
        },
        {
          ...command,
          id: 'quiet',
          path: 'exit 1',
          text: 'exit 1',
          preview: '',
          description: 'Command exited with code 1',
        },
      ]}
    />,
  );
  expect(screen.queryByText('timed out')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: /执行 2 条命令.*2 步.*2 失败/ }),
  );
  const timeout = screen.getByRole('article', { name: '执行 sleep 60' });
  fireEvent.click(screen.getByText('timed out'));
  await screen.findByText('Terminal');
  const output = timeout.querySelector('pre');
  expect(output?.textContent).toBe('$ sleep 60\nstarting\n');
  expect(output?.nextElementSibling?.textContent).toBe(reason);
  const quiet = screen.getByRole('article', { name: '执行 exit 1' });
  quiet.querySelector('summary')?.click();
  await screen.findByText('$ exit 1');
  expect(quiet.querySelector('pre')?.textContent).toBe('$ exit 1');
  expect(quiet.querySelector('pre')?.nextElementSibling).toBeNull();
});

test('相邻工具动态聚合，失败计数和累计耗时随终态更新，正文隔开步骤', async () => {
  const read = {
    role: 'tool',
    id: 'a',
    name: 'read',
    path: 'src/a.ts',
    offset: 5,
    limit: 10,
    status: 'success',
    text: '已读取',
    durationMs: 420,
  } as const;
  const bash = {
    role: 'tool',
    id: 'b',
    name: 'bash',
    path: 'rg example',
    status: 'running',
    text: '正在执行',
    preview: 'partial',
  } as const;
  const { rerender } = render(<Timeline messages={[read, bash]} />);
  const button = screen.getByRole('button', {
    name: /正在搜索 rg example.*1 进行中.*2 步/,
  });
  fireEvent.click(button);
  expect(screen.getByText('src/a.ts · 第 5–14 行')).toBeDefined();
  fireEvent.click(screen.getByText('正在搜索'));
  await screen.findByText('Terminal');
  rerender(
    <Timeline
      messages={[
        read,
        {
          ...bash,
          preview: 'done',
          status: 'failed',
          text: 'exit 1',
          durationMs: 80,
        },
        { id: 'text', role: 'assistant', text: '下一组' },
        { ...read, id: 'c' },
        { ...read, id: 'd' },
      ]}
    />,
  );
  expect(button.textContent).toMatch(
    /读取 1 个文件.*执行 1 条命令.*2 步.*1 失败.*累计 500ms/,
  );
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(
    screen.getByText('Terminal').closest('.tool-code')?.textContent,
  ).toContain('done');
  expect(screen.getByRole('button', { name: /读取 2 个文件/ })).toBeDefined();
});

test('流式 Markdown 不加载外部图片、不创建导航、不执行 HTML', () => {
  const { container } = render(
    <Timeline
      messages={[]}
      run={{
        id: 'run',
        text: '问题',
        sequence: 1,
        stopping: false,
        partial:
          '**生成中** [参考](https://example.org) ![图片](https://example.org/a.png) <b>纯文本</b>\n\n<script>bad()</script>',
      }}
    />,
  );
  expect(screen.getByText('生成中').tagName).toBe('STRONG');
  expect(container.textContent).toContain('参考');
  expect(container.textContent).toContain('纯文本');
  expect(container.querySelector('img,script,a,b')).toBeNull();
  expect(container.textContent).not.toContain('bad()');
});
