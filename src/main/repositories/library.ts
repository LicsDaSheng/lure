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
  noteAccess,
  pageSize,
  type Reference,
  referenceBudget,
  textChunk,
} from '../../shared/library';
import { transaction } from '../database';
import { KnowledgeAccess, unavailable } from './knowledge';
import { searchMaterials } from './library-search';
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
  constructor(
    private db: DatabaseSync,
    private changed?: () => void,
  ) {}
  private access(project: string) {
    return noteAccess.parse(
      this.db
        .prepare('SELECT mode FROM note_access WHERE project=?')
        .get(project)?.mode ?? 'write',
    );
  }
  private decodePage(projectId: string, rows: Row[]) {
    const items: Material[] = [];
    for (const row of rows) {
      try {
        items.push(this.decode(projectId, row));
      } catch {
        /* A malformed snapshot must not hide its neighbours. */
      }
    }
    return items;
  }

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
      ...(scope === projectId &&
        typeof operation === 'string' &&
        operation.startsWith('agent:') && {
          agentSession: operation.split(':')[1],
        }),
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
  recordCitations(
    projectId: string,
    sessionId: string,
    refs: Reference[],
    queued: boolean,
  ) {
    // A successful handoff must never be retried because history logging failed.
    try {
      const insert = this.db.prepare(`INSERT INTO note_citations
 SELECT id,version,?,?,?,?,? FROM materials WHERE scope=? AND id=? AND version=?`);
      for (const ref of refs)
        if (ref.kind === 'note')
          insert.run(
            sessionId,
            ref.offset,
            ref.body.length,
            Date.now(),
            +queued,
            projectId,
            ref.id,
            ref.version,
          );
    } catch {
      console.warn('笔记引用记录写入失败');
    }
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
      const mode = this.access(projectId);
      if (
        mode === 'off' ||
        (input.action === 'create' && mode === 'read') ||
        (input.action === 'update' && mode !== 'write')
      )
        return {
          status: 'failed',
          summary: '项目笔记权限受限',
          text: '当前项目未授权此笔记操作。',
        };
      if (input.action === 'list' || input.action === 'search') {
        const page = this.run({
          projectId,
          kind: 'note',
          input: {
            action: 'search',
            compact: true,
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
      if (
        read &&
        ((offset && !input.version) ||
          (input.version !== undefined && version !== input.version))
      )
        throw new LibraryFailure('conflict');
      const chunk = read ? textChunk(body, offset, 8000) : undefined;
      if (read && !chunk) throw new LibraryFailure('missing');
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
          ...chunk,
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
  async user(
    request: LibraryRequest,
    older?: (
      project: string,
      session: string,
      entry: number,
    ) => Promise<{ messages: { role: string; id: string }[] }>,
  ) {
    const { projectId, input } = request;
    if (
      (input.action === 'save' || input.action === 'publish') &&
      !input.base &&
      input.source &&
      'sessionId' in input.source
    ) {
      const { sessionId, messageId } = input.source;
      const op = `user:${projectId}:${request.kind}:${input.operation}`;
      // A receipt can be replayed even when the source has since disappeared.
      if (
        !this.db
          .prepare('SELECT 1 FROM material_operations WHERE operation=?')
          .get(op)
      ) {
        const page = await older?.(
          projectId,
          sessionId,
          Number(messageId.split(':')[0]),
        ).catch(() => undefined);
        if (
          !page?.messages.some(
            (m) => m.role === 'assistant' && m.id === messageId,
          )
        )
          throw new LibraryFailure('missing');
        return this.execute(request, undefined, true);
      }
    }
    return this.run(request);
  }
  run(request: LibraryRequest, agentKey?: string) {
    return this.execute(request, agentKey);
  }
  private execute(
    { projectId, input, kind }: LibraryRequest,
    agentKey?: string,
    verified = false,
  ): LibraryPage {
    this.active(projectId);
    const global = kind === 'knowledge';
    const scope = global ? null : projectId;
    if (
      global &&
      (agentKey ||
        input.action === 'citations' ||
        input.action === 'access' ||
        input.action === 'purge' ||
        input.action === 'save' ||
        input.action === 'restore' ||
        input.action === 'history' ||
        input.action === 'export' ||
        (input.action === 'search' && input.removed))
    )
      throw new LibraryFailure('missing');
    if (!global && input.action === 'publish')
      throw new LibraryFailure('missing');
    if (input.action === 'recommend') {
      if (!global) throw new LibraryFailure('missing');
      const rows = this.db
        .prepare(
          `SELECT * FROM current_materials WHERE scope IS NULL AND removed=0 AND length(body)<=2400 ORDER BY updated DESC,id LIMIT 500`,
        )
        .all();
      return recommend(input.query, this.decodePage(projectId, rows));
    }
    if (input.action === 'similar') {
      const title = terms(input.title),
        body = terms(input.body.slice(0, 2048));
      const candidates = this.db
        .prepare(
          'SELECT id,title,substr(body,1,2048) AS sample FROM current_materials WHERE scope IS ? AND removed=0 AND id<>?',
        )
        .all(scope, input.exclude ?? '');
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
          .map((m) => this.current(projectId, scope, m.id)),
        total: matches.length,
      };
    }
    if (input.action === 'access') {
      this.db
        .prepare(
          'INSERT INTO note_access VALUES(?,?) ON CONFLICT(project) DO UPDATE SET mode=excluded.mode',
        )
        .run(projectId, input.mode);
      return { items: [], total: 0, access: input.mode };
    }
    if (input.action === 'search') {
      const { rows, ...page } = searchMaterials(this.db, scope, input);
      const items = this.decodePage(projectId, rows);
      return {
        ...page,
        items,
        access: global ? undefined : this.access(projectId),
        skipped: rows.length - items.length,
      };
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
    if (input.action === 'citations') {
      this.current(projectId, scope, input.id);
      const total = Number(
        this.db
          .prepare('SELECT count(*) AS n FROM note_citations WHERE id=?')
          .get(input.id)?.n,
      );
      const citations = this.db
        .prepare(
          'SELECT * FROM note_citations WHERE id=? ORDER BY created DESC,rowid DESC LIMIT ? OFFSET ?',
        )
        .all(input.id, pageSize, pageSize * input.page)
        .map((row) => ({
          version: Number(row.version),
          sessionId: String(row.sessionId),
          created: Number(row.created),
          size: Number(row.size),
          offset: Number(row.offset),
          queued: !!row.queued,
        }));
      return { items: [], citations, total };
    }
    if (input.action === 'history') {
      const current = this.current(projectId, scope, input.id);
      const rows = this.db
        .prepare(
          'SELECT * FROM materials WHERE scope IS ? AND id=? ORDER BY version DESC LIMIT ? OFFSET ?',
        )
        .all(scope, input.id, pageSize, input.page * pageSize);
      const items = this.decodePage(projectId, rows);
      return {
        total: current.version,
        items,
        skipped: rows.length - items.length,
      };
    }
    const result = transaction(this.db, (): LibraryPage => {
      if (input.action === 'purge') {
        const current = this.current(projectId, scope, input.id);
        if (!current.removed || current.version !== input.version)
          throw new LibraryFailure('conflict');
        this.db
          .prepare(
            'UPDATE material_scopes SET revision=revision+1,bytes=bytes-(SELECT sum(length(CAST(body AS BLOB))) FROM materials WHERE id=?) WHERE scope=?',
          )
          .run(input.id, projectId);
        this.db.prepare('DELETE FROM material_heads WHERE id=?').run(input.id);
        this.db.prepare('DELETE FROM materials WHERE id=?').run(input.id);
        return { items: [], total: 0 };
      }
      const operation =
        agentKey ??
        (input.operation
          ? `user:${projectId}:${kind}:${input.operation}`
          : `legacy:${projectId}:${kind}:${input.action}:${JSON.stringify(input)}`);
      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ ...input, operation }))
        .digest('hex');
      const saved = this.db
        .prepare('SELECT * FROM material_operations WHERE operation=?')
        .get(operation);
      if (saved) {
        if (saved.fingerprint !== fingerprint)
          throw new LibraryFailure('conflict');
        return one(
          this.decode(
            projectId,
            this.db
              .prepare(
                'SELECT * FROM materials WHERE id=? AND version=? AND scope IS ?',
              )
              .get(String(saved.id), Number(saved.version), scope),
          ),
        );
      }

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
          agentSession: undefined,
          removed: false,
          updated: now,
          version: current.version + 1,
        };
        this.append(scope, item, projectId, operation, fingerprint);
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
          agentSession: undefined,
          removed: true,
          updated: now,
        };
        this.append(scope, item, projectId, operation, fingerprint);
        return one(item);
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
            !verified ||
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
        agentSession: agentKey?.split(':')[1],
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
    this.changed?.();
    return result;
  }
}
