import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function developmentRoot(home: string, checkout: string) {
  const root = join(home, '.lure-dev');
  // 主检出的 .git 是目录，linked worktree 的 .git 是文件。不同分支可能有同号但不同内容的迁移。
  const git = lstatSync(join(checkout, '.git'), { throwIfNoEntry: false });
  if (!git?.isFile()) return root;

  // 数据留在仓库外；同一工作树经不同路径启动时仍复用数据库、会话和缓存。
  const id = createHash('sha256')
    .update(realpathSync.native(checkout))
    .digest('hex')
    .slice(0, 16);
  return join(root, 'profiles', id);
}
