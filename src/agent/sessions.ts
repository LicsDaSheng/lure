import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  createRegistry,
  Harness,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import type { ProjectContext } from '../shared/chat';
import { offline } from './models';
import { fileExtension } from './tools';
import { ProjectEnv } from './tools/project';

async function storage(dir: string, existing: boolean) {
  const file = join(dir, 'session.sqlite');
  if (existing && !(await stat(file)).size) throw Error('会话缺失');
  return openNodeSqliteStorage(file);
}
export async function history(dir: string, source = offline()) {
  const harness = await openHarness(dir, source, true);
  try {
    const root = await harness.conversation(ROOT_CONVERSATION_ID, ctx);
    if (!root) throw Error('历史不存在');
    const { items } = await root.entries({}, 100, undefined, ctx);
    return items
      .flatMap((entry) => entry.model ?? [])
      .flatMap((message) =>
        message.role === 'assistant'
          ? message.content.flatMap((part) =>
              part.type === 'text' ? [part.text] : [],
            )
          : [],
      );
  } finally {
    await harness.close(ctx);
  }
}
export async function openHarness(
  dir: string,
  source: Pick<ReturnType<typeof offline>, 'models'>,
  readOnly: boolean,
  existing = readOnly,
  project?: ProjectContext,
): ReturnType<typeof Harness.open> {
  const db = await storage(dir, existing);
  try {
    const registry = createRegistry();
    const access = !readOnly && project?.fileAccess;
    if (access) registry.install(fileExtension);
    return await Harness.open(
      db,
      {
        models: source.models,
        registry,
        env: access ? ({ cwd }) => new ProjectEnv(project, cwd) : undefined,
        readOnly,
        settings: {
          toolExecution: 'sequential',
          stream: { transport: 'sse', maxRetries: 0, timeoutMs: 120000 },
          retry: { enabled: false },
        },
      },
      ctx,
    );
  } catch (error) {
    await db.close(ctx);
    throw error;
  }
}
