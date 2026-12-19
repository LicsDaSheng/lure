import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initial } from './migrations/001';
import { modelManagement } from './migrations/002';
import { networkProxy } from './migrations/003';
import { projectArchive } from './migrations/004';
import { sessionStopReason } from './migrations/005';
import { transcriptDetail } from './migrations/006';
import { workspaces } from './migrations/007';
import { materials } from './migrations/008';
import { agentKnowledge } from './migrations/009';
import { globalKnowledge } from './migrations/010';
import { notebook } from './migrations/011';
export function transaction<T>(db: DatabaseSync, work: () => T) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export const migrations = [
  initial,
  modelManagement,
  networkProxy,
  projectArchive,
  sessionStopReason,
  transcriptDetail,
  workspaces,
  materials,
  agentKnowledge,
  globalKnowledge,
  notebook,
];
export function migrate(db: DatabaseSync, steps = migrations) {
  transaction(db, () => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied INTEGER NOT NULL) STRICT',
    );
    const versions = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all();
    if (
      versions.length > steps.length ||
      versions.some((v, i) => v.version !== i + 1)
    )
      throw Error('不支持的数据库版本');
    steps.forEach((sql, i) => {
      if (i < versions.length) return;
      if (typeof sql === 'string') db.exec(sql);
      else sql(db);
      db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(
        i + 1,
        Date.now(),
      );
    });
  });
}
export function openApp(root: string) {
  for (const dir of ['sessions', 'logs', 'cache'])
    mkdirSync(join(root, dir), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(root, 'app.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys=ON');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
