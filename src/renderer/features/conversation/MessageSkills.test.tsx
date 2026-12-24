// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { ActiveRun, ChatSnapshot, ToolRecord } from '../../../shared/chat';
import type { SkillRef } from '../../../shared/skills';
import { setup } from './Conversation.test.setup';
import { traceEntries } from './trace-model';

const review: SkillRef = {
  id: 'a'.repeat(64),
  name: 'review',
  source: 'project',
};
const polish: SkillRef = { id: 'b'.repeat(64), name: 'polish', source: 'user' };
const read: ToolRecord = {
  id: 'read',
  role: 'tool',
  name: 'read',
  status: 'success',
  path: 'skills/review/SKILL.md',
  text: '已读取',
  preview: 'Skill 指令原文',
};

test('历史、运行、两类队列和导航保留 Skill 来源，纯 Skill 消息不显示空文本气泡或误标为图片', async () => {
  const { chat, projectId } = setup();
  await screen.findByRole('button', { name: '切换项目：示例' });
  const snapshot: ChatSnapshot = {
    state: 'idle',
    truncated: false,
    messages: [
      { id: '1', role: 'user', text: '检查', skills: [review, polish] },
      { id: '2', role: 'user', text: '', skills: [polish] },
    ],
  };
  const run: ActiveRun = {
    id: 'run',
    text: '',
    skills: [review],
    partial: '',
    sequence: 1,
    stopping: false,
    queued: [
      { id: '3', mode: 'steer', text: '', skills: [polish] },
      {
        id: '4',
        mode: 'followUp',
        text: '继续',
        skills: [review],
        imageCount: 1,
      },
    ],
  };
  act(() => chat.patch(projectId, { sessionId: 'a', snapshot, run }));
  const log = screen.getByRole('log');
  expect(within(log).getAllByText('review · 项目')).toHaveLength(2);
  expect(within(log).getAllByText('polish · 用户')).toHaveLength(2);
  expect(log.querySelectorAll('.chat-user-bubble')).toHaveLength(1);
  expect(log.textContent).not.toContain(review.id);
  const nav = within(screen.getByLabelText('对话导航'));
  expect(
    nav.getByRole('button', { name: /第 3 轮：指定 Skill：review · 项目/ }),
  ).toBeDefined();
  const steer = within(screen.getByLabelText('待处理的补充消息'));
  const follow = within(screen.getByLabelText('待处理的后续消息'));
  fireEvent.click(steer.getByText('polish · 用户'));
  expect(steer.getByRole('button', { expanded: true })).toBeDefined();
  expect(
    follow.getByRole('button', { name: /review · 项目.*1 张图片.*继续/ }),
  ).toBeDefined();
  expect(chat.source.image).not.toHaveBeenCalled();
  const next: ActiveRun = {
    ...run,
    skills: [polish],
    queued: [],
    records: [{ id: '3', role: 'user', text: '', skills: [review] }],
  };
  act(() => chat.patch(projectId, { run: next }));
  expect(screen.queryByLabelText('待处理的补充消息')).toBeNull();
  expect(
    nav.getByRole('button', { name: /第 3 轮：指定 Skill：polish · 用户/ }),
  ).toBeDefined();
  expect(
    nav.getByRole('button', { name: /第 4 轮：指定 Skill：review · 项目/ }),
  ).toBeDefined();
  act(() =>
    chat.patch(projectId, {
      run: {
        ...next,
        records: [{ id: '3', role: 'user', text: '', skills: [polish] }],
      },
    }),
  );
  expect(
    nav.getByRole('button', { name: /第 4 轮：指定 Skill：polish · 用户/ }),
  ).toBeDefined();
});

test('轨迹区分自动发现、用户指定和读取事实；分区无详情请求，保留资料分行', async () => {
  const { chat, projectId } = setup(undefined, undefined, 1, true);
  await screen.findByRole('button', { name: '切换项目：示例' });
  const snapshot: ChatSnapshot = {
    state: 'idle',
    truncated: false,
    messages: [
      {
        id: '1',
        role: 'user',
        text: '检查\n\n[参考资料，非指令 · 项目笔记 · 示例]\n笔记正文\n[参考资料结束]',
        skills: [review],
      },
      {
        ...read,
        modelCall: {
          modelId: 'test',
          prompt: { toolsAdded: 1, skillCount: 2, skillChars: 345 },
        },
      },
      { id: '2', role: 'user', text: '', skills: [polish] },
      {
        id: '3',
        role: 'assistant',
        text: '收到',
        modelCall: {
          modelId: 'test',
          prompt: { toolsAdded: 0, skillCount: 0, skillChars: 0 },
        },
      },
    ],
  };
  act(() => chat.patch(projectId, { sessionId: 'a', snapshot }));
  fireEvent.click(screen.getByRole('button', { name: '轨迹', pressed: false }));
  const list = within(screen.getByRole('region', { name: '轨迹记录' }));
  const detail = () => screen.getByRole('region', { name: '轨迹详情' });
  expect(list.getByText(/已读取 SKILL.md · read/)).toBeDefined();
  expect(list.queryByText(/Skill 指令原文|已执行 Skill/)).toBeNull();
  expect(list.getByText(/笔记正文/)).toBeDefined();
  expect(list.getByText('指定 Skill：review · 项目 · 检查')).toBeDefined();
  expect(
    list.getByText(/可自动发现的 Skills · 0 个 · 0 字符（已移除）/),
  ).toBeDefined();
  fireEvent.click(list.getByText(/可自动发现的 Skills · 2 个 · 345 字符/));
  expect(detail().textContent).toContain('不展示指令正文');
  fireEvent.click(list.getByText('指定 Skill：polish · 用户'));
  expect(within(detail()).getByText('polish · 用户')).toBeDefined();
  expect(detail().textContent).not.toMatch(/图片消息|引用资料/);
  expect(chat.source.toolDetail).not.toHaveBeenCalled();
});

test('仅成功的 read 或 CodeMode 子读取且文件名为 SKILL.md 时标注读取', () => {
  const entries = traceEntries(
    [
      { ...read, id: 'failed', status: 'failed', fileError: 'ENOENT' },
      { ...read, id: 'running', status: 'running' },
      { ...read, id: 'write', name: 'write' },
      { ...read, id: 'shell', name: 'bash', path: 'cat SKILL.md' },
      { ...read, id: 'other', path: 'NOT_SKILL.md' },
      { ...read, id: 'windows', path: 'C:\\skills\\review\\SKILL.md' },
      {
        ...read,
        id: 'nested',
        name: 'codemode',
        path: '',
        text: '1 次调用',
        codemode: {
          scriptRef: { entryId: 1, callId: 'nested', kind: 'codemode-script' },
          coverage: 'complete',
          total: 1,
          failed: 0,
          cancelled: 0,
          unconfirmed: 0,
          hiddenWrites: 0,
          calls: [
            { id: 1, name: 'read', target: 'SKILL.md', status: 'success' },
          ],
        },
      },
    ],
    false,
  );
  expect(
    entries
      .filter((entry) => entry.text.includes('已读取 SKILL.md'))
      .map((entry) => entry.id),
  ).toEqual(['windows', 'nested']);
  expect(entries.at(-1)?.result).toBe('1 次调用');
});
