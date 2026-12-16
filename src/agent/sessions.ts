import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  createRegistry,
  Harness,
  ROOT_CONVERSATION_ID,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import type { ProjectContext } from '../shared/chat';
import { offline } from './models';
import { projectPolicy } from './project-policy';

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
  resuming = false,
): ReturnType<typeof Harness.open> {
  const db = await storage(dir, existing);
  try {
    const registry = createRegistry();
    const access = !readOnly && project;
    if (access) {
      registry.install(CodingTools);
      // registry.install(projectPolicy(access));  暂不限制项目访问路径要求
    }
    return await Harness.open(
      db,
      {
        models: source.models,
        registry,
        env: access
          ? () =>
              new NodeExecutionEnv({
                cwd: access.projectRoot,
                shellPath:
                  process.platform === 'win32' ? undefined : process.env.SHELL,
              })
          : undefined,
        readOnly,
        settings: {
          toolExecution: 'sequential',
          followUpMode: 'one-at-a-time',
          // 失败后撤回尚未处理的补充和后续消息，不留给下次发送或恢复。
          afterFailedRun: 'withdraw',
          stream: { transport: 'sse', maxRetries: 0, timeoutMs: 120000 },
          // 硬中断计为一次失败，仅明确恢复时允许 SDK 继续一次生成。
          retry: resuming
            ? { enabled: true, maxRetries: 1, baseDelayMs: 100 }
            : { enabled: false },
        },
      },
      ctx,
    );
  } catch (error) {
    await db.close(ctx);
    throw error;
  }
}
