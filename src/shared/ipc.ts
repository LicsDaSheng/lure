import { z } from 'zod';
import { code } from './errors';
import type { Status } from './events';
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
]);
export type Command = z.infer<typeof command>;
export const response = z.discriminatedUnion('ok', [
  z.strictObject({
    requestId,
    ok: z.literal(true),
    value: z.union([preferences, health]),
  }),
  z.strictObject({ requestId, ok: z.literal(false), error: code }),
]);
export interface Bridge {
  system: { health(): Promise<z.infer<typeof health>> };
  settings: {
    get(): Promise<Preferences>;
    update(params: Preferences): Promise<Preferences>;
  };
  agent: { subscribe(fn: (value: Status) => void): () => void };
}
export const workerCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ping'), requestId }),
  z.strictObject({ type: z.literal('close') }),
]);
export const workerReply = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('pong'), requestId }),
]);
