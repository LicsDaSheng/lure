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
import { machines } from './migrations/012';
import { optionalApiKey } from './migrations/013';
import { modelPreferences } from './migrations/014';
import { reconcileModelPreferences } from './migrations/015';
import { modelVision } from './migrations/016';
import { skills } from './migrations/017';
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
  machines,
  optionalApiKey,
  modelPreferences,
  reconcileModelPreferences,
  modelVision,
  skills,
];
export class DatabaseVersionError extends Error {}

export function migrate(db: DatabaseSync, steps = migrations) {
  // SQLite 变更唯一键需重建父表，禁止中途级联删除；提交前完整检查所有引用。
  const foreignKeys =
    db.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1;
  if (foreignKeys) db.exec('PRAGMA foreign_keys=OFF');
  try {
    transaction(db, () => {
      db.exec(
        'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied INTEGER NOT NULL) STRICT',
      );
      const versions = db
        .prepare('SELECT version FROM schema_migrations ORDER BY version')
        .all();
      if (versions.some((v, i) => v.version !== i + 1))
        throw new DatabaseVersionError('不支持的数据库版本：迁移记录不连续。');
      if (versions.length > steps.length)
        throw new DatabaseVersionError(
          `不支持的数据库版本：当前为 ${versions.length}，此版本最高支持 ${steps.length}。请使用较新的 Lure 打开。`,
        );
      steps.forEach((sql, i) => {
        if (i < versions.length) return;
        if (typeof sql === 'string') db.exec(sql);
        else sql(db);
        db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(
          i + 1,
          Date.now(),
        );
      });
      if (
        versions.length < steps.length &&
        db.prepare('PRAGMA foreign_key_check').get()
      )
        throw Error('迁移后外键不完整');
    });
  } finally {
    if (foreignKeys) db.exec('PRAGMA foreign_keys=ON');
  }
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
