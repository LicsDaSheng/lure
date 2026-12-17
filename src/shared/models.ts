import { z } from 'zod';

export const providerKind = z.enum([
  'openai_codex',
  'deepseek',
  'openai_compatible',
]);
export const providerId = z.uuid();
export const modelId = z
  .string()
  .trim()
  .regex(/^[^\s\p{Cc}]+$/u)
  .max(256);
export const apiKey = z
  .string()
  .trim()
  .max(4096)
  .regex(/^[!-~]*$/);
const name = z.string().trim().min(1).max(120);
export const saveProvider = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('deepseek'),
    id: providerId.optional(),
    apiKey,
  }),
  z.strictObject({
    kind: z.literal('openai_compatible'),
    id: providerId.optional(),
    name,
    apiKey,
    baseUrl: z.string().trim().max(2048),
    modelIds: z.array(modelId).min(1).max(100),
  }),
]);
export const catalogEntry = z.strictObject({
  id: modelId,
  name: z.string().trim().min(1).max(256),
});
export const refreshState = z.enum([
  'idle',
  'refreshing',
  'ready',
  'manual',
  'auth',
  'unavailable',
  'storage',
]);
export const loginState = z.enum([
  'idle',
  'starting',
  'browser',
  'saving',
  'connected',
  'cancelled',
  'failed',
  'timeout',
  'storage',
]);
export const providerModel = catalogEntry.extend({
  manual: z.boolean(),
  source: z.enum(['sdk', 'remote']).nullable(),
  missing: z.boolean(),
  enabled: z.boolean(),
});
export const modelUsage = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('openai_codex'),
    remainingPercent: z.number().min(0).max(100),
    resetsAt: z.int().positive().max(8_640_000_000_000_000),
  }),
  z.strictObject({
    kind: z.literal('deepseek'),
    balances: z
      .array(
        z.strictObject({
          currency: z.enum(['CNY', 'USD']),
          total: z
            .string()
            .max(32)
            .regex(/^-?\d+(?:\.\d+)?$/),
        }),
      )
      .min(1)
      .max(2),
  }),
]);
export type ModelUsage = z.infer<typeof modelUsage>;

export const modelSnapshot = z.strictObject({
  providers: z.array(
    z.strictObject({
      id: providerId,
      kind: providerKind,
      name,
      baseUrl: z.string().nullable(),
      enabled: z.boolean(),
      credential: z.enum([
        'missing',
        'saved',
        'unavailable',
        'expired',
        'reauth',
      ]),
      refresh: refreshState,
      models: z.array(providerModel),
    }),
  ),
  login: z.strictObject({ state: loginState, manual: z.boolean() }),
});
export type SaveProvider = z.infer<typeof saveProvider>;
export type ProviderKind = z.infer<typeof providerKind>;
export type CatalogEntry = z.infer<typeof catalogEntry>;
export type ProviderModel = z.infer<typeof providerModel>;
export type RefreshState = z.infer<typeof refreshState>;
export type LoginState = z.infer<typeof loginState>;
export type ModelSnapshot = z.infer<typeof modelSnapshot>;

// 仅限 Main ↔ Agent；不进入 Renderer 侧的 IPC 响应。
export const oauthCredential = z.object({
  type: z.literal('oauth'),
  access: z.string().min(1).max(32768),
  refresh: z.string().min(1).max(32768),
  expires: z.number().int().positive(),
  accountId: z.string().max(256).optional(),
});
export type OAuthCredential = z.infer<typeof oauthCredential>;
