import { isUtf8 } from 'node:buffer';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable';
import type { ProjectContext } from '../shared/chat';
export function relativeFile(path: unknown): path is string {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 512 ||
    isAbsolute(path) ||
    path.startsWith('~') ||
    path.startsWith('@') ||
    /[^\S ]/u.test(path) ||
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

// 仅限制项目访问范围和超时；工具参数处理、执行与输出由 CodingTools 负责。
async function checkFile(root: string, path: string, create: boolean) {
  let current = root;
  const parts = path.split('/');
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch((error) => {
      if (create && error.code === 'ENOENT') return;
      throw error;
    });
    if (!info) return;
    if (info.isSymbolicLink() || (await realpath(current)) !== current)
      throw Error('不允许访问链接');
    if (i < parts.length - 1) {
      if (!info.isDirectory()) throw Error('父路径不是目录');
      continue;
    }
    if (!info.isFile() || info.nlink !== 1 || info.size > 2 * 1024 * 1024)
      throw Error('仅允许不超过 2 MiB 的普通文件');
    const data = await readFile(current);
    if (!isUtf8(data) || data.includes(0)) throw Error('仅支持 UTF-8 文本');
  }
}
export function projectPolicy({ projectRoot, identity }: ProjectContext) {
  return defineExtension({
    name: 'lure-project-policy',
    hooks: [
      hook(ToolTask, {
        async beforeTool(call) {
          const root = await lstat(projectRoot, { bigint: true });
          if (
            !root.isDirectory() ||
            (await realpath(projectRoot)) !== projectRoot ||
            (identity && identity !== `${root.dev}:${root.ino}`)
          )
            return { block: '项目目录已变化' };
          if (call.name === 'bash') {
            const timeout = call.arguments.timeout ?? 30;
            if (typeof timeout !== 'number' || timeout <= 0 || timeout > 120)
              return { block: '超时时间必须大于 0 且不超过 120 秒' };
            return { arguments: { ...call.arguments, timeout } };
          }
          const path = call.arguments.path;
          if (!relativeFile(path)) return { block: '不允许访问此路径' };
          try {
            await checkFile(projectRoot, path, call.name === 'write');
          } catch {
            return { block: '文件不可用，仅允许项目内普通 UTF-8 文本文件' };
          }
        },
      }),
    ],
  });
}
