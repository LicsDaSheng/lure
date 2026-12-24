import type { DatabaseSync } from 'node:sqlite';

// 旧版 Skills 工作树曾在 014 写入来源策略，逐列补齐以保留已有设置。
export function skills(db: DatabaseSync) {
  const hasColumn = db.prepare(
    'SELECT 1 FROM pragma_table_info(?) WHERE name=?',
  );
  if (!hasColumn.get('settings', 'skillPolicy'))
    db.exec(
      `ALTER TABLE settings ADD COLUMN skillPolicy TEXT NOT NULL DEFAULT '{"user":true,"project":false,"roam":false}' CHECK(json_valid(skillPolicy))`,
    );
  if (!hasColumn.get('projects', 'skillOverrides'))
    db.exec(
      `ALTER TABLE projects ADD COLUMN skillOverrides TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(skillOverrides))`,
    );
}
