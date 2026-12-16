import { isUtf8 } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { ProjectContext } from '../../shared/chat';

const maxBytes = 2 * 1024 * 1024;
export class FileFailure extends Error {}
export function relativeFile(path: unknown): path is string {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 512 ||
    isAbsolute(path) ||
    path.startsWith('~') ||
    /[\\:\p{Cc}\p{Cf}]/u.test(path)
  )
    return false;
  return path
    .split('/')
    .every(
      (part) =>
        part &&
        part !== '.' &&
        part !== '..' &&
        !/[. ]$/.test(part) &&
        !/^(\.git|\.lure(?:-dev)?|con|prn|aux|nul|com\d|lpt\d)$/i.test(part),
    );
}
async function blocked(): Promise<never> {
  throw new FileFailure('操作未授权');
}
// 不继承本机执行环境：新增工具即使误注册，也不能获得 Shell 或原始文件系统权限。
export class ProjectEnv implements ExecutionEnv {
  readonly id: string;
  readonly cwd: string;
  constructor(
    private project: ProjectContext,
    cwd?: string,
  ) {
    if (!project.fileAccess || cwd !== project.projectRoot || !isAbsolute(cwd))
      throw new FileFailure('项目目录不可用');
    this.cwd = cwd;
    this.id = `project:${cwd}`;
  }
  exec = blocked;
  absolutePath = blocked;
  joinPath = blocked;
  readTextFile = blocked;
  openTextLineReader = blocked;
  readTextLines = blocked;
  readBinaryFile = blocked;
  openBinaryReader = blocked;
  writeFile = blocked;
  appendFile = blocked;
  truncateFile = blocked;
  flushFile = blocked;
  flushDir = blocked;
  renameFile = blocked;
  fileInfo = blocked;
  listDir = blocked;
  openDirReader = blocked;
  watch = blocked;
  canonicalPath = blocked;
  exists = blocked;
  createDir = blocked;
  remove = blocked;
  createTempDir = blocked;
  createTempFile = blocked;
  async cleanup() {}
  private async target(path: string, create: boolean, createParents = false) {
    if (!relativeFile(path)) throw new FileFailure('不允许访问此路径');
    const root = await lstat(this.cwd, { bigint: true });
    if (
      !root.isDirectory() ||
      (await realpath(this.cwd)) !== this.cwd ||
      (this.project.identity &&
        this.project.identity !== `${root.dev}:${root.ino}`)
    )
      throw new FileFailure('项目目录已变化');
    let dir = this.cwd;
    for (const part of path.split('/').slice(0, -1)) {
      dir = join(dir, part);
      if (createParents)
        await mkdir(dir).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir)
        throw new FileFailure('不允许访问链接或非目录');
    }
    const file = join(this.cwd, path);
    const info = await lstat(file, { bigint: true }).catch((error) => {
      if (create && error.code === 'ENOENT') return;
      throw error;
    });
    if (
      info &&
      (!info.isFile() || info.nlink !== 1n || (await realpath(file)) !== file)
    )
      throw new FileFailure('仅支持普通文件，不允许链接');
    return { file, info };
  }
  async load(path: string, create = false) {
    const target = await this.target(path, create, create);
    if (!target.info) return { ...target, text: '' };
    const handle = await open(
      target.file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat({ bigint: true });
      if (
        info.dev !== target.info.dev ||
        info.ino !== target.info.ino ||
        info.nlink !== 1n ||
        !info.isFile()
      )
        throw new FileFailure('文件已变化');
      if (info.size > maxBytes) throw new FileFailure('文件超过 2 MiB');
      const bytes = await handle.readFile();
      if (bytes.length > maxBytes) throw new FileFailure('文件超过 2 MiB');
      if (bytes.includes(0) || !isUtf8(bytes))
        throw new FileFailure('仅支持 UTF-8 文本');
      return { ...target, text: bytes.toString('utf8') };
    } finally {
      await handle.close();
    }
  }
  async save(
    path: string,
    original: Awaited<ReturnType<ProjectEnv['load']>>,
    text: string,
    signal?: AbortSignal,
  ) {
    if (text.includes('\0') || Buffer.byteLength(text) > maxBytes)
      throw new FileFailure('仅支持不超过 2 MiB 的文本');
    const check = async () => {
      signal?.throwIfAborted();
      const { file, info } = await this.target(path, true);
      if (
        file !== original.file ||
        info?.ino !== original.info?.ino ||
        info?.dev !== original.info?.dev ||
        info?.ctimeNs !== original.info?.ctimeNs
      )
        throw new FileFailure('文件已变化，请重新读取');
      signal?.throwIfAborted();
      return file;
    };
    // 临时文件也只能出现在校验过的项目目录内，提交前再次核对目标。
    const file = await check();
    const temp = join(dirname(file), `.lure-${crypto.randomUUID()}.tmp`);
    const handle = await open(temp, 'wx', 0o600);
    try {
      try {
        if ((await realpath(temp)) !== temp)
          throw new FileFailure('不允许访问链接');
        await handle.writeFile(text, { signal });
        if (original.info)
          await handle.chmod(Number(original.info.mode & 0o777n));
      } finally {
        await handle.close();
      }
      await check();
      await rename(temp, file);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
}
