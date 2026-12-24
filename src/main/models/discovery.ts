import { z } from 'zod';
import {
  type CatalogEntry,
  modelId,
  parseModelEndpoint,
} from '../../shared/models';

export const deepSeekUrl = 'https://api.deepseek.com';

export class ModelFailure extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'busy'
      | 'recovery'
      | 'storage'
      | 'auth'
      | 'manual'
      | 'unavailable',
  ) {
    super(code);
  }
}

export function normalizeEndpoint(raw: string, allowRemoteHttp = false) {
  const endpoint = parseModelEndpoint(raw);
  if (!endpoint || (endpoint.remoteHttp && !allowRemoteHttp))
    throw new ModelFailure('invalid');
  return endpoint.baseUrl;
}

const listing = z.object({
  has_more: z.literal(false).optional(),
  data: z
    .array(
      z.object({
        id: modelId,
        name: z.string().trim().min(1).max(256).catch('').optional(),
        input_modalities: z.array(z.string()).optional(),
      }),
    )
    .max(5000),
});
const maxBody = 2 * 1024 * 1024;
async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new ModelFailure('unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > maxBody) throw new ModelFailure('unavailable');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function requestJson(
  url: string,
  key: string,
  signal: AbortSignal,
  {
    compatible = false,
    accountId,
    request = fetch,
  }: {
    compatible?: boolean;
    accountId?: string;
    request?: typeof fetch;
  },
) {
  if (!compatible && !key) throw new ModelFailure('invalid');
  const response = await request(url, {
    headers: {
      ...(key && { Authorization: `Bearer ${key}` }),
      Accept: 'application/json',
      ...(accountId && { 'ChatGPT-Account-Id': accountId }),
    },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (compatible && [404, 405, 501].includes(response.status))
      throw new ModelFailure('manual');
    if ([401, 403].includes(response.status)) throw new ModelFailure('auth');
    throw new ModelFailure('unavailable');
  }
  return readJson(response);
}

export async function discoverModels(
  baseUrl: string,
  key: string,
  compatible: boolean,
  signal: AbortSignal,
  request = fetch,
): Promise<CatalogEntry[]> {
  const body = await requestJson(
    `${normalizeEndpoint(baseUrl, compatible)}/models`,
    key,
    signal,
    { compatible, request },
  );
  const result = listing.safeParse(body);
  if (!result.success) throw new ModelFailure('unavailable');
  return result.data.data
    .filter(
      (row) =>
        compatible ||
        !row.input_modalities ||
        row.input_modalities.includes('text'),
    )
    .map((row) => ({
      id: row.id,
      name: row.name || row.id,
      ...(compatible &&
        row.input_modalities && {
          reportedVision: row.input_modalities.includes('image'),
        }),
    }));
}

export function authUrl(raw: string) {
  const url = new URL(raw);
  if (
    url.origin !== 'https://auth.openai.com' ||
    url.pathname !== '/oauth/authorize' ||
    url.username ||
    url.password
  )
    throw new ModelFailure('invalid');
  return url;
}

export function validateCallback(raw: string, flowState: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ModelFailure('invalid');
  }
  if (
    !['http://localhost:1455', 'http://127.0.0.1:1455'].includes(url.origin) ||
    url.pathname !== '/auth/callback' ||
    url.username ||
    url.password ||
    !url.searchParams.get('code') ||
    url.searchParams.get('state') !== flowState
  )
    throw new ModelFailure('invalid');
  return url.href;
}
