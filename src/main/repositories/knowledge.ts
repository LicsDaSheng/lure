import type { DatabaseSync } from 'node:sqlite';
import {
  knowledgeChunk,
  knowledgeLimit,
  material,
  type NoteCall,
  type NoteResult,
} from '../../shared/library';
import { sensitiveKnowledge } from './relevance';

// Only public, approved fields. Even the source project never gets provenance through tools.
const fields = material.pick({
  id: true,
  version: true,
  title: true,
  abstract: true,
  applicability: true,
  updated: true,
  body: true,
});
// Every result must fit the tool history preview, including JSON escaping.
const previewLimit = 4096;
const approved = `SELECT id,version,title,abstract,applicability,updated,body FROM current_materials
 WHERE scope IS NULL AND author='user' AND removed=0`;
type Request = Extract<
  NoteCall['input'],
  { action: 'knowledge_search' | 'knowledge_read' }
>;
function failed(summary: string): NoteResult {
  return { status: 'failed', summary, text: summary };
}
export const unavailable = () => failed('知识检索不可用，请继续处理任务。');

// One capability per send/resume. No session-wide catalogue; a read must follow discovery.
export class KnowledgeAccess {
  private found = new Map<string, number>();
  private searches = 0;
  private reads = 0;
  constructor(private db: DatabaseSync) {}
  request(input: Request): NoteResult {
    if (input.action === 'knowledge_search') {
      if (++this.searches > knowledgeLimit)
        return failed('本次任务的知识搜索次数已用完，请继续处理任务。');
      const rows = this.db
        .prepare(`${approved}
        AND instr(lower(title||char(10)||abstract||char(10)||applicability||char(10)||body),lower(:query))>0
        ORDER BY (instr(lower(title),lower(:query))>0) DESC,
                 (instr(lower(abstract||char(10)||applicability),lower(:query))>0) DESC,updated DESC,id`)
        .iterate({ ':query': input.query });
      const items = [];
      for (const row of rows) {
        const item = fields.parse(row);
        if (sensitiveKnowledge(item)) continue;
        const { id, version, title, applicability, updated } = item;
        items.push({
          id,
          version,
          title,
          abstract: item.abstract || undefined,
          applicability,
          verifiedAt: new Date(updated).toISOString(),
        });
        if (JSON.stringify({ items }).length > previewLimit) {
          items.pop();
          continue;
        }
        this.found.set(id, version);
        if (items.length === knowledgeLimit) break;
      }
      return {
        status: 'ok',
        summary: `返回 ${items.length} 条 · ${input.query}`.slice(0, 160),
        text: JSON.stringify({ items }),
      };
    }
    if (++this.reads > knowledgeLimit)
      return failed('本次任务的知识读取次数已用完，请继续处理任务。');
    const { id, version, offset = 0 } = input;
    if (this.found.get(id) !== version)
      return failed('请先搜索并核对知识版本与适用条件。');
    const row = this.db
      .prepare(`${approved} AND id=? AND version=?`)
      .get(id, version);
    if (!row) return failed('知识已变更或不可用，请重新搜索。');
    const item = fields.parse(row);
    if (sensitiveKnowledge(item)) return unavailable();
    const { body, title, applicability } = item;
    if (offset >= body.length || /[\uDC00-\uDFFF]/.test(body.charAt(offset)))
      return failed('正文偏移量无效。');
    for (let size = knowledgeChunk; size > 0; size = Math.floor(size / 2)) {
      const part = body
        .slice(offset, offset + size)
        .replace(/[\uD800-\uDBFF]$/, '');
      if (!part) break;
      const end = offset + part.length;
      const text = JSON.stringify({
        id,
        version,
        title,
        applicability,
        offset,
        length: body.length,
        body: part,
        next: end < body.length ? end : undefined,
      });
      if (text.length <= previewLimit)
        return {
          status: 'ok',
          summary:
            `v${version} · ${offset + 1}–${end}/${body.length} · ${title}`.slice(
              0,
              160,
            ),
          text,
        };
    }
    return failed('知识内容超出预览预算。');
  }
}
