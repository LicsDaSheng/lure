import { z } from 'zod';
import { events } from './constants';

const status = z.strictObject({ type: z.enum(['offline', 'online']) });
export type Status = z.infer<typeof status>;
type Listener = (event: unknown, value: unknown) => void;
export function subscribe(
  bus: {
    on(name: string, fn: Listener): unknown;
    removeListener(name: string, fn: Listener): unknown;
  },
  callback: (value: Status) => void,
) {
  const handler: Listener = (_, value) => {
    const result = status.safeParse(value);
    if (result.success) callback(result.data);
  };
  bus.on(events, handler);
  return () => {
    bus.removeListener(events, handler);
  };
}
