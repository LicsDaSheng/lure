import type { Context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import { validateToolArguments } from '@earendil-works/pi-ai/utils/validation';
import {
  AgentDoc,
  configure,
  defineExtension,
  defineTool,
  type EntryId,
  type Harness,
  LiveDoc,
  ROOT_CONVERSATION_ID as root,
  type TaskId,
  type ToolExecutionApi,
  type ToolRegistration,
  type Tx,
} from '@earendil-works/pi-durable';
import { CODEMODE_TOOL_NAME } from '@earendil-works/pi-durable/codemode';
import type { ProjectContext } from '../../src/shared/chat';
import { type AgentAction, type AgentControl, agentAction } from './contract';
import {
  Agents,
  available,
  capacity,
  changeArchive,
  type Member,
  maxParallelAgents,
  member,
  restore,
  stateOf,
  type Team,
} from './registry';
import { Anchor, type Answer, Carrier, deliver } from './tasks';

// 运行时定义始终注册，即使用户此时没有授权创建新的子代理，也能放弃中断任务。
export const agentTasks = defineExtension({
  name: 'lure.subagent.tasks',
  tasks: [Anchor, Carrier],
});
const reply = defineTool({
  name: 'reply',
  description:
    '按任务要求的 JSON Schema 提交最终结果。单独调用，不要同时执行其他工具。',
  parameters: { type: 'object', additionalProperties: true },
  callers: ['model'],
  replay: 'safe',
  async execute(args, api, ctx) {
    const row = (await api.snapshot(Agents, root, ctx))?.members.find(
      (m) => m.id === api.conversationId,
    );
    if (!row?.schema) throw Error('未请求结构化结果');
    const result: JsonValue = validateToolArguments(
      { name: 'reply', description: '提交结果', parameters: row.schema },
      {
        type: 'toolCall',
        name: 'reply',
        id: api.callId,
        arguments: args as Record<string, JsonValue>,
      },
    );
    return {
      output: [{ type: 'text', text: '已提交' }],
      details: result,
      control: { terminate: true },
    };
  },
});
const name = { type: 'string', minLength: 1, maxLength: 80 };
const text = { type: 'string', minLength: 1, maxLength: 64000 };
const parameters = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: agentAction.options },
    name,
    to: name,
    task: text,
    message: text,
    context: { type: 'string', enum: ['fresh', 'fork'] },
    model: {
      type: ['string', 'null'],
      description: '同服务商中已启用的模型 ID；null 跟随主模型。',
    },
    location: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['folder'],
      properties: { folder: { type: 'string', minLength: 1 } },
      description: '使用 list 返回的工作目录；null 跟随主对话。',
    },
    tools: { type: ['array', 'null'], items: { type: 'string' }, maxItems: 64 },
    archive: { type: 'boolean' },
    archived: { type: 'boolean' },
    wait: { type: 'boolean' },
    once: { type: 'boolean' },
    schema: { type: 'object' },
  },
};
type Args = {
  action: AgentAction;
  name?: string;
  to?: string;
  task?: string;
  message?: string;
  context?: 'fresh' | 'fork';
  model?: string | null;
  location?: { folder: string } | null;
  tools?: string[] | null;
  archive?: boolean;
  archived?: boolean;
  wait?: boolean;
  once?: boolean;
  schema?: Record<string, JsonValue>;
};
function named(team: Team, name?: string) {
  const found =
    team.members.find((m) => m.name === name && !m.archived) ??
    team.members.findLast((m) => m.name === name);
  if (!found) throw Error('子代理不存在，请使用 list 查询');
  return found;
}
function output(
  value: JsonValue,
  agent?: { id: number; name: string; carrier?: number },
) {
  return {
    structuredOutput: value,
    output: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(agent && {
      details: {
        id: agent.id,
        name: agent.name,
        ...(agent.carrier !== undefined && { deliveryId: agent.carrier }),
      },
    }),
  };
}
async function stop(
  api: ToolExecutionApi | Harness,
  id: number,
  archive: boolean,
  quiet: boolean,
  ctx: Context,
) {
  const key = await api.commit(async (tx) => {
    const team = await tx.doc(Agents, root);
    const row = member(team, id);
    row.stopCount = (row.stopCount ?? 0) + 1;
    // 已提交但尚未 admit 的任务不会被 child.abort 命中，必须一并标记。
    row.cancelled ??= {};
    for (const id of row.carriers)
      row.cancelled[id] = quiet ? 'quiet' : 'notify';
    if (archive) row.archived = true;
    return row.id;
  }, ctx);
  const child = await api.conversation(key, ctx);
  await child?.abort(ctx);
}
function workspace(project: ProjectContext, location: Args['location']) {
  if (!location || location.folder === project.projectRoot) return;
  const tree = project.agentWorktrees?.find((t) => t.path === location.folder);
  if (!tree) throw Error('请选择 list 返回的工作目录');
  return tree.id;
}

function folder(project: ProjectContext, row: Member) {
  return row.workspaceId
    ? project.agentWorktrees?.find((t) => t.id === row.workspaceId)?.path
    : project.projectRoot;
}

export async function controlAgent(
  harness: Harness,
  op: AgentControl,
  ctx: Context,
  project?: ProjectContext,
) {
  if (op.action === 'stopMain')
    return (await harness.conversation(root, ctx))?.abort(ctx);
  if (op.action === 'stop' || op.action === 'archive')
    return stop(harness, op.id, op.action === 'archive', false, ctx);
  if (op.action === 'restore')
    return harness.commit((tx) => changeArchive(tx, op.id, false), ctx);
  if (op.action !== 'send' || !project) throw Error('无效操作');
  const main = await harness.conversation(root, ctx);
  if (!main) throw Error('主对话缺失');
  const { tools } = await main.agent(ctx);
  await harness.commit(async (tx) => {
    const team = await tx.doc(Agents, root);
    const row = member(team, op.id);
    await setup(tx, row, tools, project);
    capacity(team, row);
    restore(team, row);
    await deliver(tx, {
      to: row.id,
      from: root,
      mode: 'person',
      text: op.text,
    });
  }, ctx);
  harness.resume();
}
async function setup(
  tx: Tx,
  row: Member,
  all: readonly ToolRegistration[],
  project: ProjectContext,
) {
  // 主对话的工具集是上限。继承随本轮更新，显式白名单（包括空列表）不扩大。
  const parent = await tx.doc(AgentDoc, root);
  if (!parent.model || parent.model.provider !== row.provider)
    throw Error('请使用原服务商');
  if (row.inheritModel) row.modelId = parent.model.modelId;
  if (
    row.modelId !== parent.model.modelId &&
    !project.agentModels?.includes(row.modelId)
  )
    throw Error('模型不可用');
  const cwd = folder(project, row);
  if (!cwd) throw Error('子代理的工作区不可用');
  if (row.inheritTools) row.tools = all.map((t) => t.name);
  const tools = all.filter((tool) => row.tools.includes(tool.name));
  if (row.schema) tools.push(reply);
  // fork 复用的是历史时点的配置，执行策略应与这次委派一致。
  await configure(tx, row.id, {
    thinkingLevel: parent.thinkingLevel ?? null,
    maxTurns: parent.maxTurns ?? null,
    // Durable 按扩展名过滤；仅过滤工具不会移除脚本 API 的提示段。
    extensions: tools.some((t) => t.name === CODEMODE_TOOL_NAME)
      ? null
      : { remove: [{ name: CODEMODE_TOOL_NAME }] },
    tools,
    model: { provider: row.provider, modelId: row.modelId },
    cwd,
    instructions: `你是子代理 ${JSON.stringify(row.name)}。只处理被分派的任务，最终回复会自动交给发送方。不得创建子代理。向 main 发送问题使用 subagent.send，不要重复发送最终结果。${row.schema ? `最终必须单独调用 reply，参数符合 ${JSON.stringify(row.schema)}` : ''}`,
  });
}
async function result(
  api: ToolExecutionApi,
  id: TaskId<Answer | null>,
  ctx: Context,
) {
  const { outcome } = (await api.waitForTask(id, ctx)).state;
  if (outcome.status !== 'completed' || !outcome.result)
    return { error: '未收到结果' };
  const answer = outcome.result;
  return 'result' in answer && answer.result !== undefined
    ? { result: answer.result }
    : answer;
}

export function subagents(all: ToolRegistration[], project: ProjectContext) {
  const tool: ToolRegistration = defineTool({
    name: 'subagent',
    description:
      '用户要求使用子代理，或任务明显可以拆分时，调用 subagent。spawn {name,task,context?:fresh|fork,tools?,model?,location?} 创建后台助手。默认全新上下文，跟随主模型、当前目录及全部可用工具；fork 从当前轮之前开始。只读审查可指定 tools:["read"]；[] 只能通信。同一目录并行编辑要避免冲突。' +
      'send {to,message} 追加消息。直接调用后继续工作或结束本轮，结果自动送达，不要轮询。answer {name} 取最新结果；list {archived?} 查状态及可用工具、模型和目录；configure {name,tools?,model?,location?} 修改空闲助手，省略不变，null 恢复继承；stop {name,archive?} 停止。子代理只能 send、answer、list。' +
      '仅 CodeMode 脚本中 spawn/send 可 wait:true，spawn 可 once:true 等待后归档，配 schema 可指定 JSON 对象结构，返回 {text}、{result} 或 {error}，不重复报告。',
    parameters,
    structuredOutputSchema: { type: 'object' },
    replay: 'unsafe',
    async execute(args, api, ctx) {
      const a = args as Args;
      const from = api.conversationId;
      const main = from === root;
      const waits = !!(a.wait || a.once);
      if (!main && !['list', 'send', 'answer'].includes(a.action))
        throw Error('仅主代理可以管理子代理');
      if (
        waits &&
        (!api.callId.includes('/') || !['spawn', 'send'].includes(a.action))
      )
        throw Error('等待只支持脚本内的创建和发送');
      if ((a.once || a.schema) && a.action !== 'spawn')
        throw Error('仅创建时可使用 once 或 schema');
      if (
        a.schema &&
        (!waits ||
          a.schema.type !== 'object' ||
          JSON.stringify(a.schema).length > 16000)
      )
        throw Error('schema 必须是等待模式下的对象结构');
      const team = await api.snapshot(Agents, root, ctx);
      if (!team) throw Error('子代理注册表不可用');
      const me = main ? { id: root, name: 'main' } : member(team, from);
      const offered = all.map((t) => t.name).filter((n) => n !== 'subagent');
      if (a.action === 'list') {
        const agents = await Promise.all(
          team.members
            .filter((m) => a.archived || !m.archived)
            .map(async (m) => ({
              id: m.id,
              name: m.name,
              tools: m.tools,
              model: m.modelId,
              location: { folder: folder(project, m) ?? null },
              archived: m.archived,
              state: stateOf(await api.snapshot(LiveDoc, m.id, ctx)),
            })),
        );
        if (!main) return output({ agents });
        const model = (await api.agent(ctx)).model;
        const models = new Set(project.agentModels);
        if (model) models.add(model.modelId);
        const paths = new Set([
          project.projectRoot,
          ...(project.agentWorktrees ?? []).map((t) => t.path),
        ]);
        return output({
          agents,
          tools: offered,
          limit: maxParallelAgents,
          models: [...models],
          locations: [...paths].map((folder) => ({ folder })),
        });
      }
      if (a.action === 'send' && a.to === 'main') {
        if (main || waits || !a.message?.trim())
          throw Error('无效的主代理消息');
        const mainConversation = await api.conversation(root, ctx);
        if (!mainConversation) throw Error('主对话缺失');
        await mainConversation.submit(
          {
            type: 'input',
            whenBusy: 'steer',
            content: `[子代理 ${JSON.stringify(me.name)}]\n${a.message}`,
            entry: {
              kind: 'lure.agentMessage',
              data: { id: from, name: me.name },
            },
            requestId: `agent-note:${api.taskId}`,
          },
          ctx,
        );
        return output({ sent: true }, { id: root, name: 'main' });
      }
      const existing =
        a.action === 'spawn'
          ? undefined
          : named(team, a.action === 'send' ? a.to : a.name);
      if (existing && a.action === 'answer') {
        const state = stateOf(await api.snapshot(LiveDoc, existing.id, ctx));
        return output(
          { state, ...(state === 'idle' && existing.last) },
          existing,
        );
      }
      if (existing && a.action === 'stop') {
        await stop(api, existing.id, !!a.archive, true, ctx);
        return output({ stopped: true }, existing);
      }
      const sending = a.action === 'send';
      const message = (sending ? a.message : a.task) ?? '';
      const name = a.name ?? '';
      if (a.action !== 'configure' && !message?.trim())
        throw Error('缺少任务或消息');
      if (!sending && !name.trim()) throw Error('需要名称');
      const parent = (await api.agent(ctx)).model;
      if (!parent) throw Error('模型不可用');
      const modelId = a.model ?? parent.modelId;
      if (!sending && !api.models.getModel(parent.provider, modelId))
        throw Error('模型不可用');
      const workspaceId = !sending ? workspace(project, a.location) : undefined;
      const selected = a.tools?.filter((t) => offered.includes(t)) ?? offered;
      const tools = [...new Set([...selected, 'subagent'])];
      const made = await api.commit(async (tx) => {
        const current = await tx.doc(Agents, root);
        let row: Member;
        let anchor: TaskId | undefined;
        if (existing) {
          row = member(current, existing.id);
          if (a.action === 'configure') {
            if (row.carriers.length || (await tx.doc(LiveDoc, row.id)).run)
              throw Error('子代理正在执行');
            if (a.tools !== undefined) {
              row.tools = tools;
              row.inheritTools = a.tools === null;
            }
            if (a.model !== undefined) {
              row.modelId = modelId;
              row.inheritModel = a.model === null;
            }
            if (a.location !== undefined) {
              if (workspaceId) row.workspaceId = workspaceId;
              else delete row.workspaceId;
            }
            await setup(tx, row, all, project);
            return { id: row.id, name: row.name, tools: row.tools };
          }
          if (!sending || row.id === from || (!main && row.archived))
            throw Error('不能向目标发送消息');
          await setup(tx, row, all, project);
          if (!api.models.getModel(row.provider, row.modelId))
            throw Error('请使用原模型');
          capacity(current, row);
          restore(current, row);
        } else {
          available(current, name);
          capacity(current);
          const first =
            a.context === 'fork'
              ? (await tx.doc(LiveDoc, root)).run?.first
              : undefined;
          const at = first
            ? (
                await tx.scanEntries(
                  { conversationId: root, maxEntryId: (first - 1) as EntryId },
                  1,
                )
              ).items[0]?.id
            : undefined;
          anchor = await tx.createTask(Anchor, null, {
            ownership: { kind: 'conversation' },
            conversationId: root,
            background: true,
          });
          const owner = {
            ownership: { kind: 'task' as const, taskId: anchor },
          };
          const child = at
            ? await tx.forkConversation(root, at, owner)
            : await tx.createConversation(owner);
          row = {
            id: child.id,
            name,
            tools,
            inheritTools: a.tools == null,
            inheritModel: a.model == null,
            provider: parent.provider,
            modelId,
            archived: false,
            forked: !!at,
            carriers: [],
            delivered: {},
            stopped: {},
            ...(a.schema && { schema: a.schema }),
            ...(workspaceId && { workspaceId }),
          };
          await setup(tx, row, all, project);
          current.members.push(row);
        }
        const carrier = await deliver(
          tx,
          {
            to: row.id,
            from,
            text: message,
            mode: waits ? 'wait' : 'report',
            ...(a.once && { once: true }),
            ...(a.schema && { schema: true }),
          },
          anchor,
        );
        return { id: row.id, name: row.name, tools: [...row.tools], carrier };
      }, ctx);
      if (waits && made.carrier)
        return output(await result(api, made.carrier, ctx), made);
      return output(
        sending
          ? { sent: true }
          : { name: made.name, conversation: made.id, tools: made.tools },
        made,
      );
    },
  });
  return {
    tool,
    extension: defineExtension({
      name: 'lure.subagents',
      tools: [tool, reply],
    }),
  };
}
