// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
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

test('失败命令折叠时显示 exit 127 和错误摘要，展开后保留命令与原始输出', () => {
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
  expect(screen.getByText('Terminal')).toBeDefined();
  expect(entry.querySelector('pre')?.textContent).toBe(
    `$ ${command}\n${reason}\n`,
  );
  expect(entry.textContent).not.toMatch(
    /失败：|Command exited|<harness>|\[error\]/,
  );
});

test('超时原因显示在 Terminal 输出之外，无输出的命令仍可展开', () => {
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
  const timeout = screen.getByRole('article', { name: '执行 sleep 60' });
  timeout.querySelector('summary')?.click();
  const output = timeout.querySelector('pre');
  expect(output?.textContent).toBe('$ sleep 60\nstarting\n');
  expect(output?.nextElementSibling?.textContent).toBe(reason);
  const quiet = screen.getByRole('article', { name: '执行 exit 1' });
  quiet.querySelector('summary')?.click();
  expect(quiet.querySelector('pre')?.textContent).toBe('$ exit 1');
  expect(quiet.querySelector('pre')?.nextElementSibling).toBeNull();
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
