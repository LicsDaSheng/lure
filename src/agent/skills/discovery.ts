import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import {
  BACKGROUND_CONTEXT,
  type Context,
  withAbortSignal,
} from '@earendil-works/chord/context';
import {
  type ExecutionEnv,
  FileError,
  type FileInfo,
  getOrThrow,
} from '@earendil-works/pi-durable/env';
import type { Machine } from '../../shared/environment';
import {
  compatibleSkillSources,
  maxSkillFiles as maxFiles,
  maxSkillBytes,
  type SkillInfo,
  type SkillListing,
  type SkillPolicy,
} from '../../shared/skills';
import { parseSkill, SkillIssue } from './parser';

const maxDirectories = 512;
const maxEntries = 1024;
const maxDepth = 32;
const concurrency = 6;

type Ready = Extract<SkillListing, { status: 'ready' }>;
type Source = SkillInfo['source'];
type Folder = { path: string; source: Source; rank: number; depth: number };
type Candidate = Folder & { file: string };
type Loaded = { skill: SkillInfo; body: string; folder: string; bytes: number };
export type Snapshot = { listing: Ready; loaded: Map<string, Loaded> };

export function scopeFor(
  env: ExecutionEnv,
  machine: Machine | undefined,
  policy: SkillPolicy,
) {
  const windows = machine
    ? machine.platform === 'windows'
    : process.platform === 'win32';
  const home = machine?.home ?? homedir();
  const cwd = env.cwd;
  const namespace = JSON.stringify([
    env.id,
    machine?.id,
    machine?.revision,
    windows,
    home,
    cwd,
  ]);
  return {
    env,
    machineId: machine?.id,
    home,
    cwd,
    namespace,
    policy: { ...policy },
    paths: windows ? win32 : posix,
    key: JSON.stringify([namespace, policy.project, policy.user, policy.roam]),
  };
}
type Scope = ReturnType<typeof scopeFor>;

function diagnostic(error: unknown): string {
  if (error instanceof SkillIssue) return error.message;
  if (error instanceof FileError) {
    switch (error.code) {
      case 'not_found':
        return '路径已失效';
      case 'permission_denied':
        return '没有读取权限';
      case 'not_directory':
        return '不是目录';
      case 'is_directory':
      case 'invalid':
        return '不是普通文件或路径无效';
    }
  }
  // 掉线、取消等不是单文件问题，不能发布残缺的目录。
  throw error;
}

async function existingBase(scope: Scope, path: string, ctx: Context) {
  if (!scope.paths.isAbsolute(path)) throw Error('无效的环境路径');
  const real = await scope.env.canonicalPath(path, ctx);
  if (!real.ok && real.error.code === 'not_found') return;
  const base = getOrThrow(real);
  if (
    scope.paths.relative(path, base) &&
    getOrThrow(await scope.env.fileInfo(path, ctx)).kind !== 'directory'
  )
    throw new SkillIssue('环境目录包含符号链接');
  return base;
}

async function gitParents({ env, paths }: Scope, cwd: string, ctx: Context) {
  const parents: string[] = [];
  let dir = cwd;
  while (parents.length < 128) {
    ctx.abortSignal?.throwIfAborted();
    const git = await env.fileInfo(paths.join(dir, '.git'), ctx);
    if (git.ok) return git.value.kind === 'symlink' ? [] : parents;
    if (git.error.code !== 'not_found') throw git.error;
    const parent = paths.dirname(dir);
    if (parent === dir) return [];
    parents.push(parent);
    dir = parent;
  }
  throw new SkillIssue('Git 根目录查找超过层级上限');
}

async function roots(scope: Scope, listing: Ready, ctx: Context) {
  const { paths, policy } = scope;
  const dirs: Folder[] = [];
  const add = (source: Source, base: string, ...segments: string[]) => {
    const path = paths.join(base, ...segments, 'skills');
    dirs.push({ path, source, rank: dirs.length, depth: 0 });
  };
  const base = async (source: Source, path: string) => {
    try {
      return await existingBase(scope, path, ctx);
    } catch (error) {
      listing.skipped.push({ source, path, reason: diagnostic(error) });
    }
  };
  const home = policy.user ? await base('user', scope.home) : undefined;
  const cwd = policy.project ? await base('project', scope.cwd) : undefined;
  const atHome = (dir: string) =>
    !paths.relative(home ?? scope.home, dir) ||
    (cwd &&
      !paths.relative(
        scope.home,
        paths.resolve(scope.cwd, paths.relative(cwd, dir)),
      ));
  if (cwd) {
    if (!atHome(cwd)) add('project', cwd, '.lure');
    add('project', cwd, '.pi');
    if (!atHome(cwd)) add('project', cwd, '.agents');
    try {
      for (const dir of await gitParents(scope, cwd, ctx)) {
        if (!atHome(dir)) add('project', dir, '.agents');
      }
    } catch (error) {
      listing.skipped.push({
        source: 'project',
        path: cwd,
        reason: diagnostic(error),
      });
    }
  }
  if (home) {
    add('user', home, '.lure');
    if (policy.roam) add('user', home, '.config', 'pi');
    add('user', home, '.agents');
    for (const { folder } of compatibleSkillSources) add('user', home, folder);
  }
  return dirs;
}

async function verifyPath(scope: Scope, path: string, ctx: Context) {
  if (path.length > 4096 || /[\0\r\n]/.test(path))
    throw new SkillIssue('路径无效或过长');
  const real = getOrThrow(await scope.env.canonicalPath(path, ctx));
  if (scope.paths.relative(path, real))
    throw new SkillIssue('路径包含符号链接');
}

async function entries(scope: Scope, folder: Folder, ctx: Context) {
  const { path } = folder;
  await verifyPath(scope, path, ctx);
  const reader = getOrThrow(await scope.env.openDirReader(path, ctx));
  const files: FileInfo[] = [];
  try {
    while (files.length <= maxEntries) {
      ctx.abortSignal?.throwIfAborted();
      const page = getOrThrow(
        await reader.next(maxEntries + 1 - files.length, ctx),
      );
      files.push(...page.entries);
      if (page.done && files.length <= maxEntries) {
        // DirReader 不返回套接字、FIFO 等特殊文件；它们仍是停止递归的标记。
        if (!files.some((item) => item.name.toLowerCase() === 'skill.md')) {
          const marker = scope.paths.join(path, 'SKILL.md');
          if (getOrThrow(await scope.env.exists(marker, ctx)))
            throw new SkillIssue('SKILL.md 不是普通文件或目录已变化');
        }
        return files;
      }
      if (!page.entries.length) break;
    }
    throw new SkillIssue('目录条目数量超过上限');
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}

async function candidates(scope: Scope, listing: Ready, ctx: Context) {
  const { paths } = scope;
  const queue = await roots(scope, listing, ctx);
  const files: Candidate[] = [];
  const skip = (source: Source, path: string, reason: string) => {
    if (listing.skipped.length < maxFiles)
      listing.skipped.push({ source, path, reason });
  };
  // 分批并发读取，按入队顺序归并，不能让远端响应顺序决定同名优先级。
  for (let start = 0; start < queue.length; ) {
    ctx.abortSignal?.throwIfAborted();
    const group = queue.slice(start, start + concurrency);
    start += group.length;
    const pages = await Promise.all(
      group.map(async (folder) => {
        try {
          return { folder, entries: await entries(scope, folder, ctx) };
        } catch (error) {
          if (
            !folder.depth &&
            error instanceof FileError &&
            error.code === 'not_found'
          )
            return;
          return { folder, reason: diagnostic(error) };
        }
      }),
    );
    for (const page of pages) {
      if (!page) continue;
      const { folder } = page;
      const { source, path, depth } = folder;
      if (!page.entries) {
        skip(source, path, page.reason);
        continue;
      }
      const marker = page.entries.find((item) => item.name === 'SKILL.md');
      if (marker) {
        const file = paths.join(path, marker.name);
        if (marker.kind === 'file') files.push({ ...folder, file });
        else skip(source, file, 'SKILL.md 不是普通文件');
        continue;
      }
      for (const { name, kind } of page.entries.sort((a, b) =>
        compare(a.name, b.name),
      )) {
        if (name.startsWith('.') || name === 'node_modules' || kind === 'file')
          continue;
        if (
          !name ||
          /[\0\r\n/\\]/.test(name) ||
          (paths === win32 && name.includes(':'))
        ) {
          skip(source, path, '子目录名称无效');
          continue;
        }
        const child = paths.join(path, name);
        if (kind === 'symlink') skip(source, child, '不跟随符号链接');
        else if (depth >= maxDepth || queue.length >= maxDirectories) {
          skip(source, path, '目录深度或数量超过上限');
          break;
        } else queue.push({ ...folder, path: child, depth: depth + 1 });
      }
    }
  }
  files.sort((a, b) => a.rank - b.rank || compare(a.file, b.file));
  for (const item of files.slice(maxFiles))
    skip(item.source, item.file, '文件数量超过上限');
  return files.slice(0, maxFiles);
}

function compare(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

async function read(
  scope: Scope,
  { path, file, source }: Candidate,
  ctx: Context,
): Promise<Loaded> {
  const { env, namespace, paths } = scope;
  await verifyPath(scope, file, ctx);
  const reader = getOrThrow(
    await env.openBinaryReader(file, { noFollow: true }, ctx),
  );
  try {
    const { kind, size, mtimeMs } = getOrThrow(await reader.info(ctx));
    if (kind !== 'file' || !Number.isSafeInteger(size) || size < 0)
      throw new SkillIssue('不是普通文件');
    if (size > maxSkillBytes)
      throw new SkillIssue(`文件超过 ${maxSkillBytes / 1024} KiB`);
    // noFollow 只约束末段，打开句柄后、读取正文前再次核实父目录未被替换。
    await verifyPath(scope, file, ctx);
    const bytes = getOrThrow(await reader.read(0, size, ctx));
    await verifyPath(scope, file, ctx);
    const current = getOrThrow(await env.fileInfo(file, ctx));
    if (
      bytes.byteLength !== size ||
      current.kind !== kind ||
      current.size !== size ||
      current.mtimeMs !== mtimeMs
    )
      throw new SkillIssue('读取时文件已变化');
    const { body, ...metadata } = parseSkill(bytes, paths.basename(path));
    const id = createHash('sha256')
      .update(JSON.stringify([namespace, source, file, size, mtimeMs]))
      .update(bytes)
      .digest('hex');
    return {
      skill: { id, path: file, source, ...metadata },
      body,
      folder: path,
      bytes: size,
    };
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}

export async function discover(
  scope: Scope,
  signal: AbortSignal,
  wanted?: ReadonlySet<string>,
): Promise<Snapshot> {
  const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const listing: Ready = { status: 'ready', skills: [], skipped: [] };
  const loaded = new Map<string, Loaded>();
  const names = new Set<string>();
  const files = await candidates(scope, listing, ctx);
  for (let start = 0; start < files.length; start += concurrency) {
    signal.throwIfAborted();
    const group = files.slice(start, start + concurrency);
    const results = await Promise.all(
      group.map(async (file) => {
        try {
          return await read(scope, file, ctx);
        } catch (error) {
          return {
            source: file.source,
            path: file.file,
            reason: diagnostic(error),
          };
        }
      }),
    );
    for (const result of results) {
      if ('skill' in result && !names.has(result.skill.name)) {
        names.add(result.skill.name);
        listing.skills.push(result.skill);
        if (wanted?.has(result.skill.id)) loaded.set(result.skill.id, result);
      } else if (listing.skipped.length < maxFiles) {
        listing.skipped.push(
          'skill' in result
            ? {
                source: result.skill.source,
                path: result.skill.path,
                reason: '同名技能已被优先目录覆盖',
              }
            : result,
        );
      }
    }
  }
  signal.throwIfAborted();
  return { listing, loaded };
}
