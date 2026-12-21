import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import {
  type ConversationId,
  defineDoc,
  type Harness,
  LiveDoc,
  type LiveState,
  ROOT_CONVERSATION_ID as root,
  type Tx,
  UsageDoc,
  type UsageState,
} from '@earendil-works/pi-durable';
import type { AgentInfo } from './contract';

// 选项和投递进度随会话提交。运行中/失败等状态始终从 Durable 读取。
export type Member = {
  id: ConversationId;
  name: string;
  tools: string[];
  // 旧记录未标注继承，保留原有白名单和模型，不扩大其权限。
  inheritTools?: boolean;
  inheritModel?: boolean;
  archived: boolean;
  forked: boolean;
  modelId: string;
  provider: string;
  workspaceId?: string;
  schema?: Record<string, JsonValue>;
  carriers: number[];
  delivered: Record<string, number>;
  stopped: Record<string, number>;
  stopCount?: number;
  cancelled?: Record<string, 'notify' | 'quiet'>;
  last?: { text: string; result?: JsonValue };
};
export type Team = { members: Member[] };
export const Agents = defineDoc<Team>({
  kind: 'lure.subagents',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ members: [] }),
  checkpointWhen: () => true,
});
export function member(team: Team, id: number) {
  const item = team.members.find((row) => row.id === id);
  if (!item) throw Error('子代理不存在');
  return item;
}
export function available(team: Team, name: string) {
  if (
    name === 'main' ||
    team.members.some((row) => !row.archived && row.name === name)
  )
    throw Error('子代理名称已使用');
}
export function restore(team: Team, item: Member) {
  if (item.archived) {
    available(team, item.name);
    item.archived = false;
  }
}
// 并行保护属于运行时，不是输入框选项。继续给同一成员发消息不另占名额。
export const maxParallelAgents = 4;
export function capacity(team: Team, item?: Member) {
  if (item?.carriers.length) return;
  if (
    team.members.filter((row) => row.carriers.length).length >=
    maxParallelAgents
  )
    throw Error('已达到子代理并发上限');
}
export async function membership(harness: Harness, id: number) {
  const team = await harness.snapshot(Agents, root, ctx);
  if (!team) throw Error('无子代理');
  return member(team, id);
}
export async function changeArchive(tx: Tx, id: number, archived: boolean) {
  const team = await tx.doc(Agents, root);
  const item = member(team, id);
  if (archived) item.archived = true;
  else restore(team, item);
}
export function stateOf(live?: LiveState) {
  return live?.run
    ? 'working'
    : live?.runFailure?.reason === 'aborted'
      ? 'stopped'
      : live?.runFailure
        ? 'failed'
        : 'idle';
}
export function summary(
  row: Member,
  through: number,
  live?: LiveState,
  usage?: UsageState,
): AgentInfo {
  const { id, name, modelId, tools, archived, forked, workspaceId } = row;
  let tokens = 0,
    cost = 0;
  for (const value of [
    ...Object.values(usage?.models ?? {}),
    ...Object.values(usage?.tools ?? {}),
  ]) {
    tokens += value.totalTokens;
    cost += value.cost.total;
  }
  const activeTools: NonNullable<AgentInfo['activeTools']> = [];
  for (const { callId, name, status } of live?.tools ?? []) {
    if (status !== 'done')
      activeTools.push({
        callId,
        name,
        status: status === 'pending' ? 'pending' : 'running',
      });
  }
  const content = live?.generation?.message?.content ?? [];
  const partial = content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');
  const thought = content
    .flatMap((part) =>
      part.type === 'thinking' && !part.redacted ? [part.thinking] : [],
    )
    .join('\n');
  return {
    id,
    name,
    tools: [...tools],
    modelId,
    archived,
    forked,
    state: stateOf(live),
    through,
    tokens,
    cost,
    ...(workspaceId && { workspaceId }),
    ...(activeTools.length && { activeTools }),
    ...(partial && { partial }),
    ...(thought && { thought }),
  };
}
export async function roster(harness: Harness, recovery: boolean) {
  const team = await harness.snapshot(Agents, root, ctx);
  if (!team?.members.length) return {};
  const agents = await Promise.all(
    team.members.map(async (row) => {
      const child = await harness.conversation(row.id, ctx);
      const entry = (await child?.entries({}, 1, undefined, ctx))?.items[0];
      const info = summary(
        row,
        entry?.id ?? 0,
        await harness.snapshot(LiveDoc, row.id, ctx),
        await harness.snapshot(UsageDoc, row.id, ctx),
      );
      if (recovery && (info.state === 'working' || row.carriers.length)) {
        info.state = 'interrupted';
        delete info.activeTools;
      }
      return info;
    }),
  );
  return { agents };
}
