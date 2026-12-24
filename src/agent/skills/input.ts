import type { Api, Model } from '@earendil-works/pi-ai';
import type { UserInput } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import {
  type ChatChoice,
  chatChoice,
  type ProjectContext,
  skillInputData,
  type Turn,
} from '../../shared/chat';
import { SkillFailure } from '../../shared/skills';
import type { EnvironmentManager } from '../environment/manager';
import { userSummary, withImages } from '../images';
import { SkillCatalog } from './catalog';
import { explicitPrompt } from './prompt';

type Input = Pick<Turn, 'text' | 'images' | 'skills'>;

// 模型内容和展示数据由同一 Durable input 原子写入。后续的恢复、重试、
// 队列投影和历史读取都不要重新访问文件、解析用户的 @ 文本或读取脚本。
export async function prepareInput(
  { text, images, skills }: Input,
  mode: 'input' | 'followUp' | 'steer',
  choice: ChatChoice,
  model: Model<Api> | undefined,
  signal: AbortSignal,
  project?: ProjectContext,
  environments?: EnvironmentManager,
  policy = project?.skillPolicy,
) {
  let expanded = text;
  if (skills) {
    try {
      if (!project || !policy || (project.machine && !environments))
        throw new SkillFailure();
      const { machine, projectRoot: cwd } = project;
      const env = environments
        ? environments.environment({ cwd, machine })
        : new NodeExecutionEnv({ cwd });
      const catalog = environments?.skills ?? new SkillCatalog();
      const selected = await catalog.expand(
        env,
        machine,
        policy,
        skills,
        signal,
      );
      expanded = [text, explicitPrompt(selected)].filter(Boolean).join('\n\n');
    } catch (error) {
      // 不跨进程传递文件内容、路径或解析错误。
      if (error instanceof SkillFailure) throw error;
      throw new SkillFailure();
    }
  }
  const content = images
    ? await withImages(expanded, images, model, signal)
    : expanded;
  const data = skills ? { choice, text, skills } : choice;
  const entry =
    mode !== 'steer' || skills ? { kind: `lure.${mode}`, data } : undefined;
  return { content, entry };
}

export function inputChoice(data: unknown) {
  return (
    chatChoice.safeParse(data).data ??
    skillInputData.safeParse(data).data?.choice
  );
}

export function visibleInput(
  content: UserInput,
  entry?: { kind: string; data?: unknown },
) {
  if (
    entry &&
    ['lure.input', 'lure.followUp', 'lure.steer'].includes(entry.kind) &&
    entry.data &&
    typeof entry.data === 'object' &&
    'skills' in entry.data
  ) {
    const { text, skills } = skillInputData.parse(entry.data);
    const count =
      typeof content === 'string'
        ? 0
        : content.filter((part) => part.type === 'image').length;
    return { text, skills, ...(count && { imageCount: count }) };
  }
  return userSummary(content);
}
