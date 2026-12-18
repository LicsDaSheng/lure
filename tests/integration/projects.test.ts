import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects, Sessions } from '../../src/main/repositories';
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

test('归档只变更项目状态，重启后重新添加同一目录沿用原项目和对话', async () => {
  const root = temp();
  const folder = temp();
  const file = join(folder, 'note.txt');
  writeFileSync(file, '保留内容');
  const db = openApp(root);
  const service = new ProjectService(new Projects(db), async () => folder);
  const project = await service.open();
  if (!project) throw Error('未添加项目');
  try {
    const sessions = new Sessions(db);
    sessions.create('sid', project.id, '之前的对话');
    const before = db.prepare('SELECT * FROM projects').get();
    const history = sessions.list(project.id);
    service.setStatus(project.id, 'archived');
    expect(db.prepare('SELECT * FROM projects').get()).toEqual({
      ...before,
      status: 'archived',
    });
    expect(sessions.list(project.id)).toEqual(history);
    expect(readFileSync(file, 'utf8')).toBe('保留内容');
  } finally {
    db.close();
  }
  const reopened = openApp(root);
  try {
    const service = new ProjectService(
      new Projects(reopened),
      async () => folder,
    );
    expect(service.list()).toEqual([]);
    expect(service.list('archived')).toEqual([project]);
    expect(await service.open()).toEqual(project);
    expect(service.list()).toEqual([project]);
    expect(service.list('archived')).toEqual([]);
    expect(new Sessions(reopened).summaries()).toEqual([
      {
        id: 'sid',
        projectId: project.id,
        title: '之前的对话',
        updated: expect.any(Number),
      },
    ]);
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
