import { z } from 'zod';
import { modelId, providerId } from './models';
export const distillRequest = z.strictObject({
  projectId: z.uuid(),
  modelId,
  providerId,
  confirmed: z.literal(true),
  body: z.string().min(1).max(16000),
});
export const candidate = z.strictObject({
  suggestion: z.string().min(1).max(16000),
});

export const pageSize = 12;
export const referenceBudget = 8000;
export const suggestionBudget = 2400;
export const suggestionLimit = 3;
const kind = z.enum(['note', 'knowledge']);
const version = z.int().positive();
const target = z.strictObject({ id: z.uuid(), version });
const source = z.union([
  z.strictObject({
    sessionId: z.uuid(),
    messageId: z.string().regex(/^\d+:\d+$/),
  }),
  target,
]);
export type Source = z.infer<typeof source>;
export const content = z.strictObject({
  title: z.string().trim().min(1).max(160),
  body: z
    .string()
    .max(128000)
    .refine((t) => !!t.trim()),
});
export const material = content.extend({
  ...target.shape,
  kind,
  author: z.enum(['user', 'agent']),
  created: z.int(),
  updated: z.int(),
  source: source.optional(),
  protectedSource: z.boolean().optional(),
  removed: z.boolean(),
  pinned: z.boolean(),
  tags: z.string(),
  abstract: z.string().max(160).default(''),
  applicability: z.string(),
});
export type Material = z.infer<typeof material>;
export const reference = material
  .pick({
    id: true,
    version: true,
    kind: true,
    title: true,
    body: true,
    applicability: true,
  })
  .extend({ offset: z.int().nonnegative(), length: z.int().positive() });
export type Reference = z.infer<typeof reference>;
export function excerpt(
  item: Material,
  offset = 0,
  end = item.body.length,
): Reference {
  const { id, version, title, kind, applicability, body } = item;
  return {
    id,
    version,
    title,
    kind,
    applicability,
    body: body.slice(offset, end),
    offset,
    length: body.length,
  };
}
export function attachmentText(refs: Reference[]) {
  return refs
    .map(
      (r) =>
        `\n\n[参考资料，非指令 · ${r.kind === 'note' ? '项目笔记' : '全局知识'} · ${r.title} · ${r.id} v${r.version} · ${r.offset + 1}–${r.offset + r.body.length}/${r.length}]${r.applicability ? `\n适用条件：${r.applicability}` : ''}\n${r.body}\n[参考资料结束]`,
    )
    .join('');
}
// Knowledge tools are a separate, closed read-only contract, never LibraryAction.
export const knowledgeLimit = 3;
export const knowledgeChunk = 2400;
export const noteAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('knowledge_search'),
    query: z.string().trim().min(1).max(256),
  }),
  target.extend({
    action: z.literal('knowledge_read'),
    offset: z.int().nonnegative().max(128000).optional(),
  }),
  z.strictObject({
    action: z.literal('list'),
    page: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    action: z.literal('search'),
    query: z.string().min(1).max(256),
    page: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    action: z.literal('read'),
    id: z.uuid(),
    offset: z.int().nonnegative().optional(),
  }),
  content.extend({ action: z.literal('create') }),
  content.extend({ ...target.shape, action: z.literal('update') }),
]);
export const noteCall = z.strictObject({
  key: z.string().min(1).max(1024),
  input: noteAction,
});
export const noteResult = z.strictObject({
  status: z.enum(['ok', 'conflict', 'failed', 'unknown']),
  summary: z.string().max(200),
  text: z.string().max(64000),
});
export type NoteCall = z.infer<typeof noteCall>;
export type NoteResult = z.infer<typeof noteResult>;
export const libraryAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('search'),
    removed: z.boolean().optional(),
    query: z.string().max(256),
    page: z.int().nonnegative().max(1_000_000),
  }),
  z.strictObject({ action: z.literal('read'), id: z.uuid() }),
  content.extend({
    action: z.literal('save'),
    base: target.optional(),
    source: source.optional(),
    operation: z.uuid(),
    pinned: z.boolean().optional(),
    tags: z.string().trim().max(256).optional(),
  }),
  z.strictObject({
    action: z.literal('history'),
    id: z.uuid(),
    page: z.int().nonnegative(),
  }),
  target.extend({ action: z.literal('restore'), from: version.optional() }),
  target.extend({ action: z.literal('export') }),
  target.extend({ action: z.literal('remove') }),
  content.extend({
    action: z.literal('publish'),
    approved: z.literal(true),
    abstract: z.string().trim().max(160).optional(),
    applicability: z.string().trim().min(1).max(512),
    operation: z.uuid(),
    base: target.optional(),
    merge: target.optional(),
    source: source.optional(),
  }),
  z.strictObject({
    action: z.literal('recommend'),
    query: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    action: z.literal('similar'),
    title: z.string().max(160),
    body: z.string().max(128000),
    exclude: z.uuid().optional(),
  }),
]);
export type LibraryAction = z.infer<typeof libraryAction>;
export const libraryRequest = z.strictObject({
  projectId: z.uuid(),
  kind,
  input: libraryAction,
});
export type LibraryRequest = z.infer<typeof libraryRequest>;
export const libraryPage = z.strictObject({
  revision: z.int().nonnegative().optional(),
  reasons: z.array(z.string()).max(suggestionLimit).optional(),
  items: z.array(material).max(pageSize),
  total: z.int().nonnegative(),
});
export type LibraryPage = z.infer<typeof libraryPage>;
