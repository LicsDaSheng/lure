import { memo, useSyncExternalStore } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { useExpansion } from '../../../../plugins/tools/expansion';
import { ToolCard, ToolResult } from '../../../../plugins/tools/web';
import { AgentMessage, AnswerActions } from './AgentReplies';
import { MessageImages } from './ChatImages';
import type { Row } from './conversation-model';
import { MessageSkills } from './MessageSkills';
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
  const [open, setOpen] = useExpansion(`compaction:${id}`, false);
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
      <AgentMessage
        id={message.id}
        sender={message.sender}
        text={message.text}
      />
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
          <MessageSkills skills={message.skills} />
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
          {completed && <AnswerActions id={message.id} text={message.text} />}
        </>
      )}
    </article>
  );
});
