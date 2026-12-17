import { memo, useSyncExternalStore } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { ToolCard, ToolResult } from '../../../../plugins/tools/web';
import { MessageImages } from './ChatImages';
import type { Row } from './conversation-model';
import { thoughtIcon } from './progress';
import { ThoughtRow } from './ThoughtRow';

// Mounted rows follow their own slot, never the whole run. Collapsed groups mount no details.
export const MessageRow = memo(function MessageRow({
  row,
  load,
  streaming = false,
  expanded,
  grouped,
  modelId,
  result,
}: {
  row: Row;
  load?: LoadToolDetail;
  streaming?: boolean;
  expanded?: boolean;
  grouped?: boolean;
  modelId?: string;
  result?: boolean;
}) {
  const message = useSyncExternalStore(row.content.subscribe, row.content.read);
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
        <Markdown text={message.text} />
      )}
    </article>
  );
});
