import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rmdir } from 'node:fs/promises';
import native, { join, posix, win32 } from 'node:path';
import type {
  EnvironmentCall,
  EnvironmentJob,
  Machine,
} from '../../shared/environment';
import {
  type Workspace,
  type WorkspaceChoice,
  workspaceOptions,
} from '../../shared/projects';
import type { Projects, Sessions } from '../repositories';
import { git as localGit, readGitStatus } from './git-status';

export class WorkspaceFailure extends Error {}

// 工作树验证逻辑只有一份。所有路径运算采用目标机语义，只有会话库始终写在本机。
class WorkspaceFiles {
  readonly paths;
  constructor(
    private projectId: string,
    private machine: Machine | undefined,
    private call?: EnvironmentCall,
  ) {
    this.paths = machine
      ? machine.platform === 'windows'
        ? win32
        : posix
      : native;
  }
  private remote(
    cwd: string,
    op:
      | {
          action:
            | 'verify'
            | 'canonical'
            | 'mkdir'
            | 'readLink'
            | 'rmdir'
            | 'reserve';
        }
      | { action: 'git'; args: string[] },
  ) {
    if (!this.machine || !this.call) throw new WorkspaceFailure();
    const job: EnvironmentJob = {
      ...op,
      target: {
        cwd,
        machine: this.machine,
        projectId: this.projectId,
        workspaceId: this.projectId,
      },
    };
    return this.call(job);
  }
  async directory(path: string) {
    if (this.machine) {
      await this.remote(path, { action: 'verify' });
      return;
    }
    if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
      throw new WorkspaceFailure();
  }
  async real(path: string) {
    if (!this.machine) return realpath(path);
    const { text } = await this.remote(path, { action: 'canonical' });
    if (!text) throw new WorkspaceFailure();
    return text;
  }
  async link(path: string) {
    if (!this.machine) return readFile(path, 'utf8');
    const { text } = await this.remote(path, { action: 'readLink' });
    if (!text) throw new WorkspaceFailure();
    return text;
  }
  async make(path: string, recursive = false) {
    if (!this.machine) {
      await mkdir(path, { recursive, mode: 0o700 });
      return;
    }
    await this.remote(path, { action: recursive ? 'mkdir' : 'reserve' });
  }
  async cleanup(path: string) {
    if (!this.machine) return rmdir(path);
    await this.remote(path, { action: 'rmdir' });
  }
  git = async (cwd: string, ...args: string[]) => {
    if (!this.machine) return localGit(cwd, ...args);
    const result = await this.remote(cwd, { action: 'git', args });
    if (result.partial)
      throw Object.assign(new WorkspaceFailure(), {
        stderr: 'fatal: not a git repository',
      });
    if (result.text === undefined) throw new WorkspaceFailure();
    return result.text;
  };
}

async function repository(fs: WorkspaceFiles, path: string) {
  const { relative, isAbsolute, sep, resolve } = fs.paths;
  const { git } = fs;
  const [common, top, gitDir, end] = (
    await git(
      path,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--show-toplevel',
      '--absolute-git-dir',
    )
  ).split('\n');
  if (!common || !top || !gitDir || end !== '') throw new WorkspaceFailure();
  const prefix = relative(top, path);
  if (isAbsolute(prefix) || prefix === '..' || prefix.startsWith(`..${sep}`))
    throw new WorkspaceFailure();
  return {
    common: await fs.real(common),
    top: resolve(top),
    gitDir: resolve(gitDir),
    prefix,
  };
}

async function branches(fs: WorkspaceFiles, path: string) {
  const { git } = fs;
  const output = await git(
    path,
    'for-each-ref',
    '--format=%(refname:strip=2)',
    'refs/heads',
  );
  return output.split('\n').filter(Boolean);
}

// Only offer registered Lure worktrees. The active branch can change outside Lure.
async function registered(fs: WorkspaceFiles, path: string) {
  const { git } = fs;
  const { resolve } = fs.paths;
  const { prefix } = await repository(fs, path);
  const output = await git(path, 'worktree', 'list', '--porcelain', '-z');
  const current = new Map<string, string>();
  for (const record of output.split('\0\0')) {
    const [line, ...attributes] = record.split('\0');
    if (
      !line?.startsWith('worktree ') ||
      attributes.some((a) => a.startsWith('prunable'))
    )
      continue;
    const branch = attributes
      .find((a) => a.startsWith('branch refs/heads/'))
      ?.slice('branch refs/heads/'.length);
    const head = attributes.find((a) => a.startsWith('HEAD '));
    if (head)
      current.set(
        resolve(line.slice('worktree '.length), prefix),
        branch ?? head.slice(0, 12),
      );
  }
  return current;
}

export class WorkspaceService {
  constructor(
    private root: string,
    private projects: Projects,
    private sessions: Sessions,
    private call?: EnvironmentCall,
  ) {}

  private files(projectId: string) {
    return new WorkspaceFiles(
      projectId,
      this.projects.machine(projectId),
      this.call,
    );
  }
  private async local(projectId: string) {
    const project = this.projects.list().find((p) => p.id === projectId);
    if (!project) throw new WorkspaceFailure();
    const local = this.sessions.workspace(projectId, projectId);
    if (local.kind !== 'local' || local.path !== project.path)
      throw new WorkspaceFailure();
    await this.files(projectId).directory(local.path);
    return local;
  }

  async options(projectId: string) {
    const local = await this.local(projectId);
    const options = workspaceOptions.parse({
      branches: await branches(this.files(projectId), local.path),
      worktrees: this.sessions.worktrees(projectId),
    });
    if (options.worktrees.length) {
      const current = await registered(this.files(projectId), local.path);
      options.worktrees = options.worktrees.flatMap((tree) => {
        const branch = current.get(tree.path);
        return branch ? [{ ...tree, branch }] : [];
      });
    }
    return options;
  }

  private async layout(projectId: string, path: string, id: string) {
    const fs = this.files(projectId);
    const { basename, dirname, join } = fs.paths;
    const machine = this.projects.machine(projectId);
    const { common, top, prefix } = await repository(fs, path);
    const name =
      (basename(common) === '.git' ? basename(dirname(common)) : basename(top))
        .replace(/[^\p{L}\p{N}._-]/gu, '-')
        .slice(0, 48) || 'repo';
    const hash = createHash('sha256').update(common).digest('hex').slice(0, 12);
    const base = join(
      machine ? join(machine.home, '.lure') : await realpath(this.root),
      'worktree',
    );
    const group = join(base, `${name}-${hash}`);
    const checkout = join(group, id);
    return { fs, common, base, group, checkout, cwd: join(checkout, prefix) };
  }

  private async verify(
    layout: Awaited<ReturnType<WorkspaceService['layout']>>,
    path: string,
  ) {
    const { fs, common, checkout, cwd } = layout;
    const { dirname, join, resolve } = fs.paths;
    if (path !== cwd) throw new WorkspaceFailure();
    await fs.directory(cwd);
    // A replaced directory or a copied .git pointer must never redirect an existing session.
    const actual = await repository(fs, cwd);
    if (
      actual.top !== checkout ||
      actual.common !== common ||
      dirname(actual.gitDir) !== join(common, 'worktrees')
    )
      throw new WorkspaceFailure();
    const backlink = await fs.link(join(actual.gitDir, 'gitdir'));
    if (
      resolve(actual.gitDir, backlink.replace(/\r?\n$/, '')) !==
      join(checkout, '.git')
    )
      throw new WorkspaceFailure();
  }

  async resolve(projectId: string, sessionId: string) {
    try {
      const id = this.sessions.get(projectId, sessionId)?.workspaceId;
      if (typeof id !== 'string') throw new WorkspaceFailure();
      return await this.existing(projectId, id);
    } catch {
      throw new WorkspaceFailure();
    }
  }

  async existing(projectId: string, id: string) {
    const local = await this.local(projectId);
    if (id === projectId) return local;
    const workspace = this.sessions.workspace(projectId, id);
    await this.verify(
      await this.layout(projectId, local.path, workspace.id),
      workspace.path,
    );
    return workspace;
  }

  // 远程目录只返回绑定目标的操作，不把目标机的绝对路径交给本地文件系统。
  async fileScope(projectId: string, workspaceId: string) {
    const { path } = await this.existing(projectId, workspaceId);
    const machine = this.projects.machine(projectId);
    if (!machine) return { path };
    const call = this.call;
    if (!call) throw new WorkspaceFailure();
    const target = { projectId, workspaceId, machine, cwd: path };
    return {
      remote: {
        list: (path: string) =>
          call({ action: 'browse', target, path: path || undefined }),
        search: (query: string) => call({ action: 'search', target, query }),
        read: (path: string) => call({ action: 'preview', target, path }),
      },
    };
  }

  // 只提供当前项目已登记、仍能通过现有目录和 Git 反向引用检查的工作树。
  async forAgents(projectId: string) {
    const available: { id: string; path: string }[] = [];
    for (const { id } of this.sessions.worktrees(projectId)) {
      if (typeof id !== 'string') continue;
      try {
        const tree = await this.existing(projectId, id);
        if (tree.kind === 'worktree') available.push({ id, path: tree.path });
      } catch (error) {
        // 外部移除的工作树不能导致普通主对话不可用，也不能回退到其他目录。
        if (!(error instanceof Error)) throw error;
      }
    }
    return available;
  }

  async status(projectId: string, sessionId?: string) {
    const workspace = sessionId
      ? await this.resolve(projectId, sessionId)
      : await this.local(projectId);
    const status = await readGitStatus(
      workspace.path,
      this.files(projectId).git,
    );
    return workspace.kind === 'worktree' && status.state === 'repository'
      ? { ...status, workspace }
      : status;
  }

  async createSession(
    projectId: string,
    id: string,
    title: string,
    signal: AbortSignal,
    choice?: WorkspaceChoice,
  ) {
    const dir = join(this.root, 'sessions', id);
    // Reserve the session directory before making any Git changes.
    await mkdir(dir, { mode: 0o700 });
    let rollback: (() => Promise<void>) | undefined;
    try {
      let workspace: Workspace;
      if (choice?.kind === 'new') {
        const local = await this.local(projectId);
        const workspaceId = crypto.randomUUID();
        const layout = await this.layout(projectId, local.path, workspaceId);
        const { fs, base, group, checkout, cwd } = layout;
        const { git } = fs;
        if (
          choice.base &&
          !(await branches(this.files(projectId), local.path)).includes(
            choice.base,
          )
        )
          throw new WorkspaceFailure();
        const ref = choice.base ? `refs/heads/${choice.base}` : 'HEAD';
        const commit = (
          await git(local.path, 'rev-parse', '--verify', `${ref}^{commit}`)
        ).trim();
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
          throw new WorkspaceFailure();
        const branch = `lure/${workspaceId.slice(0, 12)}`;
        for (const folder of [
          ...(this.projects.machine(projectId) ? [fs.paths.dirname(base)] : []),
          base,
          group,
        ]) {
          await fs.make(folder, true);
          await fs.directory(folder);
        }
        signal.throwIfAborted();
        await fs.make(checkout);
        try {
          // Do not leave a new branch behind if checkout fails (e.g. a missing filter).
          await git(
            local.path,
            'worktree',
            'add',
            '--detach',
            checkout,
            commit,
          );
        } catch (error) {
          await fs.cleanup(checkout).catch(() => {});
          throw error;
        }
        let branched = false;
        rollback = async () => {
          // Never force-remove changes or delete a branch that has advanced.
          await git(local.path, 'worktree', 'remove', checkout);
          if (branched)
            await git(
              local.path,
              'update-ref',
              '-d',
              `refs/heads/${branch}`,
              commit,
            );
        };
        signal.throwIfAborted();
        await this.verify(layout, cwd);
        await git(checkout, 'switch', '--no-guess', '-c', branch);
        branched = true;
        workspace = { id: workspaceId, kind: 'worktree', path: cwd, branch };
      } else {
        if (choice?.id === projectId) throw new WorkspaceFailure();
        workspace = await this.existing(projectId, choice?.id ?? projectId);
      }
      signal.throwIfAborted();
      this.sessions.create(
        id,
        projectId,
        title,
        workspace.id,
        choice?.kind === 'new' ? workspace : undefined,
      );
      return workspace;
    } catch {
      await rollback?.().catch(() => {});
      await rmdir(dir).catch(() => {});
      signal.throwIfAborted();
      throw new WorkspaceFailure();
    }
  }
}
