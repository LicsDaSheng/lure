import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects, Sessions } from '../../src/main/repositories';
import { FileService } from '../../src/main/services/files';
import { WorkspaceService } from '../../src/main/services/workspaces';
import { command } from '../../src/shared/ipc';
import { temp } from '../fixtures/temp';

function fixture() {
  const root = realpathSync(temp());
  const path = join(root, '项目');
  mkdirSync(path);
  const projectId = crypto.randomUUID();
  const scope = { projectId, workspaceId: projectId };
  const db = openApp(join(root, 'data'));
  const projects = new Projects(db);
  projects.add(projectId, path, '项目');
  const notify = vi.fn();
  const files = new FileService(
    new WorkspaceService(root, projects, new Sessions(db)),
    notify,
  );
  return {
    path,
    root,
    files,
    scope,
    notify,
    close: async () => {
      await files.stop();
      db.close();
    },
  };
}
test('只读文件接口拒绝绝对路径、目录穿越、未知工作区和越界链接', async () => {
  const { path, root, files, scope, close } = fixture();
  try {
    for (const relative of [
      '/etc/config',
      '../hidden',
      'a/../secret',
      'C:/b',
      'a\\b',
      'a//b',
      'a\0b',
      '',
    ])
      expect(
        command.safeParse({
          op: 'files.run',
          requestId: crypto.randomUUID(),
          params: { ...scope, action: 'read', path: relative },
        }).success,
      ).toBe(false);
    writeFileSync(join(root, 'secret'), 'outside');
    symlinkSync(root, join(path, 'link'), 'junction');
    await expect(
      files.run({ ...scope, action: 'read', path: 'link/secret' }),
    ).rejects.toThrow();
    await expect(
      files.run({ ...scope, action: 'list', path: 'link' }),
    ).rejects.toThrow();
    await expect(
      files.run({
        ...scope,
        workspaceId: crypto.randomUUID(),
        action: 'list',
        path: '',
      }),
    ).rejects.toThrow();
    expect(
      await files.run({ ...scope, action: 'search', query: 'secret' }),
    ).toMatchObject({ entries: [] });
  } finally {
    await close();
  }
});
test('目录懒加载、项目文件名搜索、UTF-8 预览及二进制和大文件保护', async () => {
  const { path, files, scope, close } = fixture();
  try {
    mkdirSync(join(path, '子目录'));
    writeFileSync(join(path, '子目录', 'A.ts'), '文本');
    writeFileSync(join(path, 'b.bin'), 'a\0b');
    writeFileSync(join(path, 'large'), Buffer.alloc(2 * 1024 * 1024));
    const root = await files.run({ ...scope, action: 'list', path: '' });
    expect(root).toMatchObject({
      entries: [
        { path: '子目录', directory: true },
        { path: 'b.bin' },
        { path: 'large' },
      ],
    });
    expect(
      await files.run({ ...scope, action: 'search', query: 'a.TS' }),
    ).toMatchObject({ entries: [{ path: '子目录/A.ts' }] });
    expect(
      await files.run({ ...scope, action: 'read', path: '子目录/A.ts' }),
    ).toMatchObject({ text: '文本' });
    expect(
      await files.run({ ...scope, action: 'read', path: 'b.bin' }),
    ).toMatchObject({ reason: 'binary' });
    expect(
      await files.run({ ...scope, action: 'read', path: 'large' }),
    ).toMatchObject({ reason: 'large' });
  } finally {
    await close();
  }
});
test('文件变更通知与当前监听令牌绑定，迟到的注销不影响新订阅', async () => {
  const { path, files, scope, notify, close } = fixture();
  try {
    const token = crypto.randomUUID();
    await files.run({ ...scope, action: 'watch', token });
    await files.run({ action: 'stop', token: crypto.randomUUID() });
    writeFileSync(join(path, 'changed.md'), 'new');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(token), {
      timeout: 4500,
    });
    await files.run({ action: 'stop', token });
  } finally {
    await close();
  }
});
