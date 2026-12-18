import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  attachmentText,
  excerpt,
  type LibraryPage,
  type LibraryRequest,
  type Material,
  material,
  type NoteCall,
  type NoteResult,
  pageSize,
  type Reference,
  referenceBudget,
} from '../../shared/library';
import { transaction } from '../database';
import { KnowledgeAccess, unavailable } from './knowledge';
import { overlap, recommend, terms } from './relevance';

export class LibraryFailure extends Error {
  constructor(readonly code: 'conflict' | 'missing' | 'budget') {
    super(code);
  }
}
type Row = Record<string, SQLOutputValue>;
function one(item: Material) {
  return { items: [item], total: 1 };
}

export class Library {
  constructor(private db: DatabaseSync) {}
  private active(projectId: string) {
    if (
      !this.db
        .prepare("SELECT 1 FROM projects WHERE id=? AND status='active'")
        .get(projectId)
    )
      throw new LibraryFailure('missing');
  }
  private decode(projectId: string, row?: Row): Material {
    if (!row) throw new LibraryFailure('missing');
    const { scope, origin, source, operation, fingerprint, ...data } = row;
    return material.parse({
      ...data,
      kind: scope === null ? 'knowledge' : 'note',
      removed: !!row.removed,
      pinned: !!row.pinned,
      ...(typeof source === 'string' &&
        (origin === projectId
          ? { source: JSON.parse(source) }
          : { protectedSource: true })),
    });
  }
  private current(projectId: string, scope: string | null, id: string) {
    return this.decode(
      projectId,
      this.db
        .prepare('SELECT * FROM current_materials WHERE scope IS ? AND id=?')
        .get(scope, id),
    );
  }
  private append(
    scope: string | null,
    item: Material,
    origin: string | null,
    operation: string | null = null,
    fingerprint: string | null = null,
  ) {
    // Keep private provenance even when the editor sees only a redacted projection.
    const prior =
      item.version > 1
        ? this.db
            .prepare(
              'SELECT origin,source FROM materials WHERE id=? AND version=?',
            )
            .get(item.id, item.version - 1)
        : undefined;
    this.db
      .prepare(`INSERT INTO materials(id,version,scope,origin,source,title,body,applicability,tags,pinned,removed,author,created,updated,operation,fingerprint,abstract)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        item.id,
        item.version,
        scope,
        prior ? (prior.origin ?? null) : origin,
        prior
          ? (prior.source ?? null)
          : item.source
            ? JSON.stringify(item.source)
            : null,
        item.title,
        item.body,
        item.applicability,
        item.tags,
        +item.pinned,
        +item.removed,
        item.author,
        item.created,
        item.updated,
        operation,
        fingerprint,
        item.abstract,
      );
  }
  submit(projectId: string, text: string, refs: Reference[]) {
    this.active(projectId);
    const suffix = attachmentText(refs);
    if (
      refs.length > 4 ||
      suffix.length > referenceBudget ||
      suffix.length + text.length > 64000
    )
      throw new LibraryFailure('budget');
    for (const ref of refs) {
      const item = this.current(
        projectId,
        ref.kind === 'note' ? projectId : null,
        ref.id,
      );
      if (item.removed) throw new LibraryFailure('missing');
      if (
        item.version !== ref.version ||
        !isDeepStrictEqual(
          excerpt(item, ref.offset, ref.offset + ref.body.length),
          ref,
        )
      )
        throw new LibraryFailure('conflict');
    }
    return text + suffix;
  }
  private allowed() {
    return (
      this.db.prepare('SELECT agentKnowledge FROM settings WHERE id=1').get()
        ?.agentKnowledge === 1
    );
  }
  forRun(projectId: string, sessionId: string) {
    let grant: KnowledgeAccess | undefined;
    try {
      this.active(projectId);
      if (this.allowed()) grant = new KnowledgeAccess(this.db);
    } catch {
      // The optional knowledge store must never block a regular send.
      grant = undefined;
    }
    return {
      agentKnowledge: !!grant,
      access: (call: NoteCall) => this.agent(projectId, sessionId, call, grant),
    };
  }
  agent(
    projectId: string,
    sessionId: string,
    { key, input }: NoteCall,
    grant?: KnowledgeAccess,
  ): NoteResult {
    try {
      this.active(projectId);
      if (
        !this.db
          .prepare('SELECT 1 FROM sessions WHERE id=? AND projectId=?')
          .get(sessionId, projectId)
      )
        throw new LibraryFailure('missing');
      if (
        input.action === 'knowledge_search' ||
        input.action === 'knowledge_read'
      ) {
        if (!grant || !this.allowed()) return unavailable();
        return grant.request(input);
      }
      if (input.action === 'list' || input.action === 'search') {
        const page = this.run({
          projectId,
          kind: 'note',
          input: {
            action: 'search',
            page: input.page ?? 0,
            query: input.action === 'search' ? input.query : '',
          },
        });
        return {
          status: 'ok',
          summary: `找到 ${page.total} 条`,
          text: JSON.stringify({
            total: page.total,
            items: page.items.map(({ id, title, version }) => ({
              id,
              title,
              version,
            })),
          }),
        };
      }
      const read = input.action === 'read';
      const item = read
        ? this.current(projectId, projectId, input.id)
        : this.run(
            {
              projectId,
              kind: 'note',
              input: {
                action: 'save',
                operation: crypto.randomUUID(),
                base:
                  input.action === 'update'
                    ? { id: input.id, version: input.version }
                    : undefined,
                title: input.title,
                body: input.body,
              },
            },
            `agent:${sessionId}:${key}`,
          ).items[0];
      if (!item || item.removed) throw new LibraryFailure('missing');
      const { id, title, version, body } = item;
      const offset = read ? (input.offset ?? 0) : 0;
      const verb = read
        ? '已读取'
        : input.action === 'create'
          ? '已创建'
          : '已更新';
      return {
        status: 'ok',
        summary: `${verb} v${version} · ${title}`.slice(0, 160),
        text: JSON.stringify({
          id,
          title,
          version,
          ...(read && {
            offset,
            length: body.length,
            body: body.slice(offset, offset + 8000),
          }),
        }),
      };
    } catch (error) {
      if (
        input.action === 'knowledge_search' ||
        input.action === 'knowledge_read'
      )
        return unavailable();
      const conflict =
        error instanceof LibraryFailure && error.code === 'conflict';
      const summary = conflict
        ? '版本冲突，请重新读取后核对修改'
        : '笔记不可用或操作失败';
      return {
        status: conflict ? 'conflict' : 'failed',
        summary,
        text: summary,
      };
    }
  }
  run(
    { projectId, input, kind }: LibraryRequest,
    agentKey?: string,
  ): LibraryPage {
    this.active(projectId);
    const global = kind === 'knowledge';
    const scope = global ? null : projectId;
    if (
      global &&
      (agentKey ||
        input.action === 'save' ||
        input.action === 'restore' ||
        input.action === 'history' ||
        input.action === 'export' ||
        (input.action === 'search' && input.removed))
    )
      throw new LibraryFailure('missing');
    if (!global && (input.action === 'publish' || input.action === 'similar'))
      throw new LibraryFailure('missing');
    if (input.action === 'recommend') {
      if (!global) throw new LibraryFailure('missing');
      const rows = this.db
        .prepare(
          `SELECT * FROM current_materials WHERE scope IS NULL AND removed=0 AND length(body)<=2400 ORDER BY updated DESC,id LIMIT 500`,
        )
        .all();
      return recommend(
        input.query,
        rows.map((row) => this.decode(projectId, row)),
      );
    }
    if (input.action === 'similar') {
      const title = terms(input.title),
        body = terms(input.body.slice(0, 2048));
      const candidates = this.db
        .prepare(
          'SELECT id,title,substr(body,1,2048) AS sample FROM current_materials WHERE scope IS NULL AND removed=0 AND id<>?',
        )
        .all(input.exclude ?? '');
      const matches = candidates
        .map((row) => ({
          id: String(row.id),
          score:
            input.title.trim() === row.title
              ? 2
              : Math.max(
                  overlap(title, terms(String(row.title))),
                  overlap(body, terms(String(row.sample))),
                ),
        }))
        .filter((r) => r.score >= 0.4)
        .sort((a, b) => b.score - a.score);
      return {
        items: matches
          .slice(0, 5)
          .map((m) => this.current(projectId, null, m.id)),
        total: matches.length,
      };
    }
    if (input.action === 'search') {
      const args = [scope, input.removed ? 1 : 0, input.query.trim()] as const;
      const filter = `FROM current_materials WHERE scope IS ? AND removed=? AND instr(lower(title||char(10)||body||char(10)||tags||char(10)||applicability||char(10)||abstract),lower(?))>0`;
      const total = Number(
        this.db.prepare(`SELECT count(*) AS n ${filter}`).get(...args)?.n,
      );
      const items = this.db
        .prepare(
          `SELECT * ${filter} ORDER BY pinned DESC,updated DESC,id LIMIT ? OFFSET ?`,
        )
        .all(...args, pageSize, pageSize * input.page)
        .map((row) => this.decode(projectId, row));
      // Scope-local revision: inserts or reordering between page requests invalidate offsets.
      const revision = Number(
        this.db
          .prepare('SELECT count(*) AS n FROM materials WHERE scope IS ?')
          .get(scope)?.n,
      );
      return { items, total, revision };
    }
    if (input.action === 'read') {
      const item = this.current(projectId, scope, input.id);
      if (global && item.removed) throw new LibraryFailure('missing');
      return one(item);
    }
    if (input.action === 'export') {
      const item = this.current(projectId, scope, input.id);
      if (item.version !== input.version) throw new LibraryFailure('conflict');
      return one(item);
    }
    if (input.action === 'history') {
      const current = this.current(projectId, scope, input.id);
      const items = this.db
        .prepare(
          'SELECT * FROM materials WHERE scope IS ? AND id=? ORDER BY version DESC LIMIT ? OFFSET ?',
        )
        .all(scope, input.id, pageSize, input.page * pageSize)
        .map((row) => this.decode(projectId, row));
      return { total: current.version, items };
    }
    return transaction(this.db, () => {
      const now = Date.now();
      if (input.action === 'restore') {
        const current = this.current(projectId, scope, input.id);
        if (current.version !== input.version)
          throw new LibraryFailure('conflict');
        const previous = input.from
          ? this.decode(
              projectId,
              this.db
                .prepare(
                  'SELECT * FROM materials WHERE scope IS ? AND id=? AND version=?',
                )
                .get(scope, input.id, input.from),
            )
          : current;
        const item: Material = {
          ...previous,
          author: 'user',
          removed: false,
          updated: now,
          version: current.version + 1,
        };
        this.append(scope, item, projectId);
        return one(item);
      }
      if (input.action === 'remove') {
        const current = this.current(projectId, scope, input.id);
        if (current.version !== input.version || current.removed)
          throw new LibraryFailure('conflict');
        const item: Material = {
          ...current,
          version: current.version + 1,
          author: 'user',
          removed: true,
          updated: now,
        };
        this.append(scope, item, projectId);
        return one(item);
      }
      const operation =
        agentKey ?? `user:${projectId}:${kind}:${input.operation}`;
      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ ...input, operation }))
        .digest('hex');
      const saved = this.db
        .prepare('SELECT * FROM materials WHERE operation=?')
        .get(operation);
      if (saved) {
        if (saved.fingerprint !== fingerprint)
          throw new LibraryFailure('conflict');
        return one(this.decode(projectId, saved));
      }
      const current = input.base
        ? this.current(projectId, scope, input.base.id)
        : undefined;
      if (
        current &&
        (current.version !== input.base?.version || current.removed)
      )
        throw new LibraryFailure('conflict');
      const source = current ? current.source : input.source;
      if (!current && source) {
        if ('sessionId' in source) {
          if (
            !this.db
              .prepare('SELECT 1 FROM sessions WHERE projectId=? AND id=?')
              .get(projectId, source.sessionId)
          )
            throw new LibraryFailure('missing');
        } else {
          if (!global) throw new LibraryFailure('missing');
          const note = this.current(projectId, projectId, source.id);
          if (note.removed || note.version !== source.version)
            throw new LibraryFailure('conflict');
        }
      }
      if (input.action === 'publish' && input.merge) {
        const other = this.current(projectId, null, input.merge.id);
        if (
          other.removed ||
          other.id === current?.id ||
          other.version !== input.merge.version
        )
          throw new LibraryFailure('conflict');
        this.append(
          null,
          { ...other, version: other.version + 1, removed: true, updated: now },
          null,
        );
      }
      const fields =
        input.action === 'publish'
          ? {
              applicability: input.applicability,
              abstract: input.abstract ?? current?.abstract ?? '',
              tags: '',
              pinned: false,
            }
          : {
              applicability: '',
              pinned: input.pinned ?? current?.pinned ?? false,
              tags: input.tags ?? current?.tags ?? '',
            };
      const item = material.parse({
        id: current?.id ?? crypto.randomUUID(),
        version: (current?.version ?? 0) + 1,
        kind,
        author: agentKey ? 'agent' : 'user',
        title: input.title,
        body: input.body,
        created: current?.created ?? now,
        updated: now,
        removed: false,
        ...fields,
        source,
        protectedSource: current?.protectedSource,
      });
      this.append(scope, item, projectId, operation, fingerprint);
      return one(item);
    });
  }
}
