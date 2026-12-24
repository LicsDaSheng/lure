// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { ChatSnapshot } from '../../../shared/chat';
import type { Bridge } from '../../../shared/ipc';
import {
  maxSkills,
  type SkillInfo,
  type SkillRef,
} from '../../../shared/skills';
import { providerId, selectModel, setup } from './Conversation.test.setup';

const projectRef: SkillRef = {
  id: 'a'.repeat(64),
  name: 'review',
  source: 'project',
};
const userRef: SkillRef = {
  id: 'b'.repeat(64),
  name: 'user-test',
  source: 'user',
};
const project: SkillInfo = {
  ...projectRef,
  description: '中文代码审查',
  manual: true,
  path: '/private/review/SKILL.md',
};
const user: SkillInfo = {
  ...userRef,
  description: '生成测试',
  manual: false,
  path: '/home/me/user-test/SKILL.md',
};
const choice = { providerId, modelId: 'first', thinking: 'off' as const };
const snapshot: ChatSnapshot = {
  state: 'idle',
  messages: [],
  truncated: false,
  choice,
};
function listing(...skills: SkillInfo[]) {
  return { skillListing: { status: 'ready' as const, skills, skipped: [] } };
}
async function start() {
  const view = setup();
  const environment = vi.fn<Bridge['environment']>(async (request) =>
    request.action === 'skills'
      ? listing(project, user)
      : { entries: [{ path: 'src/示例 a.ts', directory: false }] },
  );
  window.lure.environment = environment;
  await screen.findByRole('button', { name: '切换项目：示例' });
  selectModel();
  const input = screen.getByLabelText('消息') as HTMLTextAreaElement;
  const type = (value: string) =>
    fireEvent.change(input, { target: { value } });
  const thread = () => view.chat.store.getState().threads[view.projectId];
  return { ...view, input, type, environment, thread };
}

test('同一个 @ 查询本地筛选名称与中文说明，支持手动 Skill、输入法、文件、预览和移除', async () => {
  const { environment, type, input, send, projectId, thread } = await start();
  expect(environment).not.toHaveBeenCalled();
  type('@');
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByRole('group', { name: '项目 Skill' });
  expect(screen.getByRole('group', { name: '用户 Skill' })).toBeTruthy();
  expect(environment).toHaveBeenCalledWith({ action: 'skills', projectId });
  type('@中');
  type('@中文');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  expect(screen.getByRole('option').textContent).toContain('仅手动');
  expect(
    environment.mock.calls.filter(([request]) => request.action === 'skills'),
  ).toHaveLength(1);
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  expect(input.value).toBe('@中文');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input.value).toBe('');
  expect(thread()?.skills).toEqual([project]);
  fireEvent.click(screen.getByLabelText('查看 Skill 说明：review · 项目'));
  expect(
    within(screen.getByRole('dialog', { name: /Skill 说明/ })).getByText(
      project.description,
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '关闭面板' }));
  type('读 @');
  await screen.findByRole('option', { name: /user-test/ });
  expect(screen.queryByRole('option', { name: /review/ })).toBeNull();
  type('读 @USER');
  fireEvent.keyDown(input, { key: 'Tab' });
  expect(input.value).toBe('读 ');
  expect(thread()?.skills).toEqual([project, user]);
  type('读 @示例');
  fireEvent.click(await screen.findByRole('option', { name: 'src/示例 a.ts' }));
  expect(input.value).toBe('读 @"src/示例 a.ts" ');
  fireEvent.click(screen.getByLabelText('移除 Skill：review'));
  expect(thread()?.skills).toEqual([user]);
  expect(send).not.toHaveBeenCalled();
});

test('同一会话的文件先到时保留键盘焦点，方向键可在文件和 Skill 之间循环', async () => {
  const { chat, projectId, type, input, environment, send, thread } =
    await start();
  const sessionId = crypto.randomUUID();
  await act(() => chat.selectSession(projectId, sessionId));
  let finish!: () => void;
  environment.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(listing(project, user));
    }),
  );
  type('@');
  expect(environment).toHaveBeenCalledWith({
    action: 'skills',
    projectId,
    sessionId,
  });
  const file = await screen.findByRole('option', { name: 'src/示例 a.ts' });
  await act(async () => finish());
  expect(file.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { selected: true }).textContent).toContain(
    project.name,
  );
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(thread()?.skills).toEqual([user]);
  expect(send).not.toHaveBeenCalled();
});

test('只选 Skill 可发送、补充或排队；各入口和活动消息只保留身份，排队回执不清除新选项', async () => {
  const { chat, send, queue, input, type, thread } = await start();
  send.mockReturnValue(new Promise(() => {}));
  type('@review');
  fireEvent.click(await screen.findByRole('option', { name: /review/ }));
  fireEvent.keyDown(input, { key: 'Enter' });
  const request = send.mock.calls[0]?.[0];
  expect(request?.text).toBe('');
  expect(request?.skills).toStrictEqual([projectRef]);
  expect(thread()?.model.run?.skills).toStrictEqual([projectRef]);
  expect(chat.store.getState().sessions[0]?.title).toBe('@review');
  expect(screen.queryByLabelText('已选 Skill')).toBeNull();
  queue.mockRejectedValueOnce(Error('skill'));
  type('@USER');
  await screen.findByRole('option', { name: /user-test/ });
  fireEvent.keyDown(input, { key: 'Enter', altKey: true });
  expect(queue).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText(/Skill 已变更或失效/);
  expect(queue.mock.calls[0]?.[0].operation).toStrictEqual({
    mode: 'steer',
    text: '',
    skills: [userRef],
  });
  expect(thread()?.skills).toEqual([user]);
  let finish!: () => void;
  queue.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.keyDown(input, { key: 'Enter', altKey: true });
  expect(queue.mock.calls[1]?.[0].operation).toStrictEqual({
    mode: 'followUp',
    text: '',
    skills: [userRef],
  });
  type('新要求 @review');
  fireEvent.click(await screen.findByRole('option', { name: /review/ }));
  await act(async () => finish());
  expect(thread()?.skills).toEqual([project]);
  expect(input.value).toBe('新要求 ');
});

test('后台发送时 Skill 失效，在原会话恢复文件、笔记、图片和完整选择，不影响另一会话草稿', async () => {
  const { chat, projectId, send, input, type, thread } = await start();
  const note = {
    id: crypto.randomUUID(),
    kind: 'note' as const,
    title: '笔记',
    version: 1,
    body: '内容',
    length: 2,
    offset: 0,
    applicability: '',
  };
  const image = { mimeType: 'image/png' as const, data: btoa('png') };
  const text = '读 @"src/a.ts" ';
  act(() =>
    chat.patch(projectId, {
      draft: text,
      references: [note],
      attachments: [{ id: 'png', image }],
      skills: [project, user],
    }),
  );
  let fail!: () => void;
  send.mockReturnValue(
    new Promise((_, reject) => {
      fail = () => reject(Error('skill'));
    }),
  );
  fireEvent.keyDown(input, { key: 'Enter' });
  const request = send.mock.calls[0]?.[0];
  expect(request?.skills).toStrictEqual([projectRef, userRef]);
  expect(request).toMatchObject({ text, references: [note], images: [image] });
  const sessionId = request?.runId ?? '';
  const other = crypto.randomUUID();
  await act(() => chat.selectSession(projectId, other));
  expect(screen.queryByLabelText('已选 Skill')).toBeNull();
  type('另一会话 @review');
  fireEvent.click(await screen.findByRole('option', { name: /review/ }));
  await act(async () => fail());
  expect(thread()?.skills).toEqual([project]);
  expect(screen.queryByRole('alert')).toBeNull();
  await act(() => chat.selectSession(projectId, sessionId));
  expect(input.value).toBe(text);
  expect(screen.getByRole('alert').textContent).toMatch(/Skill.*重新选择/);
  expect(thread()).toMatchObject({
    skills: [project, user],
    references: [note],
    attachments: [{ image }],
  });
  await act(() => chat.selectSession(projectId, other));
  expect(input.value).toBe('另一会话 ');
  expect(thread()?.skills).toEqual([project]);
  expect(send).toHaveBeenCalledOnce();
});

test('已有会话的 Skill 失效保留分页历史，迟到的失败不覆盖新选的 Skill 草稿', async () => {
  const { chat, projectId, send, thread } = await start();
  const sessionId = crypto.randomUUID();
  const history: ChatSnapshot = {
    ...snapshot,
    sessionId,
    messages: [{ id: '2', role: 'user', text: '已加载的历史' }],
    truncated: true,
    olderEntryId: 1,
  };
  act(() =>
    chat.patch(projectId, { sessionId, snapshot: history, skills: [project] }),
  );
  send.mockRejectedValueOnce(Error('skill'));
  await act(() => chat.send(projectId, choice));
  expect(thread()?.snapshot).toEqual(history);
  expect(thread()?.skills).toEqual([project]);
  send.mockRejectedValueOnce(Error('skill_budget'));
  await act(() => chat.send(projectId, choice));
  expect(thread()?.error).toContain('64 KiB');
  expect(thread()?.snapshot).toEqual(history);
  expect(thread()?.skills).toEqual([project]);
  send.mockRejectedValueOnce(Error('skill'));
  await act(async () => {
    const pending = chat.send(projectId, choice);
    chat.compose(projectId, { skills: [user] });
    await pending;
  });
  expect(thread()?.skills).toEqual([user]);
  expect(thread()?.snapshot).toEqual(history);
});

test('新工作树就绪前不回退；切换工作区后忽略迟到的列表和上个目录的已选项', async () => {
  const { projectId, chat, type, environment, thread } = await start();
  act(() => chat.patch(projectId, { workspace: { kind: 'new' } }));
  type('@');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(environment).not.toHaveBeenCalled();
  let finish!: () => void;
  environment.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(listing({ ...project, name: '过期' }));
    }),
  );
  const id = crypto.randomUUID();
  act(() => chat.patch(projectId, { workspace: { kind: 'existing', id } }));
  expect(environment).toHaveBeenCalledWith({
    action: 'skills',
    projectId,
    workspaceId: id,
  });
  act(() => chat.patch(projectId, { workspace: undefined }));
  await screen.findByRole('option', { name: /review/ });
  await act(async () => finish());
  expect(screen.queryByText('过期')).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /review/ }));
  expect(thread()?.skills).toEqual([project]);
  act(() => chat.patch(projectId, { workspace: { kind: 'new' } }));
  expect(screen.queryByLabelText('已选 Skill')).toBeNull();
});

test('达到上限或目录加载失败时不误发，Esc 退出可发送原文，正文中的 @ 不当成 Skill', async () => {
  const { projectId, chat, type, input, environment, send } = await start();
  const selected = Array.from({ length: maxSkills }, (_, index) => ({
    ...project,
    id: String(index).repeat(64),
    name: `技能${index}`,
  }));
  act(() => chat.patch(projectId, { skills: selected }));
  type('@review');
  await screen.findByText(/最多选择 4 个 Skill/);
  expect(screen.queryByRole('option', { name: /review/ })).toBeNull();
  type('');
  act(() => chat.patch(projectId, { skills: [] }));
  environment.mockImplementation(async (request) =>
    request.action === 'skills'
      ? { skillListing: { status: 'failed', reason: '不可用' } }
      : { entries: [] },
  );
  const text = 'test@example.com @review 内容 @review';
  type(text);
  await screen.findByText(/Skill 加载失败/);
  await screen.findByText(/没有匹配的文件/);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Escape' });
  send.mockReturnValue(new Promise(() => {}));
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(send.mock.calls[0]?.[0].text).toBe(text);
  expect(send.mock.calls[0]?.[0]).not.toHaveProperty('skills');
});

test('继续执行与子代理目标不携带、不消费主对话 Skill 草稿', async () => {
  const { projectId, chat, send, thread } = await start();
  const sessionId = crypto.randomUUID();
  act(() =>
    chat.patch(projectId, {
      sessionId,
      skills: [project],
      agentDrafts: { 2: '子代理指令' },
      snapshot: { ...snapshot, sessionId, state: 'failed', continueId: '42' },
    }),
  );
  send.mockResolvedValue({ ...snapshot, sessionId });
  await act(() => chat.send(projectId, choice, { continueId: '42' }));
  send.mockRejectedValueOnce(Error('offline'));
  await act(() => chat.send(projectId, choice, { target: 2 }));
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).not.toHaveProperty('skills');
  expect(send.mock.calls[1]?.[0]).not.toHaveProperty('skills');
  expect(thread()?.skills).toEqual([project]);
  expect(thread()?.agentDrafts?.[2]).toBe('子代理指令');
});
