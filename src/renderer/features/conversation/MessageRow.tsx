import { memo, useState, useSyncExternalStore } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import { AgentLink } from '../../../../plugins/subagents/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { ToolCard, ToolResult } from '../../../../plugins/tools/web';
import { SaveAnswer } from '../library/Library';
import { MessageImages } from './ChatImages';
import type { Row } from './conversation-model';
import { thoughtIcon } from './progress';
import { ThoughtRow } from './ThoughtRow';

function Summary({
  id,
  reason,
  text,
}: {
  id: string;
  reason: 'threshold' | 'overflow' | 'manual';
  text: string;
}) {
  const [open, setOpen] = useState(false);
  const label = {
    manual: '已手动压缩上下文',
    threshold: '已自动压缩上下文',
    overflow: '上下文超限，已压缩',
  }[reason];
  return (
    <article className="chat-compaction" data-message-id={id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} · {open ? '收起摘要' : '查看摘要'}
      </button>
      {open && <Markdown className="chat-compaction-text" text={text} />}
    </article>
  );
}

// Mounted rows follow their own slot, never the whole run. Collapsed groups mount no details.
export const MessageRow = memo(function MessageRow({
  row,
  load,
  streaming = false,
  expanded,
  grouped,
  modelId,
  result,
  completed,
}: {
  completed?: boolean;
  row: Row;
  load?: LoadToolDetail;
  streaming?: boolean;
  expanded?: boolean;
  grouped?: boolean;
  modelId?: string;
  result?: boolean;
}) {
  const message = useSyncExternalStore(row.content.subscribe, row.content.read);
  if (message.role === 'compaction') return <Summary {...message} />;
  if (message.role === 'tool') {
    if (message.agent && !result)
      return (
        <article data-message-id={message.id}>
          <AgentLink agent={message.agent} card />
        </article>
      );
    const Card = result ? ToolResult : ToolCard;
    return <Card message={message} load={load} />;
  }
  if (message.role === 'thought') {
    return grouped ? (
      <article className="chat-thought" aria-label="模型思考">
        <h4>{thoughtIcon}思考过程</h4>
        <Markdown className="chat-thought-text" text={message.text} />
      </article>
    ) : (
      <ThoughtRow
        id={message.id}
        text={message.text}
        streaming={streaming}
        expanded={expanded}
      />
    );
  }
  if (message.sender)
    return (
      <article className="agent-report" data-message-id={message.id}>
        <AgentLink agent={message.sender} />
        <Markdown text={message.text} />
      </article>
    );
  if (grouped) return <Markdown text={message.text} />;
  const user = message.role === 'user';
  return (
    <article
      data-message-id={message.id}
      className={user ? 'chat-user-message' : 'chat-answer'}
      aria-label={user ? '你的消息' : '助手回复'}
    >
      <h3 className="sr-only">
        {user ? '你' : (message.modelId ?? modelId ?? '助手')}
      </h3>
      {user ? (
        <>
          {message.imageCount && (
            <MessageImages id={message.id} count={message.imageCount} />
          )}
          {message.text.trim() && (
            <div className="chat-user-bubble">{message.text}</div>
          )}
        </>
      ) : (
        <>
          <Markdown text={message.text} />
          {completed && <SaveAnswer body={message.text} id={message.id} />}
        </>
      )}
    </article>
  );
});
