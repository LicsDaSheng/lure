import { memo } from 'react';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { ToolActivity, ToolResult } from '../../../../plugins/tools/web';
import type { ActiveRun, ChatSnapshot, ToolRecord } from '../../../shared/chat';
import { Markdown } from './Markdown';

type Message = ChatSnapshot['messages'][number];
type TextMessage = Exclude<Message, ToolRecord>;
// Only adjacent calls form an activity. Never move a call across an answer or user input.
function rows(turn: Message[]) {
  const items: (TextMessage | ToolRecord[])[] = [];
  for (const message of turn) {
    if (message.role !== 'tool') items.push(message);
    else {
      const previous = items.at(-1);
      if (Array.isArray(previous)) previous.push(message);
      else items.push([message]);
    }
  }
  return items;
}
const Entry = memo(function Entry({ message }: { message: TextMessage }) {
  const user = message.role === 'user';
  return (
    <article
      data-message-id={message.id}
      className={user ? 'chat-user-message' : 'chat-answer'}
      aria-label={user ? '你的消息' : '助手回复'}
    >
      <h3 className="sr-only">{user ? '你' : (message.modelId ?? '助手')}</h3>
      {user ? (
        <div className="chat-user-bubble">{message.text}</div>
      ) : (
        <Markdown text={message.text} />
      )}
    </article>
  );
});

function progressLabel(run: ActiveRun) {
  if (run.stopping) return '正在停止…';
  if (run.action === 'discard') return '正在放弃任务…';
  if (run.action === 'resume') return '正在恢复…';
  return '正在生成…';
}

export const Timeline = memo(function Timeline({
  loadDetail,
  messages,
  run,
  modelId,
}: {
  loadDetail?: LoadToolDetail;
  messages: Message[];
  run?: ActiveRun;
  modelId?: string;
}) {
  const turns: Message[][] = [];
  function append(message: Message) {
    // 截断的历史可能从工具记录或回复开始，恢复任务也不重复插入用户消息。
    const last = turns.at(-1);
    if (!last || message.role === 'user') turns.push([message]);
    else last.push(message);
  }
  for (const message of messages) append(message);
  if (run) {
    if (!run.action && run.text)
      append({ id: `user:${run.id}`, role: 'user', text: run.text });
    for (const record of run.records ?? []) append(record);
    if (run.partial)
      append({
        id: `answer:${run.id}`,
        role: 'assistant',
        text: run.partial,
        modelId,
      });
  }
  const executing =
    !run?.stopping &&
    !run?.action &&
    run?.records?.some(
      (item) =>
        item.role === 'tool' &&
        (item.status === 'pending' || item.status === 'running'),
    );
  return (
    <div className="chat-timeline">
      {turns.map((turn, index) => (
        <section
          key={turn.find((item) => item.role === 'tool')?.id ?? turn[0]?.id}
          className="chat-turn"
          aria-label={`第 ${index + 1} 轮对话`}
        >
          {rows(turn).map((item) =>
            Array.isArray(item) ? (
              <ToolActivity key={item[0]?.id} steps={item} load={loadDetail} />
            ) : (
              <Entry key={item.id} message={item} />
            ),
          )}
          {(!run || index < turns.length - 1) &&
            turn.map(
              (item) =>
                item.role === 'tool' && (
                  <ToolResult
                    key={`result:${item.id}`}
                    message={item}
                    load={loadDetail}
                  />
                ),
            )}
        </section>
      ))}
      {run && !run.partial && !executing && (
        <p className="chat-progress" role="status">
          {progressLabel(run)}
        </p>
      )}
    </div>
  );
});
