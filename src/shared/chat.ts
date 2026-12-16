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
export const sessionList = z.array(
  z.strictObject({ id: z.uuid(), projectId: z.uuid(), title: z.string() }),
);
export type SessionList = z.infer<typeof sessionList>;
// 未指定时进入最近的对话；null 明确表示新对话，不得回退到历史。
export const sessionTarget = z.uuid().nullable().optional();
export const sendInput = chatChoice.extend({
  sessionId: sessionTarget,
  projectId: z.uuid(),
  fileAccess: z.boolean().optional(),
  text: chatText,
});
export type SendInput = z.infer<typeof sendInput>;
export const fileRecord = z.strictObject({
  id: z.string(),
  role: z.literal('tool'),
  name: z.enum(['read', 'edit', 'write']),
  path: z.string().max(512),
  status: z.enum(['pending', 'running', 'success', 'failed', 'unconfirmed']),
  text: z.string().max(200),
  preview: z.string().max(4096).optional(),
});
export type FileRecord = z.infer<typeof fileRecord>;
export const chatMessage = z.union([
  fileRecord,
  z.strictObject({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    text: z.string(),
    modelId: z.string().optional(),
  }),
]);
export const chatProgress = z.strictObject({
  partial: z.string(),
  records: z.array(chatMessage).optional(),
});
export type ChatProgress = z.infer<typeof chatProgress>;
export const projectContext = z.strictObject({
  projectRoot: z.string().min(1),
  fileAccess: z.boolean(),
  identity: z.string().optional(),
});
export type ProjectContext = z.infer<typeof projectContext>;
export const chatSnapshot = z.strictObject({
  sessionId: sessionTarget,
  fileAccess: z.boolean().optional(),
  messages: z.array(chatMessage),
  choice: chatChoice.optional(),
  state: z.enum(['idle', 'failed', 'aborted', 'recovery']),
  truncated: z.boolean(),
});
export type ChatSnapshot = z.infer<typeof chatSnapshot>;
export const chatEvent = chatProgress.extend({
  projectId: z.uuid(),
  runId: z.uuid(),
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
