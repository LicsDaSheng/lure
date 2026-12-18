// Append only. NULL scope is reserved for user-approved global knowledge.
export const materials = `
CREATE TABLE materials(
  id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
  scope TEXT REFERENCES projects(id), origin TEXT REFERENCES projects(id), source TEXT,
  title TEXT NOT NULL, body TEXT NOT NULL, applicability TEXT NOT NULL,
  tags TEXT NOT NULL, pinned INTEGER NOT NULL, removed INTEGER NOT NULL,
  author TEXT NOT NULL CHECK(author IN ('user','agent')), created INTEGER NOT NULL, updated INTEGER NOT NULL,
  operation TEXT UNIQUE, fingerprint TEXT,
  CHECK(scope IS NOT NULL OR (author='user' AND length(applicability)>0)),
  CHECK(scope IS NULL OR scope=origin),
  PRIMARY KEY(id,version)
) STRICT;
CREATE INDEX materials_by_scope ON materials(scope, removed, pinned DESC, updated DESC, id);
CREATE VIEW current_materials AS SELECT * FROM materials m WHERE NOT EXISTS
 (SELECT 1 FROM materials newer WHERE newer.id=m.id AND newer.version>m.version);
`;
