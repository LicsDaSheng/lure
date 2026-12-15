export const modelManagement = `
CREATE TABLE model_providers (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('openai_codex','deepseek','openai_compatible')),
  name TEXT NOT NULL,
  base_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  config_revision INTEGER NOT NULL DEFAULT 1 CHECK(config_revision > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((kind = 'openai_codex') = (base_url IS NULL))
) STRICT;
CREATE UNIQUE INDEX model_provider_presets ON model_providers(kind) WHERE kind <> 'openai_compatible';
CREATE TABLE model_provider_credentials (
  provider_id TEXT PRIMARY KEY REFERENCES model_providers(id) ON DELETE CASCADE,
  auth_type TEXT NOT NULL CHECK(auth_type IN ('oauth','api_key')),
  encrypted_payload BLOB NOT NULL,
  credential_version INTEGER NOT NULL DEFAULT 1 CHECK(credential_version > 0),
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK((auth_type = 'oauth') = (expires_at IS NOT NULL))
) STRICT;
CREATE TABLE provider_models (
  provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK(is_manual IN (0,1)),
  source TEXT CHECK(source IN ('sdk','remote')),
  missing INTEGER NOT NULL DEFAULT 0 CHECK(missing IN (0,1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  last_seen_at INTEGER,
  PRIMARY KEY (provider_id, model_id),
  CHECK(is_manual = 1 OR source IS NOT NULL)
) STRICT;`;
