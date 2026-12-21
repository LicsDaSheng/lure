import { z } from 'zod';

// 1 是 Durable 的根对话。子对话 ID 只在所属会话中有效。
export const agentId = z.int().min(2);
export const sender = z.strictObject({
  id: z.int().positive(),
  name: z.string().min(1).max(80),
  outcome: z.enum(['answered', 'stopped', 'failed']).optional(),
});
export const agentInfo = z.strictObject({
  id: agentId,
  name: sender.shape.name,
  modelId: z.string(),
  tools: z.array(z.string()),
  archived: z.boolean(),
  forked: z.boolean(),
  state: z.enum(['working', 'idle', 'failed', 'stopped', 'interrupted']),
  through: z.int().nonnegative(),
  activeTools: z
    .array(
      z.strictObject({
        callId: z.string(),
        name: z.string(),
        status: z.enum(['pending', 'running']),
      }),
    )
    .optional(),
  partial: z.string().optional(),
  thought: z.string().optional(),
  tokens: z.number().nonnegative(),
  cost: z.number().nonnegative(),
  workspaceId: z.uuid().optional(),
});
export type AgentInfo = z.infer<typeof agentInfo>;
export const archiveChange = z.strictObject({
  id: agentId,
  action: z.enum(['archive', 'restore']),
});
export const agentControl = z.union([
  z.strictObject({ mode: z.literal('agent'), action: z.literal('stopMain') }),
  z.strictObject({
    mode: z.literal('agent'),
    action: z.enum(['archive', 'restore', 'stop']),
    id: agentId,
  }),
  z.strictObject({
    mode: z.literal('agent'),
    action: z.literal('send'),
    id: agentId,
    text: z.string().trim().min(1).max(64000),
  }),
]);
export type AgentControl = z.infer<typeof agentControl>;
export type ArchiveChange = z.infer<typeof archiveChange>;
