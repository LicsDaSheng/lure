import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type FileContent,
  type FileEntry,
  type FileListing,
  type FileRequest,
  relativeFile,
} from '../../shared/files';
import { WorkspaceFailure, type WorkspaceService } from './workspaces';

const maxBytes = 1024 * 1024;
const order = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});
const skip = new Set(['.git', 'node_modules', '.lure-dev']);

async function checked(root: string, path: string) {
  if (path && !relativeFile.safeParse(path).success)
    throw new WorkspaceFailure();
  const absolute = join(root, path);
  const stat = await lstat(absolute);
  // 不把工作区内的链接当作向其他目录授予读取权限。
  if (stat.isSymbolicLink() || (await realpath(absolute)) !== absolute)
    throw new WorkspaceFailure();
  return { absolute, stat };
}
async function read(root: string, path: string): Promise<FileContent> {
  const { absolute, stat } = await checked(root, path);
  if (!stat.isFile()) throw new WorkspaceFailure();
  if (stat.size > maxBytes) return { reason: 'large' };
  const fd = await open(
    absolute,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await fd.stat();
    if (
      !current.isFile() ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      (await realpath(absolute)) !== absolute
    )
      throw new WorkspaceFailure();
    const buffer = Buffer.alloc(Math.min(maxBytes, current.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await fd.read(
        buffer,
        length,
        buffer.length - length,
        null,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes || length === buffer.length)
      return { reason: 'large' };
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) return { reason: 'binary' };
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      return { reason: 'binary' };
    }
  } finally {
    await fd.close();
  }
}
async function listing(
  root: string,
  path: string,
  query?: string,
  stale?: () => boolean,
): Promise<FileListing> {
  const entries: FileEntry[] = [];
  const pending = [path];
  const filter = query?.toLowerCase();
  let scanned = 0,
    truncated = false;
  traversal: for (const parent of pending) {
    if (stale?.()) break;
    try {
      const { absolute, stat } = await checked(root, parent);
      if (!stat.isDirectory()) throw new WorkspaceFailure();
      const directory = await opendir(absolute);
      for await (const item of directory) {
        if (++scanned > 50000 || entries.length >= (filter ? 300 : 20000)) {
          truncated = true;
          break traversal;
        }
        if (!item.isFile() && !item.isDirectory()) continue;
        const relative = parent ? `${parent}/${item.name}` : item.name;
        if (!relativeFile.safeParse(relative).success) continue;
        if (filter) {
          if (item.isDirectory()) {
            if (!skip.has(item.name)) pending.push(relative);
            continue;
          }
          if (!item.name.toLowerCase().includes(filter)) continue;
        }
        entries.push({ path: relative, directory: item.isDirectory() });
      }
    } catch (error) {
      if (parent === path) throw error;
      truncated = true;
    }
  }
  entries.sort(
    (a, b) =>
      Number(b.directory) - Number(a.directory) ||
      order.compare(a.path, b.path),
  );
  return { entries, truncated };
}

// 单窗口只监听正在使用的目录。异步订阅完成后仍须核对所有权。
export class FileService {
  private current?: {
    token: string;
    unsubscribe?: () => Promise<void>;
    timer?: ReturnType<typeof setTimeout>;
  };
  private search = 0;
  constructor(
    private workspaces: WorkspaceService,
    private notify: (token: string) => void,
  ) {}
  async stop(token?: string) {
    const old = this.current;
    if (!old || (token && token !== old.token)) return;
    this.current = undefined;
    clearTimeout(old.timer);
    await old.unsubscribe?.().catch(() => {});
  }
  async run(input: FileRequest) {
    if (input.action === 'stop') {
      await this.stop(input.token);
      return null;
    }
    const scope = () =>
      this.workspaces.fileScope(input.projectId, input.workspaceId);
    if (input.action === 'watch') {
      const previous = this.stop();
      const owner: NonNullable<typeof this.current> = { token: input.token };
      this.current = owner;
      try {
        const [workspace, watcher] = await Promise.all([
          scope(),
          import('@parcel/watcher'),
          previous,
        ]);
        if (this.current !== owner) return null;
        // 本地监听器不能监听 SSH 路径；界面保留手动刷新和窗口聚焦刷新。
        if (workspace.remote) throw new WorkspaceFailure();
        const subscription = await watcher.subscribe(
          workspace.path,
          () => {
            if (this.current !== owner || owner.timer) return;
            owner.timer = setTimeout(() => {
              owner.timer = undefined;
              if (this.current === owner) this.notify(owner.token);
            }, 180);
          },
          { ignore: ['**/.git/**', '**/node_modules/**', '**/.lure-dev/**'] },
        );
        if (this.current !== owner) await subscription.unsubscribe();
        else owner.unsubscribe = () => subscription.unsubscribe();
      } catch (error) {
        if (this.current === owner) this.current = undefined;
        throw error;
      }
      return null;
    }
    const revision = input.action === 'search' ? ++this.search : 0;
    const { path, remote } = await scope();
    if (remote) {
      if (input.action === 'read') {
        const { text, partial } = await remote.read(input.path);
        if (text === undefined) throw new WorkspaceFailure();
        return { text, partial } satisfies FileContent;
      }
      const { entries, partial } =
        input.action === 'search'
          ? await remote.search(input.query)
          : await remote.list(input.path);
      if (!entries) throw new WorkspaceFailure();
      return {
        entries: entries.filter(
          (entry) =>
            (input.action !== 'search' || !entry.directory) &&
            relativeFile.safeParse(entry.path).success,
        ),
        truncated: !!partial,
      } satisfies FileListing;
    }
    if (input.action === 'read') return read(path, input.path);
    if (input.action === 'search')
      return listing(path, '', input.query, () => revision !== this.search);
    return listing(path, input.path);
  }
}
