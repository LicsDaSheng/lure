import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects } from '../../src/main/repositories';
import { parseGitStatus } from '../../src/main/services/git-status';
import { ProjectService } from '../../src/main/services/projects';
import { temp } from '../fixtures/temp';

test('从已登记的子目录读取整个工作树，区分暂存、未暂存和未跟踪文件', async () => {
  const root = realpathSync(temp());
  const folder = join(root, '项目 甲');
  mkdirSync(folder);
  const db = openApp(temp());
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  vi.stubEnv('GIT_CEILING_DIRECTORIES', dirname(root));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-config'));
  try {
    const projects = new ProjectService(new Projects(db), async () => folder);
    const project = await projects.open();
    if (!project) throw Error('未添加项目');
    const read = () => projects.gitStatus(project.id);
    expect(await read()).toEqual({ state: 'not-repository' });
    git('init', '-q', '-b', 'main');
    expect(await read()).toMatchObject({
      state: 'repository',
      branch: 'main',
      changedFiles: 0,
      name: basename(root),
      changes: { staged: 0, unstaged: 0, untracked: 0 },
    });
    git(
      'remote',
      'add',
      'origin',
      'https://user:secret@example.com/team/app.git?token=hidden',
    );
    for (const path of ['file', 'remove', 'old name']) {
      writeFileSync(join(root, path), path);
    }
    git('add', '.');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-qm',
      'base',
    );
    writeFileSync(join(root, 'file'), 'staged');
    writeFileSync(join(folder, 'new'), 'new');
    git('add', '.');
    git('mv', 'old name', 'new name');
    writeFileSync(join(root, 'file'), 'both');
    unlinkSync(join(root, 'remove'));
    writeFileSync(join(folder, 'untracked'), '1');
    writeFileSync(join(folder, 'other'), '2');
    expect(await read()).toEqual({
      state: 'repository',
      name: 'app',
      branch: 'main',
      ahead: 0,
      behind: 0,
      changedFiles: 6,
      changes: {
        modified: 1,
        added: 1,
        deleted: 1,
        renamed: 1,
        conflicted: 0,
        staged: 3,
        unstaged: 2,
        untracked: 2,
      },
    });
  } finally {
    db.close();
    vi.unstubAllEnvs();
  }
});

test('分离 HEAD 使用短提交号；冲突和包含换行符的原路径不会误计为普通改动', () => {
  const result = parseGitStatus(
    [
      '# branch.oid 0123456789abcdef',
      '# branch.head (detached)',
      '# branch.ab +2 -3',
      'u UU N... conflict',
      '2 R. N... new',
      '? old\nname',
    ].join('\0'),
    'demo',
  );
  expect(result).toMatchObject({
    branch: 'HEAD 0123456',
    ahead: 2,
    behind: 3,
    changedFiles: 2,
    changes: {
      conflicted: 1,
      renamed: 1,
      staged: 1,
      unstaged: 0,
      untracked: 0,
    },
  });
});
