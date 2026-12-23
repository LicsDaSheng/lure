// 无需认证与断开连接（无凭据记录）是两种状态。旧凭据逐字节迁移，不经密钥存储。
export const optionalApiKey = `
CREATE TABLE provider_auth (
  provider_id TEXT PRIMARY KEY REFERENCES model_providers(id) ON DELETE CASCADE,
  auth_type TEXT NOT NULL CHECK(auth_type IN ('oauth','api_key','none')),
  encrypted_payload BLOB,
  credential_version INTEGER NOT NULL DEFAULT 1 CHECK(credential_version > 0),
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK((auth_type = 'none') = (encrypted_payload IS NULL)),
  CHECK((auth_type = 'oauth') = (expires_at IS NOT NULL))
) STRICT;
INSERT INTO provider_auth SELECT provider_id,auth_type,encrypted_payload,credential_version,expires_at,updated_at FROM model_provider_credentials;
DROP TABLE model_provider_credentials;
ALTER TABLE provider_auth RENAME TO model_provider_credentials;
`;
