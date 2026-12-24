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

export function parseModelEndpoint(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    // 避免把从 JSON 复制时多带的结尾引号和逗号当成 API 路径。
    /%22,?\/*$/.test(url.pathname) ||
    url.href.includes('?') ||
    url.href.includes('#')
  )
    return;
  return {
    baseUrl: url.href.replace(/\/+$/, ''),
    remoteHttp:
      url.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
  };
}

const name = z.string().trim().min(1).max(120);
export const manualModelIds = z.array(modelId).max(100);
export const selectedModelIds = z.array(modelId).max(5100);
export const discoverProvider = z.strictObject({
  kind: z.literal('openai_compatible'),
  id: providerId.optional(),
  // 已有密钥时留空沿用，null 明确改为无密钥连接。
  apiKey: apiKey.nullish(),
  baseUrl: z.string().trim().max(2048),
  allowRemoteHttp: z.boolean().optional(),
});
export const saveProvider = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('deepseek'),
    id: providerId.optional(),
    apiKey,
  }),
  discoverProvider
    .extend({
      name,
      modelIds: manualModelIds,
      // 传入时替换全部启用偏好；省略时保留已有偏好和旧版默认行为。
      enabledModelIds: selectedModelIds.optional(),
    })
    .refine(
      (p) => !!p.id || !!p.modelIds.length || !!p.enabledModelIds?.length,
    ),
]);
export const catalogEntry = z.strictObject({
  id: modelId,
  name: z.string().trim().min(1).max(256),
  reportedVision: z.boolean().optional(),
});
export const discoveryResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ready'),
    models: z.array(catalogEntry).max(5000),
  }),
  z.strictObject({ state: z.enum(['auth', 'manual', 'unavailable']) }),
]);
export const probeResult = z.boolean();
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
  visionOverride: z.boolean().optional(),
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
        'none',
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
export type DiscoverProvider = z.infer<typeof discoverProvider>;
export type DiscoveryResult = z.infer<typeof discoveryResult>;
export type SaveProvider = z.infer<typeof saveProvider>;
export type ProviderKind = z.infer<typeof providerKind>;
export type CatalogEntry = z.infer<typeof catalogEntry>;
export type ProviderModel = z.infer<typeof providerModel>;
export type RefreshState = z.infer<typeof refreshState>;
export type LoginState = z.infer<typeof loginState>;
export type ModelSnapshot = z.infer<typeof modelSnapshot>;

export function gatewayVision(model: ProviderModel) {
  return model.visionOverride ?? model.reportedVision ?? false;
}

export function canUseProvider(provider: ModelSnapshot['providers'][number]) {
  return (
    provider.enabled &&
    (provider.credential === 'saved' ||
      provider.credential === 'expired' ||
      (provider.kind === 'openai_compatible' && provider.credential === 'none'))
  );
}

// 仅限 Main ↔ Agent；不进入 Renderer 侧的 IPC 响应。
export const oauthCredential = z.object({
  type: z.literal('oauth'),
  access: z.string().min(1).max(32768),
  refresh: z.string().min(1).max(32768),
  expires: z.number().int().positive(),
  accountId: z.string().max(256).optional(),
});
export type OAuthCredential = z.infer<typeof oauthCredential>;
