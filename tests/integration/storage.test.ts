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
    expect(s.get()).toEqual({ theme: 'light', transcriptDetail: 1 });
    s.update({ transcriptDetail: 4 });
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
    sessions.setStopReason('sid', 'heartbeat_timeout');
    expect(sessions.list('a')).toMatchObject([{ status: 'ready' }]);
  } finally {
    db.close();
  }
  const reopened = openApp(dir);
  try {
    expect(new Settings(reopened).get()).toEqual({
      theme: 'dark',
      transcriptDetail: 4,
    });
    expect(new Sessions(reopened).get('a', 'sid')?.stopReason).toBe(
      'heartbeat_timeout',
    );
    expect(
      reopened.prepare('select * from schema_migrations').all(),
    ).toHaveLength(7);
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
  db.exec('INSERT INTO schema_migrations VALUES(8,0)');
  db.close();
  expect(() => openApp(dir)).toThrow('不支持的数据库版本');
});

test('从初版库原地升级，旧会话绑定项目本地工作区', async () => {
  const { initial } = await import('../../src/main/database/migrations/001');
  const dir = temp();
  const original = new DatabaseSync(join(dir, 'app.sqlite'));
  try {
    migrate(original, [initial]);
    original
      .prepare('INSERT INTO projects VALUES(?,?,?,?,?)')
      .run('old', dir, '原项目', 0, 1);
    original.exec(
      "INSERT INTO sessions VALUES('session','old','旧对话','sessions/session','ready',1)",
    );
    original.exec("UPDATE settings SET theme='dark' WHERE id=1");
  } finally {
    original.close();
  }
  const db = openApp(dir);
  try {
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      'model_provider_credentials',
      'model_providers',
      'projects',
      'provider_models',
      'schema_migrations',
      'sessions',
      'settings',
      'workspaces',
    ]);
    expect(new Sessions(db).get('old', 'session')?.workspaceId).toBe('old');
    expect(new Settings(db).get()).toEqual({
      theme: 'dark',
      transcriptDetail: 1,
    });
    expect(new Projects(db).list()).toEqual([
      { id: 'old', path: dir, name: '原项目' },
    ]);
    expect(new Sessions(db).summaries()).toEqual([
      { id: 'session', projectId: 'old', title: '旧对话' },
    ]);
  } finally {
    db.close();
  }
});
