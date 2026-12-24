import { z } from 'zod';
import { type Command, command, response } from '../../shared/ipc';
import { SkillFailure } from '../../shared/skills';
import { ModelFailure } from '../models/discovery';
import { LibraryFailure } from '../repositories/library';
import { ChatInterrupted } from '../runtime/host';
import { ProjectFailure } from '../services/projects';
import { ProxyFailure } from '../services/proxy';
import { WorkspaceFailure } from '../services/workspaces';
export function controller(execute: (cmd: Command) => Promise<unknown>) {
  return async (allowed: boolean, raw: unknown) => {
    const parsed = command.safeParse(raw);
    const id = z.object({ requestId: z.uuid() }).safeParse(raw);
    const requestId = id.data?.requestId ?? crypto.randomUUID();
    if (!allowed || !parsed.success)
      return { requestId, ok: false, error: allowed ? 'invalid' : 'denied' };
    const start = performance.now();
    const op = parsed.data.op;
    try {
      return response.parse({
        requestId,
        ok: true,
        value: await execute(parsed.data),
      });
    } catch (failure) {
      const error =
        failure instanceof SkillFailure || failure instanceof LibraryFailure
          ? failure.code
          : failure instanceof ChatInterrupted
            ? failure.reason
            : failure instanceof WorkspaceFailure
              ? 'workspace'
              : (failure instanceof ModelFailure ||
                    failure instanceof ProxyFailure ||
                    failure instanceof ProjectFailure) &&
                  (failure.code === 'invalid' ||
                    failure.code === 'busy' ||
                    failure.code === 'recovery' ||
                    failure.code === 'unavailable')
                ? failure.code
                : op === 'system.health'
                  ? 'unavailable'
                  : 'storage';
      console.warn(requestId, op, error);
      return { requestId, ok: false, error };
    } finally {
      console.info(requestId, op, Math.round(performance.now() - start));
    }
  };
}
