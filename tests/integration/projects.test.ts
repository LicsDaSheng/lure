import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects } from '../../src/main/repositories';
import { ProjectService } from '../../src/main/services/projects';
import { temp } from '../fixtures/temp';

test('原生选择的目录持久化并按规范路径去重，取消不写入', async () => {
  const root = temp();
  const folder = join(root, '示例项目');
  const alias = join(root, '同一目录');
  mkdirSync(folder);
  symlinkSync(folder, alias, 'junction');
  const pick = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(folder)
    .mockResolvedValueOnce(alias);
  const db = openApp(root);
  try {
    const service = new ProjectService(new Projects(db), pick);
    await expect(service.open()).resolves.toBeNull();
    expect(service.list()).toEqual([]);
    const project = await service.open();
    expect(project).toMatchObject({ name: '示例项目' });
    expect(await service.open()).toEqual(project);
    expect(service.list()).toEqual([project]);
  } finally {
    db.close();
  }
  const reopened = openApp(root);
  try {
    expect(new Projects(reopened).list()).toHaveLength(1);
  } finally {
    reopened.close();
  }
});

test('不能添加普通文件或已消失的目录，并且不会开启第二个选择器', async () => {
  const root = temp();
  const file = join(root, 'file');
  writeFileSync(file, 'fixture');
  let choose: (path: string) => void = () => {};
  const pick = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          choose = resolve;
        }),
    )
    .mockResolvedValueOnce(join(root, 'absent'));
  const db = openApp(root);
  try {
    const service = new ProjectService(new Projects(db), pick);
    const opening = service.open();
    await expect(service.open()).rejects.toThrow('busy');
    choose(file);
    await expect(opening).rejects.toThrow('unavailable');
    await expect(service.open()).rejects.toThrow('unavailable');
    expect(service.list()).toEqual([]);
    expect(pick).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
