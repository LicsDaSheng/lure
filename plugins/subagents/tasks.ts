import type { JsonValue } from '@earendil-works/chord/json';
import {
  AssistantEntry,
  type ConversationId,
  defineTask,
  ROOT_CONVERSATION_ID as root,
  type SettledSubmissionRecord,
  SubmissionSettled,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable';
import { Agents, member } from './registry';

// 后台所有权边界：主对话停止或空闲都不影响子对话。
export const Anchor = defineTask<null, { phase: 'done' }, null>({
  name: 'lure.subagent.anchor',
  version: 1,
  initial: () => ({ phase: 'done' }),
  phases: {
    done: (_, runtime, ctx) =>
      runtime.commit(
        () => ({
          status: 'terminal',
          outcome: { status: 'completed', result: null },
        }),
        ctx,
      ),
  },
  abort: (_, runtime, ctx) =>
    runtime.commit(
      () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
      ctx,
    ),
});
export type Delivery = {
  to: ConversationId;
  from: ConversationId;
  text: string;
  mode: 'report' | 'wait' | 'person';
  once?: boolean;
  schema?: boolean;
};
type Checkpoint =
  { phase: 'deliver'; attempt: number } | { phase: 'settled'; attempt: number };
export type Answer = { text: string; result?: JsonValue } | { error: string };
async function outcome(
  tx: Tx,
  settled: SettledSubmissionRecord,
): Promise<Answer> {
  if (settled.status !== 'done' || settled.type !== 'input')
    return {
      error:
        settled.reason === 'aborted'
          ? '已停止'
          : `子代理未完成：${settled.reason ?? '未知原因'}`,
    };
  const message = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0];
  if (message?.role !== 'assistant') return { error: '未找到最终回复' };
  const calls = message.content.filter((p) => p.type === 'toolCall');
  if (calls.some((call) => call.name === 'reply')) {
    const entries = await tx.scanEntries(
      {
        conversationId: settled.conversationId,
        minEntryId: settled.answer,
        order: 'ascending',
      },
      calls.length + 1,
    );
    for (const entry of entries.items) {
      const m = entry.model?.[0];
      if (m?.role === 'toolResult' && m.toolName === 'reply' && !m.isError) {
        const result = m.details as JsonValue;
        return { text: JSON.stringify(result), result };
      }
    }
  }
  return {
    text:
      message.content
        .flatMap((p) => (p.type === 'text' ? [p.text] : []))
        .join('') || '（无正文）',
  };
}
async function release(tx: Tx, input: Delivery, id: number) {
  const team = await tx.doc(Agents, root);
  const row = member(team, input.to);
  row.carriers = row.carriers.filter((key) => key !== id);
  const quiet = row.cancelled?.[id] === 'quiet';
  if (row.cancelled) delete row.cancelled[id];
  if (input.once) row.archived = true;
  return { team, row, quiet };
}
// 结算信号与投递同一事务提交，休眠期间不占用执行槽。回报和去重标记也在同一事务中。
export const Carrier = defineTask<Delivery, Checkpoint, Answer | null>({
  name: 'lure.subagent.carrier',
  version: 1,
  initial: () => ({ phase: 'deliver', attempt: 1 }),
  phases: {
    deliver: async (task, runtime, ctx) => {
      const { to, from, mode, text } = task.input;
      const { attempt } = task.state.checkpoint;
      const child = await runtime.conversation(to, ctx);
      if (!child) throw Error('子对话缺失');
      const key = `result-${attempt}`;
      return runtime.commit(async (tx) => {
        const team = await tx.doc(Agents, root);
        const row = member(team, to);
        if (row.archived || row.cancelled?.[task.id]) {
          await release(tx, task.input, task.id);
          return {
            status: 'terminal',
            outcome: { status: 'completed', result: { error: '已停止' } },
          };
        }
        const author = {
          id: from,
          name: from === root ? 'main' : member(team, from).name,
        };
        await child.admit(tx, {
          type: 'input',
          content:
            attempt === 1
              ? text
              : '请调用 reply 工具，按指定格式返回最终结果。',
          whenBusy: 'steer',
          requestId: `agent:${task.id}:${attempt}`,
          notify: { taskId: task.id, key },
          ...(mode !== 'person' && {
            entry: { kind: 'lure.agentMessage', data: author },
          }),
        });
        return {
          status: 'sleeping',
          signals: [SubmissionSettled.key(key)],
          checkpoint: { phase: 'settled', attempt },
        };
      }, ctx);
    },
    settled: async (task, runtime, ctx) => {
      const { attempt } = task.state.checkpoint;
      const receipt = await runtime.readSignal(
        SubmissionSettled,
        `result-${attempt}`,
        ctx,
      );
      if (receipt?.kind !== 'value') throw Error('缺少子代理结算信号');
      const settled = receipt.value;
      const { from, to, mode, schema } = task.input;
      const target =
        mode === 'report' ? await runtime.conversation(from, ctx) : undefined;
      return runtime.commit(async (tx) => {
        let answer = await outcome(tx, settled);
        if (schema && 'text' in answer && answer.result === undefined) {
          if (attempt === 1)
            return {
              status: 'running',
              checkpoint: { phase: 'deliver', attempt: 2 },
            };
          answer = { error: '子代理没有返回结构化结果' };
        }
        const { team, row, quiet } = await release(tx, task.input, task.id);
        const stopped = settled.reason === 'aborted';
        let report = mode === 'report';
        let answerId: number | undefined;
        if (
          settled.status === 'done' &&
          settled.type === 'input' &&
          'text' in answer
        ) {
          if ((row.delivered[from] ?? 0) >= settled.answer) report = false;
          else if (mode !== 'person') row.delivered[from] = settled.answer;
          row.last = answer;
          answerId = settled.answer;
        } else if (stopped) {
          if (
            quiet ||
            settled.entry === undefined ||
            row.stopped[from] === row.stopCount
          )
            report = false;
          else row.stopped[from] = row.stopCount ?? 0;
        }
        if (report && target) {
          const data = {
            id: to,
            name: row.name,
            deliveryId: task.id,
            ...(answerId !== undefined && { answerId }),
            outcome: stopped
              ? 'stopped'
              : 'error' in answer
                ? 'failed'
                : 'answered',
          };
          const content = `[子代理 ${JSON.stringify(row.name)} · ${data.outcome}]\n${'error' in answer ? answer.error : answer.text}`;
          const entry = { kind: 'lure.agentReport', data };
          if (from !== root && member(team, from).archived) {
            await target.admit(tx, {
              type: 'write',
              entry: {
                ...entry,
                model: [{ role: 'user', content, timestamp: runtime.now() }],
              },
            });
          } else
            await target.admit(tx, {
              type: 'input',
              content,
              entry,
              whenBusy: 'steer',
              requestId: `report:${task.id}`,
            });
        }
        return {
          status: 'terminal',
          outcome: {
            status: 'completed',
            result: mode === 'wait' ? answer : null,
          },
        };
      }, ctx);
    },
  },
  abort: (task, runtime, ctx) =>
    runtime.commit(async (tx) => {
      await release(tx, task.input, task.id);
      return { status: 'terminal', outcome: { status: 'aborted' } };
    }, ctx),
});
export async function deliver(tx: Tx, input: Delivery, anchor?: TaskId) {
  const team = await tx.doc(Agents, root);
  const id = await tx.createTask(
    Carrier,
    input,
    anchor
      ? { ownership: { kind: 'task', taskId: anchor } }
      : {
          ownership: { kind: 'conversation' },
          conversationId: input.from,
          background: true,
        },
  );
  member(team, input.to).carriers.push(id);
  return id;
}
