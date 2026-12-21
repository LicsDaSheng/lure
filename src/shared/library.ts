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
const safeText = z
  .string()
  .refine(
    (t) => !t.includes('\0') && !/[\uD800-\uDFFF]/u.test(t),
    '包含无法保存的字符',
  );
export const normalizeBody = (value: string) => value.replace(/\r\n?/g, '\n');
export function textChunk(body: string, offset: number, size: number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= body.length ||
    /[\uDC00-\uDFFF]/.test(body.charAt(offset))
  )
    return;
  const part = body
    .slice(offset, offset + size)
    .replace(/[\uD800-\uDBFF]$/, '');
  if (!part) return;
  const end = offset + part.length;
  return {
    body: part,
    offset,
    length: body.length,
    next: end < body.length ? end : undefined,
  };
}
export const content = z.strictObject({
  title: safeText.trim().min(1).max(160),
  body: safeText
    .max(128000)
    .refine((t) => !!t.trim())
    .transform(normalizeBody),
});
export const material = content.extend({
  ...target.shape,
  kind,
  agentSession: z.uuid().optional(),
  author: z.enum(['user', 'agent']),
  created: z.int(),
  updated: z.int(),
  source: source.optional(),
  protectedSource: z.boolean().optional(),
  removed: z.boolean(),
  pinned: z.boolean(),
  tags: safeText,
  abstract: safeText.max(160).default(''),
  applicability: safeText,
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
  z
    .strictObject({
      action: z.literal('read'),
      id: z.uuid(),
      version: version.optional(),
      offset: z.int().nonnegative().max(128000).optional(),
    })
    .refine((input) => !input.offset || !!input.version, '续读必须指定版本'),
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
export const noteAccess = z.enum(['off', 'read', 'create', 'write']);
export const libraryAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('search'),
    compact: z.boolean().optional(),
    tag: safeText.max(256).optional(),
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
    tags: safeText.trim().max(256).optional(),
  }),
  z.strictObject({
    action: z.literal('history'),
    id: z.uuid(),
    page: z.int().nonnegative(),
  }),
  z.strictObject({
    action: z.literal('citations'),
    id: z.uuid(),
    page: z.int().nonnegative(),
  }),
  z.strictObject({ action: z.literal('access'), mode: noteAccess }),
  target.extend({ action: z.literal('purge') }),
  target.extend({
    action: z.literal('restore'),
    operation: z.uuid().optional(),
    from: version.optional(),
  }),
  target.extend({ action: z.literal('export') }),
  target.extend({
    action: z.literal('remove'),
    operation: z.uuid().optional(),
  }),
  content.extend({
    action: z.literal('publish'),
    approved: z.literal(true),
    abstract: safeText.trim().max(160).optional(),
    applicability: safeText.trim().min(1).max(512),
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
  citations: z
    .array(
      z.strictObject({
        version,
        sessionId: z.uuid(),
        offset: z.int().nonnegative(),
        size: z.int().positive(),
        created: z.int(),
        queued: z.boolean(),
      }),
    )
    .max(pageSize)
    .optional(),
  tags: z.array(z.string()).optional(),
  access: noteAccess.optional(),
  bytes: z.int().nonnegative().optional(),
  skipped: z.int().nonnegative().optional(),
  revision: z.int().nonnegative().optional(),
  reasons: z.array(z.string()).max(suggestionLimit).optional(),
  items: z.array(material).max(pageSize),
  total: z.int().nonnegative(),
});
export type LibraryPage = z.infer<typeof libraryPage>;
