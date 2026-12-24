import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { developmentRoot } from '../../src/main/data-root';
import { migrate, migrations, openApp } from '../../src/main/database';
import { materials } from '../../src/main/database/migrations/008';
import { agentKnowledge } from '../../src/main/database/migrations/009';
import { ModelRepository } from '../../src/main/models/repository';
import { Projects, Sessions, Settings } from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import { temp } from '../fixtures/temp';

test('首次迁移、外键、路径去重、重开与主题保存', () => {
  const dir = temp();
  const db = openApp(dir);
  try {
    const s = new Settings(db);
    expect(s.get()).toEqual({
      theme: 'light',
      transcriptDetail: 1,
      agentKnowledge: true,
    });
    s.update({ agentKnowledge: false });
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
      agentKnowledge: false,
    });
    expect(new Sessions(reopened).get('a', 'sid')?.stopReason).toBe(
      'heartbeat_timeout',
    );
    expect(
      reopened.prepare('select * from schema_migrations').all(),
    ).toHaveLength(migrations.length);
  } finally {
    reopened.close();
  }
});
test('012 升级保留凭据密文、版本与过期时间，不自动连接已断开的网关', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 12));
    db.exec(`
      INSERT INTO model_providers(id,kind,name,base_url,created_at,updated_at) VALUES
      ('gateway','openai_compatible','网关','https://gateway.example',1,1),
      ('offline','openai_compatible','断开','https://offline.example',1,1),
      ('codex','openai_codex','Codex',NULL,1,1);
      INSERT INTO model_provider_credentials VALUES
      ('gateway','api_key',X'00FF',5,NULL,3), ('codex','oauth',X'00FE',2,999,4);
      INSERT INTO provider_models(provider_id,model_id,name,is_manual,enabled)
      VALUES('gateway','manual','手动',1,0);
    `);
    const rows = () =>
      db
        .prepare(
          'SELECT * FROM model_provider_credentials ORDER BY provider_id',
        )
        .all();
    const before = rows();
    migrate(db);
    expect(rows()).toEqual(before);
    expect(db.prepare('SELECT * FROM provider_models').get()).toMatchObject({
      model_id: 'manual',
      reported_vision: null,
      vision_override: null,
    });
    expect(new ModelRepository(db).models('gateway')).toMatchObject([
      { id: 'manual', manual: true, enabled: false },
    ]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('013 升级分离目录和偏好，保留原开关及旧网关自动启用新模型的行为', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 13));
    db.exec(`
      INSERT INTO model_providers(id,kind,name,base_url,created_at,updated_at)
        VALUES ('gateway','openai_compatible','网关','https://gateway.example',1,1);
      INSERT INTO provider_models(provider_id,model_id,name,is_manual,source,enabled) VALUES
        ('gateway','a','手动',1,NULL,0), ('gateway','b','远程',0,'remote',1);
    `);
    migrate(db);
    const repo = new ModelRepository(db);
    repo.publish('gateway', 1, 'remote', [
      { id: 'b', name: '远程' },
      { id: 'c', name: '新增' },
    ]);
    expect(repo.models('gateway')).toMatchObject([
      { id: 'a', manual: true, enabled: false },
      { id: 'b', source: 'remote', enabled: true },
      { id: 'c', source: 'remote', enabled: true },
    ]);
    repo.remove('gateway');
    expect(
      db.prepare('SELECT * FROM provider_model_preferences').all(),
    ).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('重开只迁移了视觉字段的 014 开发库，补齐模型偏好并保留原数据', () => {
  const root = temp();
  const old = new DatabaseSync(join(root, 'app.sqlite'));
  try {
    migrate(old, [
      ...migrations.slice(0, 13),
      `ALTER TABLE provider_models ADD COLUMN reported_vision INTEGER CHECK(reported_vision IN (0,1));
       ALTER TABLE provider_models ADD COLUMN vision_override INTEGER CHECK(vision_override IN (0,1));`,
    ]);
    old.exec(`
      INSERT INTO model_providers(id,kind,name,base_url,created_at,updated_at)
        VALUES ('gateway','openai_compatible','网关','https://gateway.example',1,1);
      INSERT INTO model_provider_credentials VALUES ('gateway','api_key',X'00FF',5,NULL,3);
      INSERT INTO provider_models(provider_id,model_id,name,is_manual,source,enabled,reported_vision,vision_override) VALUES
        ('gateway','a','手动',1,NULL,0,NULL,1), ('gateway','b','远程',0,'remote',1,1,0);
    `);
  } finally {
    old.close();
  }
  const db = openApp(root);
  try {
    const repo = new ModelRepository(db);
    expect(repo.models('gateway')).toMatchObject([
      { id: 'a', manual: true, enabled: false },
      { id: 'b', source: 'remote', enabled: true },
    ]);
    expect(repo.credential('gateway')).toMatchObject({
      encrypted: Uint8Array.of(0, 255),
      version: 5,
    });
    expect(
      db
        .prepare(
          'SELECT reported_vision,vision_override FROM provider_models ORDER BY model_id',
        )
        .all(),
    ).toEqual([
      { reported_vision: null, vision_override: 1 },
      { reported_vision: 1, vision_override: 0 },
    ]);
    expect(repo.setModelEnabled('gateway', 'a', true)).toBe(1);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
  const reopened = openApp(root);
  try {
    expect(new ModelRepository(reopened).models('gateway')).toMatchObject([
      { id: 'a', enabled: true, visionOverride: true },
      { id: 'b', enabled: true, reportedVision: true, visionOverride: false },
    ]);
  } finally {
    reopened.close();
  }
});

test('已有模型偏好的 014 库升级不重置网关的勾选项和默认启用策略', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 14));
    const repo = new ModelRepository(db);
    repo.save(
      {
        id: 'gateway',
        kind: 'openai_compatible',
        name: '网关',
        baseUrl: 'https://gateway.example',
      },
      undefined,
      [],
      ['a'],
    );
    migrate(db);
    repo.publish('gateway', 1, 'remote', [
      { id: 'a', name: '已勾选' },
      { id: 'b', name: '新增' },
    ]);
    expect(repo.models('gateway')).toMatchObject([
      { id: 'a', enabled: true },
      { id: 'b', enabled: false },
    ]);
  } finally {
    db.close();
  }
});

test.each([
  { reported_vision: null, vision_override: null },
  { reported_vision: 1, vision_override: 0 },
  { reported_vision: 1, vision_override: null },
  { reported_vision: null, vision_override: 0 },
])('015 升级只补齐缺失的视觉字段，保留已有值和勾选偏好（%j）', (vision) => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 15));
    db.exec(`
      INSERT INTO model_providers(id,kind,name,base_url,auto_enable_models,created_at,updated_at)
        VALUES ('gateway','openai_compatible','网关','https://gateway.example',0,1,1);
      INSERT INTO provider_models(provider_id,model_id,name,source) VALUES
        ('gateway','a','已勾选','remote'), ('gateway','b','未勾选','remote');
      INSERT INTO provider_model_preferences VALUES ('gateway','a',1);
    `);
    for (const [column, value] of Object.entries(vision)) {
      if (value === null) continue;
      db.exec(
        `ALTER TABLE provider_models ADD COLUMN ${column} INTEGER CHECK(${column} IN (0,1))`,
      );
      db.prepare(
        `UPDATE provider_models SET ${column}=? WHERE model_id='a'`,
      ).run(value);
    }
    migrate(db);
    expect(
      db
        .prepare(
          "SELECT reported_vision,vision_override FROM provider_models WHERE model_id='a'",
        )
        .get(),
    ).toEqual(vision);
    expect(new ModelRepository(db).models('gateway')).toMatchObject([
      { id: 'a', enabled: true },
      { id: 'b', enabled: false },
    ]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('旧 Skills 014 开发库重开时保留技能策略，补齐模型偏好和视觉字段', () => {
  const root = temp();
  const old = new DatabaseSync(join(root, 'app.sqlite'));
  try {
    migrate(old, [
      ...migrations.slice(0, 13),
      `ALTER TABLE settings ADD COLUMN skillPolicy TEXT NOT NULL DEFAULT '{"user":true,"project":false,"roam":false}' CHECK(json_valid(skillPolicy));
       ALTER TABLE projects ADD COLUMN skillOverrides TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(skillOverrides));`,
    ]);
    const projects = new Projects(old);
    projects.add('project', root, '旧项目');
    projects.skills(undefined, { user: false });
    projects.skills('project', { project: true });
    old.exec(`
      INSERT INTO model_providers(id,kind,name,base_url,created_at,updated_at)
        VALUES ('gateway','openai_compatible','网关','https://gateway.example',1,1);
      INSERT INTO provider_models(provider_id,model_id,name,is_manual,enabled)
        VALUES ('gateway','a','手动',1,0);
    `);
  } finally {
    old.close();
  }
  const db = openApp(root);
  try {
    expect(new Projects(db).skills('project')).toEqual({
      global: { user: false, project: false, roam: false },
      overrides: { project: true },
      effective: { user: false, project: true, roam: false },
    });
    expect(new ModelRepository(db).models('gateway')).toMatchObject([
      { id: 'a', enabled: false },
    ]);
    expect(db.prepare('SELECT * FROM provider_models').get()).toMatchObject({
      reported_vision: null,
      vision_override: null,
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('016 升级为存量项目补齐默认技能策略，未覆盖的字段继承全局设置', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 16));
    const projects = new Projects(db);
    projects.add('project', temp(), '旧项目');
    migrate(db);
    const defaults = { user: true, project: false, roam: false };
    expect(projects.skills('project')).toEqual({
      global: defaults,
      overrides: {},
      effective: defaults,
    });
    projects.skills(undefined, { user: false });
    expect(projects.skills('project').effective.user).toBe(false);
  } finally {
    db.close();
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
test('007 存量库升级中断回滚，重开恢复到 011 且保留会话和工作区', () => {
  const root = temp();
  const db = new DatabaseSync(join(root, 'app.sqlite'));
  migrate(db, migrations.slice(0, 7));
  try {
    const projects = new Projects(db);
    projects.add('project', root, '旧项目');
    new Sessions(db).create('chat', 'project', '原会话');
    expect(() =>
      migrate(db, [...Array<string>(7).fill(''), `${materials} invalid;`]),
    ).toThrow();
    expect(
      db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,
    ).toBe(7);
    expect(
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='materials'").get(),
    ).toBeUndefined();
  } finally {
    db.close();
  }
  const reopened = openApp(root);
  try {
    expect(
      reopened.prepare('PRAGMA integrity_check').get()?.integrity_check,
    ).toBe('ok');
    expect(reopened.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(new Sessions(reopened).get('project', 'chat')).toMatchObject({
      workspaceId: 'project',
      title: '原会话',
    });
    expect(
      reopened.prepare('SELECT count(*) AS n FROM current_materials').get()?.n,
    ).toBe(0);
  } finally {
    reopened.close();
  }
});

test('008 升级失败回滚，重开 011 默认启用全局检索，不从旧正文生成摘要', () => {
  const root = temp(),
    db = new DatabaseSync(join(root, 'app.sqlite')),
    projectId = crypto.randomUUID();
  try {
    migrate(db, migrations.slice(0, 8));
    new Projects(db).add(projectId, root, '旧项目');
    db.prepare(
      "INSERT INTO materials(id,version,title,body,applicability,tags,pinned,removed,author,created,updated) VALUES(?,1,'原结论','旧正文','旧条件','',0,0,'user',1,1)",
    ).run(crypto.randomUUID());
    expect(() =>
      migrate(db, [...Array<string>(8).fill(''), `${agentKnowledge} invalid;`]),
    ).toThrow();
    expect(() => db.prepare('SELECT agentKnowledge FROM projects')).toThrow();
    expect(() => db.prepare('SELECT abstract FROM materials')).toThrow();
  } finally {
    db.close();
  }
  const reopened = openApp(root);
  try {
    const library = new Library(reopened);
    expect(new Settings(reopened).get().agentKnowledge).toBe(true);
    expect(() =>
      reopened.prepare('SELECT agentKnowledge FROM projects'),
    ).toThrow();
    expect(
      library.run({
        projectId,
        kind: 'knowledge',
        input: { action: 'search', query: '', page: 0 },
      }).items,
    ).toMatchObject([
      { title: '原结论', body: '旧正文', version: 1, abstract: '' },
    ]);
    expect(
      reopened.prepare('PRAGMA integrity_check').get()?.integrity_check,
    ).toBe('ok');
    expect(reopened.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    reopened.close();
  }
});

function createNewerDatabase(dir: string) {
  const db = openApp(dir);
  try {
    db.prepare('INSERT INTO schema_migrations VALUES(?,0)').run(
      migrations.length + 1,
    );
  } finally {
    db.close();
  }
}

test('开发工作树的数据库和会话按检出路径隔离，不改动主检出的高版本库', () => {
  const home = temp();
  const main = temp();
  const shared = join(home, '.lure-dev');
  expect(developmentRoot(home, main)).toBe(shared);
  mkdirSync(join(main, '.git'));
  expect(developmentRoot(home, main)).toBe(shared);
  createNewerDatabase(shared);
  const original = readFileSync(join(shared, 'app.sqlite'));

  const checkout = temp();
  const other = temp();
  for (const dir of [checkout, other]) {
    writeFileSync(join(dir, '.git'), 'gitdir: ../repo/.git/worktrees/dev');
  }
  const first = developmentRoot(home, checkout);
  const second = developmentRoot(home, other);
  expect(first).not.toBe(second);
  expect(first).not.toBe(shared);
  const local = openApp(first);
  try {
    new Settings(local).update({ theme: 'dark' });
    writeFileSync(join(first, 'sessions', 'marker'), 'local');
  } finally {
    local.close();
  }
  const alias = join(home, 'alias');
  symlinkSync(checkout, alias, 'junction');
  const reopened = openApp(developmentRoot(home, alias));
  const sibling = openApp(second);
  try {
    expect(new Settings(reopened).get().theme).toBe('dark');
    expect(new Settings(sibling).get().theme).toBe('light');
    expect(existsSync(join(second, 'sessions', 'marker'))).toBe(false);
    expect(readFileSync(join(shared, 'app.sqlite')).equals(original)).toBe(
      true,
    );
  } finally {
    reopened.close();
    sibling.close();
  }
});

test('不打开高版本的应用库', () => {
  const dir = temp();
  createNewerDatabase(dir);
  expect(() => openApp(dir)).toThrow(
    `不支持的数据库版本：当前为 ${migrations.length + 1}，此版本最高支持 ${migrations.length}`,
  );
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
      'machines',
      'material_heads',
      'material_operations',
      'material_scopes',
      'material_tags',
      'materials',
      'model_provider_credentials',
      'model_providers',
      'note_access',
      'note_citations',
      'projects',
      'provider_model_preferences',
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
      agentKnowledge: true,
    });
    expect(new Projects(db).list()).toEqual([
      { id: 'old', path: dir, name: '原项目' },
    ]);
    expect(new Sessions(db).summaries()).toEqual([
      { id: 'session', projectId: 'old', title: '旧对话', updated: 1 },
    ]);
  } finally {
    db.close();
  }
});

test('010 升级可读出 NUL 后的旧正文，搜索只命中当前版本', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, migrations.slice(0, 10));
    const projectId = crypto.randomUUID(),
      id = crypto.randomUUID();
    new Projects(db).add(projectId, '/a', '旧项目');
    const insert = db.prepare(
      "INSERT INTO materials(id,version,scope,origin,title,body,applicability,tags,pinned,removed,author,created,updated) VALUES(?,?,?,?,'原结论',?,'','旧标签',0,0,'user',1,1)",
    );
    insert.run(id, 1, projectId, projectId, 'old');
    insert.run(id, 2, projectId, projectId, '\0left\0right\r\nend');
    migrate(db);
    const run = (query: string) =>
      new Library(db).run({
        projectId,
        kind: 'note',
        input: { action: 'search', page: 0, query },
      });
    expect(run('old').total).toBe(0);
    expect(run('right').items[0]?.body).toBe('�left�right\nend');
    expect(run('right').tags).toEqual(['旧标签']);
  } finally {
    db.close();
  }
});
