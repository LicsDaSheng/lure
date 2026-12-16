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
