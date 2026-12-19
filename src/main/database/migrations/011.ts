import type { DatabaseSync } from 'node:sqlite';

export function notebook(db: DatabaseSync) {
  // Read as bytes: node:sqlite may truncate TEXT at the first NUL.
  for (const column of ['title', 'body', 'tags', 'abstract', 'applicability']) {
    const rows = db
      .prepare(
        `SELECT rowid,CAST(${column} AS BLOB) AS data FROM materials WHERE instr(${column},char(0))>0`,
      )
      .all();
    const repair = db.prepare(`UPDATE materials SET ${column}=? WHERE rowid=?`);
    for (const { rowid, data } of rows) {
      if (data instanceof Uint8Array && typeof rowid === 'number')
        repair.run(Buffer.from(data).toString().replaceAll('\0', '�'), rowid);
    }
  }
  db.exec(`
 UPDATE materials SET body=replace(replace(body,char(13)||char(10),char(10)),char(13),char(10)) WHERE instr(body,char(13))>0;
 CREATE TABLE note_citations(id TEXT NOT NULL,version INTEGER NOT NULL,sessionId TEXT NOT NULL,
 offset INTEGER NOT NULL,size INTEGER NOT NULL,created INTEGER NOT NULL,queued INTEGER NOT NULL,
 FOREIGN KEY(id,version) REFERENCES materials(id,version) ON DELETE CASCADE) STRICT;
 CREATE INDEX citations_by_note ON note_citations(id,created DESC);
 CREATE TABLE note_access(project TEXT PRIMARY KEY REFERENCES projects(id),mode TEXT NOT NULL CHECK(mode IN ('off','read','create','write'))) STRICT;
 CREATE TABLE material_scopes(scope TEXT PRIMARY KEY,revision INTEGER NOT NULL,bytes INTEGER NOT NULL) STRICT;
 INSERT INTO material_scopes SELECT coalesce(scope,''),count(*),sum(length(CAST(body AS BLOB))) FROM materials GROUP BY scope;
 CREATE TABLE material_operations(operation TEXT PRIMARY KEY,fingerprint TEXT,id TEXT NOT NULL,version INTEGER NOT NULL) STRICT;
 INSERT INTO material_operations SELECT operation,fingerprint,id,version FROM materials WHERE operation IS NOT NULL;
 CREATE TABLE material_heads(id TEXT PRIMARY KEY,version INTEGER NOT NULL,scope TEXT,removed INTEGER NOT NULL,pinned INTEGER NOT NULL,updated INTEGER NOT NULL,search TEXT NOT NULL,
 FOREIGN KEY(id,version) REFERENCES materials(id,version)) STRICT;
 CREATE INDEX heads_by_scope ON material_heads(scope, removed,pinned DESC,updated DESC,id);
 CREATE TABLE material_tags(id TEXT REFERENCES material_heads(id) ON DELETE CASCADE, tag TEXT,PRIMARY KEY(id,tag)) STRICT;
 CREATE INDEX tags_by_name ON material_tags(tag,id);
 CREATE VIEW material_index AS SELECT id,version,scope,removed,pinned,updated,
 lower(title||char(10)||body||char(10)||tags||char(10)||applicability||char(10)||abstract) AS search FROM materials;
 CREATE TRIGGER tag_head AFTER INSERT ON material_heads BEGIN
 INSERT OR IGNORE INTO material_tags SELECT NEW.id,trim(j.value) FROM materials m,
 json_each('['||replace(replace(json_quote(m.tags),'，',','),',','","')||']') j
 WHERE m.id=NEW.id AND m.version=NEW.version AND trim(j.value)<>'';
 END;
 INSERT INTO material_heads SELECT i.* FROM (SELECT id,max(version) AS version FROM materials GROUP BY id) latest JOIN material_index i USING(id,version);
 DROP VIEW current_materials;
 -- Filter scopes and versions in the heads index before loading bodies.
 CREATE VIEW current_materials AS
 SELECT h.id,h.version,h.scope,m.origin,m.source,m.title,m.body,m.applicability,
        m.tags,h.pinned,h.removed,m.author,m.created,h.updated,m.operation,m.fingerprint,m.abstract
 FROM material_heads h CROSS JOIN materials m ON m.id=h.id AND m.version=h.version;
 CREATE TRIGGER index_material AFTER INSERT ON materials BEGIN
 DELETE FROM material_heads WHERE id=NEW.id;
 INSERT INTO material_heads SELECT * FROM material_index WHERE id=NEW.id AND version=NEW.version;
 INSERT INTO material_operations SELECT NEW.operation,NEW.fingerprint,NEW.id,NEW.version WHERE NEW.operation IS NOT NULL;
 INSERT INTO material_scopes VALUES(coalesce(NEW.scope,''),1,length(CAST(NEW.body AS BLOB)))
 ON CONFLICT(scope) DO UPDATE SET revision=revision+1,bytes=bytes+excluded.bytes;
 END;
 `);
}
