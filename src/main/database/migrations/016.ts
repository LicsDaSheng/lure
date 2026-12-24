import type { DatabaseSync } from 'node:sqlite';

// 另一版 014 已写入视觉数据，逐列补齐。NULL 分别表示网关未声明图片输入能力、用户未覆盖自动判断。
export function modelVision(db: DatabaseSync) {
  const hasColumn = db.prepare(
    "SELECT 1 FROM pragma_table_info('provider_models') WHERE name=?",
  );
  for (const column of ['reported_vision', 'vision_override']) {
    if (hasColumn.get(column)) continue;
    db.exec(
      `ALTER TABLE provider_models ADD COLUMN ${column} INTEGER CHECK(${column} IN (0,1))`,
    );
  }
}
