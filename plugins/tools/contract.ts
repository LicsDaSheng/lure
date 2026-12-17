import { z } from 'zod';

// A locator is a committed Durable entry, never a file name supplied by the renderer.
const editRef = z.strictObject({
  entryId: z.int().nonnegative(),
  callId: z.string(),
});
export type EditRef = z.infer<typeof editRef>;
// 没有 kind 的旧引用仅可读 edit 差异。其余引用必须匹配指定工具和记录类型。
export const detailRef = editRef.extend({
  kind: z.enum(['write', 'read', 'image', 'bash', 'command']).optional(),
});
export type DetailRef = z.infer<typeof detailRef>;
export const toolRequest = z.strictObject({
  ref: detailRef,
  offset: z.int().nonnegative(),
});
export type ToolRequest = z.infer<typeof toolRequest>;
export const chunkSize = 32 * 1024;
export const toolChunk = z.strictObject({
  code: z.string().max(chunkSize),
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
export type ToolChunk = z.infer<typeof toolChunk>;
export type LoadToolDetail = (request: ToolRequest) => Promise<ToolChunk>;

export const editChanges = z.strictObject({
  source: z.enum(['applied', 'proposed']),
  code: toolChunk.shape.code.min(1),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  firstChangedLine: z.int().positive().optional(),
  // Only truncated previews need a continuation.
  more: editRef.optional(),
});
export type EditChanges = z.infer<typeof editChanges>;
