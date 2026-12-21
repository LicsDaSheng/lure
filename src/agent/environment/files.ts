import { posix, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BACKGROUND_CONTEXT,
  type Context,
} from '@earendil-works/chord/context';
import {
  type ExecutionEnv,
  type FileSearch,
  getOrThrow,
} from '@earendil-works/pi-durable/env';
import type {
  EnvironmentResult,
  ExecutionTarget,
} from '../../shared/environment';

export async function directory(env: ExecutionEnv, path: string, ctx: Context) {
  const real = getOrThrow(await env.canonicalPath(path, ctx));
  if (getOrThrow(await env.fileInfo(real, ctx)).kind !== 'directory')
    throw Error('不是目录');
  return real;
}
export function pathsFor(target: ExecutionTarget) {
  return (target.machine?.platform ??
    (process.platform === 'win32' ? 'windows' : 'posix')) === 'windows'
    ? win32
    : posix;
}

// 界面只提供工作区内的路径，不能以链接跳到其他目录。工具仍沿用用户的系统权限。
export async function child(
  env: ExecutionEnv,
  target: ExecutionTarget,
  path: string,
  ctx: Context,
) {
  const paths = pathsFor(target);
  const root = await directory(env, target.cwd, ctx);
  if (root !== target.cwd) throw Error('工作区已变化');
  const full = paths.resolve(root, path);
  if (
    !paths.relative(root, full) ||
    paths.relative(root, full).split(paths.sep)[0] === '..' ||
    paths.isAbsolute(paths.relative(root, full)) ||
    getOrThrow(await env.canonicalPath(full, ctx)) !== full
  )
    throw Error('路径不在当前工作区或指向链接');
  return full;
}
export async function browse(
  env: ExecutionEnv,
  target: ExecutionTarget,
  path: string | undefined,
  ctx: Context,
): Promise<EnvironmentResult> {
  const folder = path ? await child(env, target, path, ctx) : target.cwd;
  const reader = getOrThrow(await env.openDirReader(folder, ctx));
  try {
    const page = getOrThrow(await reader.next(2000, ctx));
    return {
      entries: page.entries
        .filter((e) => e.name !== '.git' && e.kind !== 'symlink')
        .map((e) => ({
          path: path ? `${path}/${e.name}` : e.name,
          directory: e.kind === 'directory',
        }))
        .sort(
          (a, b) =>
            Number(b.directory) - Number(a.directory) ||
            a.path.localeCompare(b.path),
        ),
      partial: !page.done,
    };
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}
export async function preview(
  env: ExecutionEnv,
  target: ExecutionTarget,
  path: string,
  ctx: Context,
) {
  const file = await child(env, target, path, ctx);
  const reader = getOrThrow(
    await env.openBinaryReader(file, { noFollow: true }, ctx),
  );
  try {
    const { size } = getOrThrow(await reader.info(ctx));
    const bytes = getOrThrow(
      await reader.read(0, Math.min(size, 64 * 1024), ctx),
    );
    if (bytes.includes(0)) throw Error('二进制文件');
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes, {
        stream: size > bytes.length,
      }),
      partial: size > bytes.length,
    };
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}

type Index = {
  search: Promise<FileSearch | undefined>;
  readers: number;
  retired: boolean;
  created: number;
  timer: ReturnType<typeof setTimeout>;
};
// 索引按文件系统和工作目录隔离。输入时只传输匹配项，连接更换后丢弃旧句柄。
export class FileIndexes {
  private cache = new Map<string, Index>();
  private retire(key: string, index: Index) {
    if (this.cache.get(key) !== index) return;
    this.cache.delete(key);
    clearTimeout(index.timer);
    index.retired = true;
    if (!index.readers) this.finish(index);
  }
  private finish(index: Index) {
    void index.search
      .then((search) => search?.close(BACKGROUND_CONTEXT))
      .catch(() => {});
  }
  close() {
    for (const [key, idx] of this.cache) this.retire(key, idx);
  }
  async query(
    env: ExecutionEnv,
    query: string,
    ctx: Context,
  ): Promise<EnvironmentResult> {
    const key = `${env.id}\0${env.cwd}`;
    let index = this.cache.get(key);
    if (index && Date.now() - index.created > 15000) {
      this.retire(key, index);
      index = undefined;
    }
    if (!index) {
      const search = (async () => {
        if (!env.openFileSearch) return;
        const result = await env.openFileSearch(
          '.',
          { exclude: ['node_modules'], maxEntries: 100000 },
          BACKGROUND_CONTEXT,
        );
        if (!result.ok && result.error.code === 'not_supported') return;
        return getOrThrow(result);
      })();
      const entry: Index = {
        search,
        readers: 0,
        retired: false,
        created: Date.now(),
        timer: setTimeout(() => this.retire(key, entry), 15000).unref(),
      };
      this.cache.set(key, entry);
      index = entry;
    }
    index.readers++;
    try {
      const search = await index.search;
      if (search) {
        const until = Date.now() + 600;
        let answer = getOrThrow(await search.query(query, { limit: 40 }, ctx));
        while (!answer.complete && Date.now() < until) {
          await delay(40, undefined, { signal: ctx.abortSignal });
          answer = getOrThrow(await search.query(query, { limit: 40 }, ctx));
        }
        return {
          entries: answer.matches.map((m) => ({
            path: m.path,
            directory: m.dir,
          })),
          partial: !answer.complete || answer.truncated,
        };
      }
      if (env.listFiles) {
        const listed = await env.listFiles(
          '.',
          { exclude: ['node_modules'], maxEntries: 20000, timeoutMs: 2000 },
          ctx,
        );
        if (listed.ok)
          return {
            entries: listed.value.entries
              .filter((e) => e.path.toLowerCase().includes(query.toLowerCase()))
              .slice(0, 40)
              .map((e) => ({
                path: e.path,
                directory: e.kind === 'directory',
              })),
            partial: listed.value.truncated,
          };
        if (listed.error.code !== 'not_supported') throw listed.error;
      }
      const entries = [];
      const queue = [''];
      const until = Date.now() + 2000;
      while (queue.length && Date.now() < until && entries.length < 40) {
        const next = queue.shift();
        if (next === undefined) break;
        const children = await env.listDir(next || '.', ctx);
        ctx.abortSignal?.throwIfAborted();
        if (!children.ok) continue;
        for (const file of children.value) {
          if (
            file.kind === 'symlink' ||
            file.name === '.git' ||
            file.name === 'node_modules'
          )
            continue;
          const path = next ? `${next}/${file.name}` : file.name;
          if (file.kind === 'directory') queue.push(path);
          if (path.toLowerCase().includes(query.toLowerCase()))
            entries.push({ path, directory: file.kind === 'directory' });
          if (entries.length === 40) break;
        }
      }
      return { entries, partial: !!queue.length || entries.length === 40 };
    } catch (error) {
      if (!ctx.abortSignal?.aborted) this.retire(key, index);
      throw error;
    } finally {
      if (!--index.readers && index.retired) this.finish(index);
    }
  }
}
