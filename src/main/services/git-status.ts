import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import type { GitStatus } from '../../shared/projects';

const execute = promisify(execFile);

export async function git(cwd: string, ...args: string[]) {
  const { stdout } = await execute(
    'git',
    [
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    {
      cwd,
      windowsHide: true,
      timeout: args[0] === 'worktree' ? 120_000 : 5000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        // 不继承主进程中的密钥或指向其他工作树、索引的环境变量。
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
        GIT_CEILING_DIRECTORIES: process.env.GIT_CEILING_DIRECTORIES,
        GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
        GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
        LC_ALL: 'C',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
  return stdout;
}

type GitCommand = typeof git;
async function repositoryName(cwd: string, git: GitCommand) {
  // 只取 origin 的最后一个路径段，不把 URL、凭据或查询参数传给渲染进程。
  const origin = (
    await git(cwd, 'config', '--default', '', '--get', 'remote.origin.url')
  ).trim();
  const path = origin.includes('://')
    ? URL.parse(origin)?.pathname
    : origin.split(/[?#]/)[0];
  const name = path?.match(/([^/:\\]+)[/\\]*$/)?.[1]?.replace(/\.git$/, '');
  if (name && name !== '.' && name !== '..') return name;
  const root = (await git(cwd, 'rev-parse', '--show-toplevel')).trimEnd();
  return basename(root) || root;
}

export function parseGitStatus(output: string, name: string): GitStatus {
  let branch = '';
  let oid = '';
  let ahead = 0;
  let behind = 0;
  let tracked = 0;
  const changes = {
    modified: 0,
    added: 0,
    deleted: 0,
    renamed: 0,
    conflicted: 0,
    staged: 0,
    unstaged: 0,
    untracked: 0,
  };
  const records = output.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.startsWith('# branch.head ')) branch = record.slice(14);
    else if (record.startsWith('# branch.oid ')) oid = record.slice(13);
    else if (record.startsWith('# branch.ab ')) {
      const match = record.match(/\+(\d+) -(\d+)$/);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (record.startsWith('? ')) changes.untracked++;
    else if (record.startsWith('u ')) changes.conflicted++;
    else if (record.startsWith('1 ') || record.startsWith('2 ')) {
      // porcelain v2 的 XY 分别表示索引和工作区；重命名另占一条原路径记录。
      tracked++;
      if (record.startsWith('2 ')) i++;
      const xy = record.slice(2, 4);
      if (xy[0] !== '.') changes.staged++;
      if (xy[1] !== '.') changes.unstaged++;
      if (/[MT]/.test(xy)) changes.modified++;
      if (/[AC]/.test(xy)) changes.added++;
      if (xy.includes('D')) changes.deleted++;
      if (xy.includes('R')) changes.renamed++;
    }
  }
  if (!branch) return { state: 'unavailable' };
  if (branch === '(detached)') branch = `HEAD ${oid.slice(0, 7)}`;
  const changedFiles = tracked + changes.conflicted + changes.untracked;
  return {
    state: 'repository',
    name,
    branch,
    ahead,
    behind,
    changedFiles,
    changes,
  };
}

const localGit = git;
export async function readGitStatus(
  cwd: string,
  git: GitCommand = localGit,
): Promise<GitStatus> {
  try {
    const output = await git(
      cwd,
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      '--untracked-files=all',
      '--renames',
    );
    return parseGitStatus(output, await repositoryName(cwd, git));
  } catch (error) {
    if (
      error instanceof Error &&
      'stderr' in error &&
      String(error.stderr).startsWith('fatal: not a git repository')
    )
      return { state: 'not-repository' };
    return { state: 'unavailable' };
  }
}
