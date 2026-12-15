import { z } from 'zod';
import { code } from './errors';
import type { Status } from './events';
import {
  catalogEntry,
  type ModelSnapshot,
  modelId,
  modelSnapshot,
  oauthCredential,
  providerId,
  type RefreshState,
  refreshState,
  type SaveProvider,
  saveProvider,
} from './models';
export const preferences = z.strictObject({ theme: z.enum(['light', 'dark']) });
export type Preferences = z.infer<typeof preferences>;
export const health = z.strictObject({
  main: z.literal(true),
  agent: z.literal(true),
});
const requestId = z.uuid();
export const command = z.discriminatedUnion('op', [
  z.strictObject({ requestId, op: z.literal('settings.get') }),
  z.strictObject({
    requestId,
    op: z.literal('settings.update'),
    params: preferences,
  }),
  z.strictObject({ requestId, op: z.literal('system.health') }),
  z.strictObject({ requestId, op: z.literal('models.get') }),
  z.strictObject({
    requestId,
    op: z.literal('models.save'),
    params: saveProvider,
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.test'),
    params: saveProvider,
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.refresh'),
    params: z.strictObject({ id: providerId }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.enable'),
    params: z.strictObject({ id: providerId, enabled: z.boolean() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.enableModel'),
    params: z.strictObject({ id: providerId, modelId, enabled: z.boolean() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.disconnect'),
    params: z.strictObject({ id: providerId, remove: z.boolean() }),
  }),
  z.strictObject({ requestId, op: z.literal('models.login') }),
  z.strictObject({ requestId, op: z.literal('models.cancelLogin') }),
  z.strictObject({
    requestId,
    op: z.literal('models.submitCallback'),
    params: z.strictObject({ value: z.string().trim().min(1).max(8192) }),
  }),
]);
export type Command = z.infer<typeof command>;
export const response = z.discriminatedUnion('ok', [
  z.strictObject({
    requestId,
    ok: z.literal(true),
    value: z.union([
      preferences,
      health,
      modelSnapshot,
      refreshState,
      z.null(),
    ]),
  }),
  z.strictObject({ requestId, ok: z.literal(false), error: code }),
]);
export interface Bridge {
  system: { health(): Promise<z.infer<typeof health>> };
  settings: {
    get(): Promise<Preferences>;
    update(params: Preferences): Promise<Preferences>;
  };
  models: {
    get(): Promise<ModelSnapshot>;
    save(params: SaveProvider): Promise<void>;
    test(params: SaveProvider): Promise<RefreshState>;
    refresh(id: string): Promise<void>;
    enable(id: string, enabled: boolean): Promise<void>;
    enableModel(id: string, modelId: string, enabled: boolean): Promise<void>;
    disconnect(id: string, remove: boolean): Promise<void>;
    login(): Promise<void>;
    cancelLogin(): Promise<void>;
    submitCallback(value: string): Promise<void>;
    subscribe(fn: () => void): () => void;
  };
  agent: { subscribe(fn: (value: Status) => void): () => void };
}
export const workerCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ping'), requestId }),
  z.strictObject({ type: z.literal('close') }),
  z.strictObject({ type: z.literal('codex-list'), requestId }),
  z.strictObject({ type: z.literal('codex-login'), requestId }),
  z.strictObject({
    type: z.literal('codex-renew'),
    requestId,
    credential: oauthCredential,
  }),
  z.strictObject({ type: z.literal('codex-cancel'), requestId }),
  z.strictObject({
    type: z.literal('codex-manual'),
    requestId,
    value: z.string().max(8192),
  }),
]);
export const workerReply = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('pong'), requestId }),
  z.strictObject({
    type: z.literal('codex-browser'),
    requestId,
    url: z.string().max(8192),
  }),
  z.strictObject({ type: z.literal('codex-prompt'), requestId }),
  z.strictObject({
    type: z.literal('codex-result'),
    requestId,
    value: z.union([z.array(catalogEntry).max(5000), oauthCredential]),
  }),
  z.strictObject({
    type: z.literal('codex-failed'),
    requestId,
    reason: z.enum(['auth', 'unavailable']),
  }),
]);

export type WorkerCommand = z.infer<typeof workerCommand>;
export type WorkerReply = z.infer<typeof workerReply>;
