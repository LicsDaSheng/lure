import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects, Sessions } from '../../src/main/repositories';
import { FileService } from '../../src/main/services/files';
import {
  WorkspaceFailure,
  WorkspaceService,
} from '../../src/main/services/workspaces';
import { command } from '../../src/shared/ipc';
import { temp } from '../fixtures/temp';

const signal = new AbortController().signal;
function fixture() {
  const base = realpathSync(temp());
  const root = join(base, '.lure');
  const folder = join(base, '项目 甲');
  const path = join(folder, 'app');
  mkdirSync(path, { recursive: true });
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(base, 'no-config'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { cwd: folder, encoding: 'utf8' },
    ).trim();
  git('init', '-q', '-b', 'main');
  const projectId = crypto.randomUUID();
  let db = openApp(root);
  new Projects(db).add(projectId, path, 'app');
  const service = () =>
    new WorkspaceService(root, new Projects(db), new Sessions(db));
  return {
    root,
    folder,
    path,
    projectId,
    git,
    service,
    reopen: () => {
      db.close();
      db = openApp(root);
    },
    close: () => {
      db.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
afterEach(() => vi.unstubAllEnvs());

test('独立 checkout 使用已提交的基准分支，保留项目子目录；重开后可复用且不回退本地', async () => {
  const { root, folder, path, projectId, git, service, reopen, close } =
    fixture();
  try {
    const file = join(path, 'file');
    writeFileSync(file, 'base');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('branch', 'base');
    writeFileSync(file, 'head');
    git('commit', '-qam', 'head');
    writeFileSync(file, 'local only');
    const sessionId = crypto.randomUUID();
    const api = service();
    expect(await api.options(projectId)).toEqual({
      branches: ['base', 'main'],
      worktrees: [],
    });
    expect(existsSync(join(root, 'worktree'))).toBe(false);
    const workspace = await api.createSession(
      projectId,
      sessionId,
      'new',
      signal,
      { kind: 'new', base: 'base' },
    );
    expect(workspace.path.startsWith(join(root, 'worktree', '项目-甲-'))).toBe(
      true,
    );
    expect(workspace.path.endsWith(join(workspace.id, 'app'))).toBe(true);
    expect(workspace.id).not.toBe(sessionId);
    expect(workspace.branch).toMatch(/^lure\//);
    expect(readFileSync(join(workspace.path, 'file'), 'utf8')).toBe('base');
    expect(readFileSync(file, 'utf8')).toBe('local only');
    const files = new FileService(api, () => {});
    const read = (workspaceId: string) =>
      files.run({ action: 'read', projectId, workspaceId, path: 'file' });
    expect(await read(workspace.id)).toEqual({ text: 'base' });
    expect(await read(projectId)).toEqual({ text: 'local only' });
    expect(git('branch', '--show-current')).toBe('main');
    expect(await api.status(projectId, sessionId)).toMatchObject({
      workspace,
      branch: workspace.branch,
      changedFiles: 0,
    });
    const second = await api.createSession(
      projectId,
      crypto.randomUUID(),
      'second',
      signal,
      { kind: 'new' },
    );
    expect(readFileSync(join(second.path, 'file'), 'utf8')).toBe('head');
    expect(second.id).not.toBe(workspace.id);
    expect(await api.forAgents(projectId)).toEqual(
      [second, workspace].map(({ id, path }) => ({ id, path })),
    );
    expect((await api.options(projectId)).worktrees).toEqual([
      second,
      workspace,
    ]);
    reopen();
    const reopened = service();
    expect(await reopened.resolve(projectId, sessionId)).toEqual(workspace);
    const shared = await reopened.createSession(
      projectId,
      crypto.randomUUID(),
      'reuse',
      signal,
      { kind: 'existing', id: workspace.id },
    );
    expect(shared).toEqual(workspace);
    const local = await reopened.createSession(
      projectId,
      crypto.randomUUID(),
      'local',
      signal,
    );
    expect(local).toMatchObject({ kind: 'local', path });
    const otherDb = openApp(root);
    const otherId = crypto.randomUUID();
    new Projects(otherDb).add(otherId, folder, 'root');
    otherDb.close();
    await expect(
      reopened.createSession(otherId, crypto.randomUUID(), 'cross', signal, {
        kind: 'existing',
        id: workspace.id,
      }),
    ).rejects.toThrow(WorkspaceFailure);
    git('-C', workspace.path, 'switch', '-q', '-c', 'renamed');
    git('worktree', 'remove', dirname(second.path));
    expect((await reopened.options(projectId)).worktrees).toEqual([
      { ...workspace, branch: 'renamed' },
    ]);
    const checkout = dirname(workspace.path);
    renameSync(checkout, `${checkout}.moved`);
    symlinkSync(folder, checkout, 'dir');
    expect(await reopened.forAgents(projectId)).toEqual([]);
    await expect(reopened.resolve(projectId, sessionId)).rejects.toThrow(
      WorkspaceFailure,
    );
  } finally {
    close();
  }
});

test('无提交、伪造基准、缺少子目录和非法工作区均不创建会话', async () => {
  const { projectId, root, git, path, service, close } = fixture();
  const id = crypto.randomUUID();
  try {
    const api = service();
    const create = (base?: string) =>
      api.createSession(projectId, id, 'new', signal, { kind: 'new', base });
    await expect(create()).rejects.toThrow(WorkspaceFailure);
    git('commit', '--allow-empty', '-qm', 'empty');
    await expect(create('--help')).rejects.toThrow(WorkspaceFailure);
    await expect(create()).rejects.toThrow(WorkspaceFailure);
    expect(await api.options(projectId)).toEqual({
      branches: ['main'],
      worktrees: [],
    });
    expect(existsSync(join(root, 'sessions', id))).toBe(false);
    expect(
      git('worktree', 'list', '--porcelain').split('worktree '),
    ).toHaveLength(2);
    writeFileSync(join(path, 'file'), 'base');
    git('add', '.');
    git('commit', '-qm', 'add');
    const params = {
      projectId,
      sessionId: null,
      runId: id,
      providerId: crypto.randomUUID(),
      modelId: 'test',
      text: 'test',
      thinking: 'off',
    };
    const valid = (input: object) =>
      command.safeParse({
        requestId: crypto.randomUUID(),
        op: 'chat.send',
        params: { ...params, ...input },
      }).success;
    expect(valid({ workspace: { kind: 'new' } })).toBe(true);
    expect(valid({ workspace: { kind: 'new', path } })).toBe(false);
    expect(
      valid({ workspace: { kind: 'new' }, sessionId: crypto.randomUUID() }),
    ).toBe(false);
    expect(valid({ workspace: { kind: 'existing', id: path } })).toBe(false);
  } finally {
    close();
  }
});
