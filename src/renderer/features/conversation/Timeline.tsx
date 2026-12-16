import {
  ChevronRight,
  FilePenLine,
  FilePlus2,
  FileText,
  Terminal,
} from 'lucide-react';
import { memo } from 'react';
import type { ActiveRun, ChatSnapshot, ToolRecord } from '../../../shared/chat';
import { Markdown } from './Markdown';

type Message = ChatSnapshot['messages'][number];
const tools = {
  read: { icon: FileText, label: '读取' },
  edit: { icon: FilePenLine, label: '修改' },
  write: { icon: FilePlus2, label: '写入' },
  bash: { icon: Terminal, label: '执行' },
};

function WorkEntry({ message }: { message: ToolRecord }) {
  const { icon: Icon, label } = tools[message.name];
  const heading = (
    <>
      {message.preview !== undefined && (
        <ChevronRight className="work-chevron" size={14} aria-hidden="true" />
      )}
      <Icon size={14} aria-hidden="true" />
      <span className="work-target" title={message.path}>
        {label} <code>{message.path}</code>
      </span>
      <span className="work-status">
        {message.status === 'failed' ? '失败：' : ''}
        {message.text}
      </span>
    </>
  );
  return (
    <article
      className="work-entry"
      aria-label={`${label} ${message.path}`}
      data-status={message.status}
    >
      {message.preview !== undefined ? (
        <details>
          <summary className="work-entry-heading">{heading}</summary>
          <pre>{message.preview || '（空内容）'}</pre>
        </details>
      ) : (
        <div className="work-entry-heading">{heading}</div>
      )}
    </article>
  );
}

const Entry = memo(function Entry({ message }: { message: Message }) {
  if (message.role === 'tool') return <WorkEntry message={message} />;
  const user = message.role === 'user';
  return (
    <article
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

export function Timeline({
  messages,
  run,
  modelId,
}: {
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
  return (
    <div className="chat-timeline">
      {turns.map((turn, index) => (
        <section
          key={turn[0]?.id}
          className="chat-turn"
          aria-label={`第 ${index + 1} 轮对话`}
        >
          {turn.map((message) => (
            <Entry key={message.id} message={message} />
          ))}
        </section>
      ))}
      {run && !run.partial && (
        <p className="chat-progress" role="status">
          {progressLabel(run)}
        </p>
      )}
    </div>
  );
}
