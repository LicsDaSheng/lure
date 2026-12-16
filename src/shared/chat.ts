import { z } from 'zod';
import { modelId, providerId, providerKind } from './models';

export const thinkingLevel = z.enum([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);
export type Thinking = z.infer<typeof thinkingLevel>;
export const thinkingCatalog = z.strictObject({
  levels: z.array(
    z.strictObject({
      kind: providerKind,
      modelId,
      levels: z.array(thinkingLevel).min(1),
    }),
  ),
});
export type ThinkingCatalog = z.infer<typeof thinkingCatalog>;
export function levelsFor(
  catalog: ThinkingCatalog,
  kind: z.infer<typeof providerKind>,
  id: string,
): Thinking[] {
  if (kind === 'openai_compatible') return ['off', 'low', 'medium', 'high'];
  return (
    catalog.levels.find((row) => row.kind === kind && row.modelId === id)
      ?.levels ?? ['off']
  );
}
export const chatChoice = z.strictObject({
  providerId,
  modelId,
  thinking: thinkingLevel,
});
export type ChatChoice = z.infer<typeof chatChoice>;
export const chatText = z
  .string()
  .max(64000)
  .refine((value) => !!value.trim());
export const sendInput = chatChoice.extend({
  projectId: z.uuid(),
  text: chatText,
});
export type SendInput = z.infer<typeof sendInput>;
export const chatMessage = z.strictObject({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  modelId: z.string().optional(),
});
export const chatSnapshot = z.strictObject({
  messages: z.array(chatMessage),
  choice: chatChoice.optional(),
  state: z.enum(['idle', 'failed', 'aborted', 'recovery']),
  truncated: z.boolean(),
});
export type ChatSnapshot = z.infer<typeof chatSnapshot>;
export const chatEvent = z.strictObject({
  projectId: z.uuid(),
  runId: z.uuid(),
  partial: z.string(),
});
// 以下类型仅用于主进程与 Agent 之间的私有请求。
export const chatProvider = z.strictObject({
  kind: providerKind,
  id: providerId,
  baseUrl: z.string().nullable(),
  key: z.string().min(1),
});
export type ChatProvider = z.infer<typeof chatProvider>;
export const turn = z.strictObject({
  provider: chatProvider,
  modelId,
  thinking: thinkingLevel,
  text: chatText,
});
export type Turn = z.infer<typeof turn>;
