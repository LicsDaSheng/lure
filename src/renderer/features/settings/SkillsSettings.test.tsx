// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { EnvironmentResult } from '../../../shared/environment';
import type { Bridge } from '../../../shared/ipc';
import type { SkillPolicy } from '../../../shared/skills';
import { type SkillContext, SkillsSettings } from './SkillsSettings';

const local = { id: crypto.randomUUID(), name: 'demo', path: '/demo' };
const remote = {
  ...local,
  id: crypto.randomUUID(),
  machine: { id: crypto.randomUUID(), name: 'gpu-box' },
};
const tree = {
  kind: 'worktree' as const,
  id: crypto.randomUUID(),
  path: '/demo-fix',
  branch: 'fix',
};
const sessionId = crypto.randomUUID();
const defaults: SkillPolicy = { user: true, project: false, roam: false };
const policy = (
  overrides: Partial<SkillPolicy> = {},
  global = defaults,
): EnvironmentResult => ({
  skillSettings: { global, overrides, effective: { ...global, ...overrides } },
});
const listing = (name = 'check'): EnvironmentResult => ({
  skillListing: {
    status: 'ready',
    skills: [
      {
        id: '1',
        name,
        description: '检查构建',
        source: 'project',
        manual: true,
        path: '/demo/.lure/skills/check/SKILL.md',
      },
      {
        id: '2',
        name: 'review',
        description: '代码审查',
        source: 'user',
        manual: false,
        path: '/home/user/.lure/skills/review/SKILL.md',
      },
    ],
    skipped: [
      {
        path: '/home/user/.agents/skills/check/SKILL.md',
        source: 'user',
        reason: '同名技能已存在',
      },
    ],
  },
});

function mount(
  run: Bridge['environment'],
  context: Partial<SkillContext> = {},
) {
  const workspaces = vi.fn<Bridge['projects']['workspaces']>(async () => ({
    branches: [],
    worktrees: [tree],
  }));
  vi.stubGlobal('lure', {
    environment: run,
    projects: { list: async () => [local, remote], workspaces },
  });
  render(<SkillsSettings current={() => ({})} {...context} />);
  return workspaces;
}
const select = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), {
    target: { value },
  });
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('全局开关按服务默认值显示，仅写布尔值，关闭用户技能后禁用漫游', async () => {
  const run = vi.fn<Bridge['environment']>(async (request) => {
    if (request.action !== 'skillSettings')
      return { skillListing: { status: 'ready', skills: [], skipped: [] } };
    if (request.patch?.user === false)
      return policy({}, { ...defaults, user: false });
    if (request.patch?.project) throw Error();
    return policy();
  });
  const workspaces = mount(run);
  await screen.findByText('暂无可用技能');
  expect(run).toHaveBeenCalledWith({ action: 'skills' });
  expect(workspaces).not.toHaveBeenCalled();
  const control = (name: string) => screen.getByRole('switch', { name });
  expect(control('用户技能').getAttribute('aria-checked')).toBe('true');
  const description = screen.getByText('~/.agents/skills', {
    exact: false,
  }).textContent;
  for (const entry of [
    'Claude Code（~/.claude/skills）',
    'Codex（~/.codex/skills）',
    'DeepSeek Harness（~/.dsh/skills）',
    'Hermes（~/.hermes/skills）',
  ]) {
    expect(description).toContain(entry);
  }
  expect(control('项目技能').getAttribute('aria-checked')).toBe('false');
  expect(control('兼容 Pi Roam 目录').getAttribute('aria-checked')).toBe(
    'false',
  );
  fireEvent.click(control('用户技能'));
  await waitFor(() =>
    expect(control('用户技能').getAttribute('aria-checked')).toBe('false'),
  );
  expect(run).toHaveBeenCalledWith({
    action: 'skillSettings',
    patch: { user: false },
  });
  expect(control('兼容 Pi Roam 目录').hasAttribute('disabled')).toBe(true);
  expect(run).toHaveBeenCalledWith({ action: 'skills', refresh: true });
  fireEvent.click(control('项目技能'));
  await screen.findByText(/技能设置保存失败/);
  expect(control('项目技能').getAttribute('aria-checked')).toBe('false');
});

it('项目独立覆盖或清除各项；信任说明始终可见，保存后自动重新发现', async () => {
  const run = vi.fn<Bridge['environment']>(async (request) => {
    if (request.action !== 'skillSettings') return listing();
    if (request.patch?.project === true) return policy({ project: true });
    if (request.patch?.user === false) return policy({ user: false });
    return policy();
  });
  mount(run, { selectedProject: local.id });
  await screen.findByText(/仅在信任的项目中开启/);
  screen.getByText(
    /名称、描述和路径.*直接发送正文.*普通文件工具.*按最新设置校验/,
  );
  const set = async (
    label: string,
    key: keyof SkillPolicy,
    value: boolean | null,
  ) => {
    select(label, value === null ? 'inherit' : String(value));
    expect(run).toHaveBeenCalledWith({
      action: 'skillSettings',
      projectId: local.id,
      patch: { [key]: value },
    });
    await waitFor(() =>
      expect(screen.getByLabelText(label).hasAttribute('disabled')).toBe(false),
    );
  };
  await set('项目技能', 'project', true);
  expect(run).toHaveBeenCalledWith({
    action: 'skills',
    projectId: local.id,
    refresh: true,
  });
  screen.getByDisplayValue('开启');
  await set('项目技能', 'project', null);
  expect((screen.getByLabelText('项目技能') as HTMLSelectElement).value).toBe(
    'inherit',
  );
  await set('用户技能', 'user', false);
  const roam = within(screen.getByLabelText('兼容 Pi Roam 目录'));
  expect(
    roam.getByRole('option', { name: '开启' }).hasAttribute('disabled'),
  ).toBe(true);
});

it('SSH 会话与工作树互斥，切换忽略过期清单；搜索和略过详情不会触发额外读取', async () => {
  let resolve!: (result: EnvironmentResult) => void;
  const run = vi.fn<Bridge['environment']>(async (request) => {
    if (request.action === 'skillSettings') return policy({ project: true });
    if (request.action === 'openSkills') return {};
    if (request.action === 'skills' && request.sessionId)
      return new Promise((done) => {
        resolve = done;
      });
    return listing();
  });
  const workspaces = mount(run, {
    selectedProject: remote.id,
    current: () => ({ sessionId }),
  });
  await screen.findByText('正在加载技能…');
  screen.getByText(/SSH · gpu-box.*仅使用 SSH 目标机/);
  expect(run).toHaveBeenCalledWith({
    action: 'skills',
    projectId: remote.id,
    sessionId,
  });
  expect(workspaces).toHaveBeenCalledWith(remote.id);
  await screen.findByRole('option', { name: /fix/ });
  select('工作区', tree.id);
  await screen.findByText('仅手动');
  expect(run).toHaveBeenCalledWith({
    action: 'skills',
    projectId: remote.id,
    workspaceId: tree.id,
  });
  await act(async () => resolve(listing('过期结果')));
  expect(screen.queryByText('过期结果')).toBeNull();
  screen.getByText('/demo/.lure/skills/check/SKILL.md');
  screen.getByText('项目');
  screen.getByText('用户');
  fireEvent.click(screen.getByText('已略过 1 项'));
  screen.getByText(/同名技能已存在/);
  screen.getByText('/home/user/.agents/skills/check/SKILL.md');
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索技能' }), {
    target: { value: '代码审查' },
  });
  expect(screen.queryByText('check')).toBeNull();
  screen.getByText('review');
  expect(run).toHaveBeenCalledTimes(3);
  click('打开本机 ~/.lure/skills');
  await waitFor(() =>
    expect(run).toHaveBeenLastCalledWith({ action: 'openSkills' }),
  );
});

it('跨项目切换不混用设置、工作树和会话，刷新可恢复读取失败', async () => {
  let resolve!: (result: EnvironmentResult) => void;
  const run = vi.fn<Bridge['environment']>(async (request) => {
    if (request.action === 'skillSettings') {
      if (request.projectId === local.id)
        return new Promise((done) => {
          resolve = done;
        });
      return policy();
    }
    if (request.action === 'openSkills') throw Error();
    if (request.action === 'skills' && request.refresh) return listing();
    return { skillListing: { status: 'failed', reason: 'SSH 已断开' } };
  });
  mount(run, { selectedProject: local.id, current: () => ({ sessionId }) });
  await screen.findByText('正在读取技能设置…');
  select('技能设置范围', remote.id);
  await screen.findByText(/SSH 已断开/);
  expect(run).toHaveBeenCalledWith({ action: 'skills', projectId: remote.id });
  await act(async () => resolve(policy({ project: true })));
  expect((screen.getByLabelText('项目技能') as HTMLSelectElement).value).toBe(
    'inherit',
  );
  click('刷新');
  await screen.findByText('check');
  expect(run).toHaveBeenLastCalledWith({
    action: 'skills',
    projectId: remote.id,
    refresh: true,
  });
  click('打开本机 ~/.lure/skills');
  await screen.findByText(/无法打开本机技能目录/);
});

it('草稿尚未创建的 Worktree 不会回退为项目目录，显式选择后才读取', async () => {
  const run = vi.fn<Bridge['environment']>(async ({ action }) =>
    action === 'skillSettings' ? policy() : listing(),
  );
  mount(run, {
    selectedProject: local.id,
    current: () => ({ sessionId: null, workspace: { kind: 'new' } }),
  });
  await screen.findByText(/首次发送消息后才会创建 Worktree/);
  expect(run).toHaveBeenCalledTimes(1);
  select('工作区', '');
  await screen.findByText('check');
  expect(run).toHaveBeenLastCalledWith({
    action: 'skills',
    projectId: local.id,
  });
});

it('草稿选中已有 Worktree 时按所选工作树预览；设置可重试且失败不使用假默认值', async () => {
  const run = vi
    .fn<Bridge['environment']>(async ({ action }) =>
      action === 'skillSettings' ? policy() : listing(),
    )
    .mockResolvedValueOnce({});
  mount(run, {
    selectedProject: remote.id,
    current: () => ({
      sessionId: null,
      workspace: { kind: 'existing', id: tree.id },
    }),
  });
  await screen.findByText('无法读取技能设置。');
  expect(run).toHaveBeenCalledTimes(1);
  click('重试');
  await screen.findByText('check');
  expect(run).toHaveBeenLastCalledWith({
    action: 'skills',
    projectId: remote.id,
    workspaceId: tree.id,
  });
});
