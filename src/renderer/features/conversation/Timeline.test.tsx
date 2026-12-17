// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import type { ActiveRun, ChatSnapshot } from '../../../shared/chat';
import type { TranscriptDetail } from '../../../shared/ipc';
import { ConversationModel } from './conversation-model';
import { Timeline as ModelTimeline } from './Timeline';

function Timeline({
  messages,
  run,
  detail,
}: {
  messages: ChatSnapshot['messages'];
  run?: ActiveRun;
  detail?: TranscriptDetail;
}) {
  const [model] = useState(() => new ConversationModel());
  useLayoutEffect(() => model.update(messages, run), [messages, model, run]);
  return <ModelTimeline model={model} detail={detail} />;
}

afterEach(cleanup);

const readStep = {
  id: 'read',
  role: 'tool',
  name: 'read',
  path: 'a.ts',
  status: 'success',
  text: '已读取',
} as const;
const thought = { id: 'thought', role: 'thought', text: '核对文件' } as const;
const note = { id: 'note', role: 'assistant', text: '**准备修改**' } as const;
const answer = { id: 'answer', role: 'assistant', text: '已完成' } as const;

test('默认一档只保留最终回答，每轮一条摘要，展开按原顺序查看所有步骤', () => {
  render(
    <Timeline
      messages={[
        thought,
        readStep,
        note,
        { ...readStep, id: 'again', status: 'failed' },
        answer,
        { id: 'user', role: 'user', text: '下一问' },
        { ...note, id: 'next', text: '没有最终回答' },
        { ...readStep, id: 'unconfirmed', status: 'unconfirmed' },
      ]}
    />,
  );
  expect(screen.getAllByLabelText('助手回复')).toHaveLength(1);
  expect(screen.getByText('已完成')).toBeDefined();
  expect(screen.queryByText('准备修改')).toBeNull();
  expect(screen.queryByText('核对文件')).toBeNull();
  expect(screen.queryByText('没有最终回答')).toBeNull();
  expect(screen.getByRole('button', { name: /2 步.*1 未确认/ })).toBeDefined();
  fireEvent.click(
    screen.getByRole('button', { name: /读取 2 个文件.*4 步.*1 失败/ }),
  );
  expect(screen.getByRole('list', { name: '执行步骤' }).textContent).toMatch(
    /核对文件.*a.ts.*准备修改.*a.ts/,
  );
  expect(screen.getByText('准备修改').tagName).toBe('STRONG');
});

test('一档流式正文不提前当作最终回答，提交后替换进度且不重复步骤', () => {
  const run = {
    id: 'run',
    text: '问题',
    sequence: 1,
    stopping: false,
    partial: '',
  };
  const { rerender } = render(<Timeline messages={[]} run={run} />);
  rerender(<Timeline messages={[]} run={{ ...run, partial: '准备修改' }} />);
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('正在生成…');
  expect(
    status.querySelector('.chat-generating-icon[aria-hidden="true"]'),
  ).not.toBeNull();
  expect(screen.queryByText('准备修改')).toBeNull();
  rerender(
    <Timeline
      messages={[]}
      run={{
        ...run,
        records: [note, readStep],
        thought: { ...thought, streaming: true },
      }}
    />,
  );
  const activity = screen.getByRole('button', { name: /正在思考.*3 步/ });
  expect(activity.querySelector('.chat-thought-icon')).not.toBeNull();
  fireEvent.click(activity);
  expect(screen.getByText('核对文件')).toBeDefined();
  rerender(
    <Timeline
      messages={[]}
      run={{ ...run, records: [note, readStep, thought], partial: '已完' }}
    />,
  );
  expect(
    screen.getByRole('button', { name: /正在生成.*3 步/, expanded: true }),
  ).toBeDefined();
  expect(activity.querySelector('.chat-generating-icon')).not.toBeNull();
  expect(screen.queryByText('已完')).toBeNull();
  rerender(<Timeline messages={[note, readStep, thought, answer]} />);
  expect(screen.getByText('已完成')).toBeDefined();
  expect(screen.getAllByText('核对文件')).toHaveLength(1);
  expect(screen.queryByText(/正在生成/)).toBeNull();
  expect(activity.querySelector('.chat-generating-icon')).toBeNull();
});

test('二档按正文分组，三档单列折叠的思考，四档展开思考并逐项展示工具', () => {
  const messages = [
    thought,
    readStep,
    note,
    { ...readStep, id: 'b' },
    { ...readStep, id: 'c' },
    answer,
  ];
  const { rerender } = render(<Timeline messages={messages} detail={2} />);
  expect(screen.getByText('准备修改')).toBeDefined();
  expect(
    screen.getByRole('button', { name: /读取 1 个文件.*2 步/ }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: /读取 2 个文件.*2 步/ }),
  ).toBeDefined();
  expect(screen.queryByLabelText('模型思考')).toBeNull();
  rerender(<Timeline messages={messages} detail={3} />);
  expect(
    screen.getByRole('button', { name: '思考过程', expanded: false }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: /读取 1 个文件.*1 步/ }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: /读取 2 个文件.*2 步/ }),
  ).toBeDefined();
  rerender(<Timeline messages={messages} detail={4} />);
  expect(screen.getByText('核对文件')).toBeDefined();
  expect(screen.getAllByLabelText('读取 a.ts')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: /步/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '思考过程' }));
  expect(screen.queryByText('核对文件')).toBeNull();
});

test('摘要内的思考展开后渲染 Markdown，不加载图片或创建可导航链接', () => {
  render(
    <Timeline
      messages={[
        {
          ...thought,
          text: '- 核对 `a.ts`\n- [参考](https://example.org) ![图](https://example.org/a.png)',
        },
        readStep,
        answer,
      ]}
    />,
  );
  expect(screen.queryByLabelText('模型思考')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /读取 1 个文件.*2 步/ }));
  const content = screen.getByLabelText('模型思考');
  expect(content.querySelector('h4 .chat-thought-icon')).not.toBeNull();
  expect(content.querySelector('li code')?.textContent).toBe('a.ts');
  expect(content.textContent).toContain('参考');
  expect(content.querySelector('img, a')).toBeNull();
});

test('用户消息保留原文，助手回复排版表格、引用、任务列表及代码', () => {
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
      detail={4}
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
  const { rerender } = render(<Timeline detail={2} messages={[read, bash]} />);
  const button = screen.getByRole('button', {
    name: /正在搜索 rg example.*1 进行中.*2 步/,
  });
  fireEvent.click(button);
  expect(screen.getByText('src/a.ts · 第 5–14 行')).toBeDefined();
  fireEvent.click(screen.getByText('正在搜索'));
  await screen.findByText('Terminal');
  rerender(
    <Timeline
      detail={2}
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

test('历史思考独立折叠，没有流式计时时不显示耗时', () => {
  render(
    <Timeline
      detail={3}
      messages={[
        { id: 'thought:1', role: 'thought', text: '先读取文件' },
        {
          id: 'tool',
          role: 'tool',
          name: 'read',
          path: 'src/a.ts',
          status: 'success',
          text: '已读取',
        },
        { id: 'thought:2', role: 'thought', text: '整理结论' },
        { id: 'result', role: 'assistant', text: '结论' },
      ]}
    />,
  );
  const buttons = screen.getAllByRole('button', {
    name: '思考过程',
    expanded: false,
  });
  expect(buttons).toHaveLength(2);
  const second = buttons[1];
  if (!second) throw Error('缺少第二条思考');
  expect(second.querySelector('.chat-thought-icon')).not.toBeNull();
  fireEvent.click(second);
  expect(screen.queryByText('先读取文件')).toBeNull();
  expect(screen.getByText('整理结论')).toBeDefined();
  expect(screen.getByText('结论')).toBeDefined();
});

test('流式 Markdown 不加载外部图片、不创建导航、不执行 HTML', () => {
  const { container } = render(
    <Timeline
      detail={2}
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
