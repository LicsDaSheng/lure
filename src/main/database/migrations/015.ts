import type { DatabaseSync } from 'node:sqlite';
import { modelPreferences } from './014';

// 不同工作树共用开发库。另一版 014 只添加了视觉字段，开关仍在 provider_models.enabled。
// 用旧列识别尚未迁移的库，避免重置已经按模型勾选的偏好。
export function reconcileModelPreferences(db: DatabaseSync) {
  const legacy = db
    .prepare(
      "SELECT 1 FROM pragma_table_info('provider_models') WHERE name='enabled'",
    )
    .get();
  if (legacy) db.exec(modelPreferences);
}
