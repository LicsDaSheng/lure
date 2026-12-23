// 目录只记录主进程确认过的模型和手动项。偏好可在首次刷新前设置，换密钥清空目录时也保留。
export const modelPreferences = `
ALTER TABLE model_providers ADD COLUMN auto_enable_models INTEGER NOT NULL DEFAULT 1 CHECK(auto_enable_models IN (0,1));
CREATE TABLE provider_model_preferences (
  provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(provider_id,model_id)
) STRICT;
INSERT INTO provider_model_preferences SELECT provider_id,model_id,enabled FROM provider_models WHERE enabled=0;
ALTER TABLE provider_models DROP COLUMN enabled;
`;
