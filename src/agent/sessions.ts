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
import { agentTasks } from '../../plugins/subagents/worker';
import type { ProjectContext } from '../shared/chat';
import { type RunActivity, trackCommands } from './activity';
import type { EnvironmentManager } from './environment/manager';
import { retryPolicy } from './model-retry';
import { offline } from './models';
import { projectContextSections } from './project-context';
import type { ProjectToolPlan } from './project-tools';
import { SkillCatalog } from './skills/catalog';
import { skillSection } from './skills/prompt';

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
  activity?: RunActivity,
  plan?: ProjectToolPlan,
  environments?: EnvironmentManager,
): ReturnType<typeof Harness.open> {
  const db = await storage(dir, existing);
  try {
    const registry = createRegistry();
    registry.install(agentTasks);
    const access = readOnly ? undefined : project;
    if (access?.machine && !environments) throw Error('缺少远程执行环境');
    if (access && plan) {
      for (const extension of plan.extensions) registry.install(extension);
    }
    if (!readOnly) {
      registry.install({
        name: 'lure.project-context',
        sections: [
          ...projectContextSections(
            project?.projectRoot,
            project?.machine?.name,
          ),
          skillSection(project, environments?.skills ?? new SkillCatalog()),
        ],
      });
    }
    return await Harness.open(
      db,
      {
        models: source.models,
        registry,
        env: access
          ? ({ cwd }) => {
              const root = cwd ?? access.projectRoot;
              if (
                root !== access.projectRoot &&
                !access.agentWorktrees?.some((tree) => tree.path === root)
              )
                throw Error('工作区不可用');
              const env = environments
                ? environments.environment({
                    cwd: root,
                    machine: access.machine,
                  })
                : new NodeExecutionEnv({
                    cwd: root,
                    shellPath:
                      process.platform === 'win32'
                        ? undefined
                        : process.env.SHELL,
                  });
              return trackCommands(env, activity);
            }
          : undefined,
        readOnly,
        settings: {
          toolExecution: 'parallel',
          followUpMode: 'one-at-a-time',
          // 失败后撤回尚未处理的补充和后续消息，不留给下次发送或恢复。
          afterFailedRun: 'withdraw',
          stream: { transport: 'sse', maxRetries: 0, timeoutMs: 120000 },
          retry: retryPolicy(resuming),
        },
      },
      ctx,
    );
  } catch (error) {
    await db.close(ctx);
    throw error;
  }
}
