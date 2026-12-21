import { z } from 'zod';

// A locator is a committed Durable entry, never a file name supplied by the renderer.
const editRef = z.strictObject({
  entryId: z.int().nonnegative(),
  callId: z.string(),
});
export type EditRef = z.infer<typeof editRef>;
// 没有 kind 的旧引用仅可读 edit 差异。其余引用必须匹配指定工具和记录类型。
export const detailRef = editRef.extend({
  kind: z
    .enum([
      'write',
      'read',
      'image',
      'bash',
      'command',
      'codemode-script',
      'codemode-output',
      'codemode-calls',
    ])
    .optional(),
});
export type DetailRef = z.infer<typeof detailRef>;
// 工具与全局指令复用详情分页，但定位的是系统消息，不是工具调用。
export const contextRef = z.strictObject({
  kind: z.literal('context'),
  entryId: z.int().nonnegative(),
  messageIndex: z.int().nonnegative(),
});
export type ContextRef = z.infer<typeof contextRef>;
export const toolRequest = z.strictObject({
  ref: z.union([detailRef, contextRef]),
  offset: z.int().nonnegative(),
});
export type ToolRequest = z.infer<typeof toolRequest>;
export const nestedCall = z.strictObject({
  id: z.int().positive(),
  name: z.string().min(1).max(256),
  target: z.string().max(160).optional(),
  status: z.enum([
    'pending',
    'running',
    'success',
    'failed',
    'cancelled',
    'unconfirmed',
  ]),
  durationMs: z.number().nonnegative().optional(),
});
export type NestedCall = z.infer<typeof nestedCall>;
export const nestedPage = z.array(nestedCall).max(100);
export const chunkSize = 32 * 1024;
const contentChunk = z.strictObject({
  code: z.string().max(chunkSize),
  calls: z.never().optional(),
  truncated: z.boolean(),
  image: z
    .strictObject({
      mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
      data: z
        .string()
        .min(1)
        .max(6 * 1024 * 1024)
        .base64(),
    })
    .optional(),
});
export const toolChunk = z.union([
  contentChunk,
  z.strictObject({
    code: z.literal(''),
    calls: nestedPage.min(1),
    truncated: z.boolean(),
    image: z.never().optional(),
  }),
]);
export type ToolChunk = z.infer<typeof toolChunk>;
export type LoadToolDetail = (request: ToolRequest) => Promise<ToolChunk>;

export const editChanges = z.strictObject({
  source: z.enum(['applied', 'proposed']),
  code: contentChunk.shape.code.min(1),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  firstChangedLine: z.int().positive().optional(),
  // Only truncated previews need a continuation.
  more: editRef.optional(),
});
export type EditChanges = z.infer<typeof editChanges>;
