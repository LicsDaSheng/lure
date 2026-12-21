import type { DatabaseSync } from 'node:sqlite';
import { type LibraryAction, pageSize } from '../../shared/library';
// Filter only the current heads. Fetch snapshot fields after pagination.
// Keep literal matching for paths, identifiers, punctuation and short queries.
export function searchMaterials(
  db: DatabaseSync,
  scope: string | null,
  input: Extract<LibraryAction, { action: 'search' }>,
) {
  const query = input.query.trim(),
    removed = Number(!!input.removed);
  const args = [
    scope,
    removed,
    ...(query ? [query] : []),
    ...(input.tag ? [input.tag] : []),
  ];
  const filter = `FROM material_heads WHERE scope IS ? AND removed=? ${query ? 'AND instr(search,lower(?))>0' : ''}
 ${input.tag ? 'AND id IN (SELECT id FROM material_tags WHERE tag=?)' : ''}`;
  const total = Number(
    db.prepare(`SELECT count(*) AS n ${filter}`).get(...args)?.n,
  );
  const fields = input.compact
    ? `m.id,m.version,m.title,m.author,m.origin,m.source,m.created,m.updated,m.scope,m.removed,m.pinned,m.tags,m.applicability,m.abstract,
 coalesce(nullif(trim(substr(m.body,max(1,instr(lower(m.body),lower(?))-32),112),
 char(9)||char(10)||char(13)||' '),''),'…') AS body`
    : 'm.*';
  const rows = db
    .prepare(`SELECT ${fields} FROM
 (SELECT id,version,pinned,updated ${filter} ORDER BY pinned DESC,updated DESC,id LIMIT ? OFFSET ?) h
 CROSS JOIN materials m ON m.id=h.id AND m.version=h.version ORDER BY h.pinned DESC,h.updated DESC,h.id`)
    .all(
      ...(input.compact ? [query] : []),
      ...args,
      pageSize,
      pageSize * input.page,
    );
  const stats = db
    .prepare('SELECT revision,bytes FROM material_scopes WHERE scope=?')
    .get(scope ?? '');
  const tags = db
    .prepare(
      'SELECT DISTINCT tag FROM material_heads h JOIN material_tags USING(id) WHERE h.scope IS ? AND h.removed=? ORDER BY tag LIMIT 250',
    )
    .all(scope, removed)
    .map((row) => String(row.tag));
  return {
    rows,
    tags,
    total,
    revision: Number(stats?.revision ?? 0),
    bytes: Number(stats?.bytes ?? 0),
  };
}
