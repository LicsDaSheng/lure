import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { migrate, openApp } from '../../src/main/database';
import { Projects, Sessions, Settings } from '../../src/main/repositories';
import { temp } from '../fixtures/temp';

test('首次迁移、外键、路径去重、重开与主题保存', () => {
  const dir = temp();
  const db = openApp(dir);
  try {
    const s = new Settings(db);
    expect(s.get()).toEqual({ theme: 'light' });
    s.update({ theme: 'dark' });
    const projects = new Projects(db);
    const sessions = new Sessions(db);
    expect(() => sessions.create('orphan', 'missing', '错误')).toThrow();
    projects.add('a', dir, '项目');
    projects.add('b', dir, '项目');
    expect(projects.list()).toHaveLength(1);
    sessions.create('sid', 'a', '新会话');
    expect(sessions.list('a')).toMatchObject([{ status: 'creating' }]);
    sessions.mark('sid', 'ready');
    expect(sessions.list('a')).toMatchObject([{ status: 'ready' }]);
  } finally {
    db.close();
  }
  const reopened = openApp(dir);
  try {
    expect(new Settings(reopened).get()).toEqual({ theme: 'dark' });
    expect(
      reopened.prepare('select * from schema_migrations').all(),
    ).toHaveLength(1);
  } finally {
    reopened.close();
  }
});
test('迁移失败回滚', () => {
  const db = new DatabaseSync(join(temp(), 'rollback.sqlite'));
  try {
    expect(() => migrate(db, ['create table partial(id); invalid;'])).toThrow();
    expect(
      db.prepare("select name from sqlite_master where name='partial'").get(),
    ).toBeUndefined();
  } finally {
    db.close();
  }
});
test('不打开高版本的应用库', () => {
  const dir = temp();
  const db = openApp(dir);
  db.exec('INSERT INTO schema_migrations VALUES(2,0)');
  db.close();
  expect(() => openApp(dir)).toThrow('不支持的数据库版本');
});
