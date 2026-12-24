import { CornerDownRight, ListOrdered, X } from 'lucide-react';
import { useState } from 'react';
import type { QueuedMessage } from '../../../shared/chat';
import { MessageImages } from './ChatImages';
import { MessageSkills } from './MessageSkills';

type QueueProps = {
  items: QueuedMessage[];
  disabled: boolean;
  withdraw: (id: string) => void;
};

function QueueGroup({
  items,
  disabled,
  withdraw,
  mode,
}: QueueProps & {
  mode: QueuedMessage['mode'];
}) {
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<string>();
  if (!items.length) return null;
  const followUp = mode === 'followUp';
  const label = followUp ? '后续执行' : '补充当前任务';
  const Icon = followUp ? ListOrdered : CornerDownRight;
  return (
    <section aria-label={followUp ? '待处理的后续消息' : '待处理的补充消息'}>
      <div className="queue-heading">
        <Icon size={14} aria-hidden="true" />
        <span aria-live="polite">
          {label} · {items.length}
        </span>
        {items.length > 3 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? '收起' : '展开全部'}
          </button>
        )}
      </div>
      <ol>
        {(expanded ? items : items.slice(0, 3)).map(
          ({ id, text, imageCount, skills }, index) => (
            <li key={id}>
              <span aria-hidden="true">{index + 1}.</span>
              <button
                type="button"
                className="queue-text"
                aria-expanded={preview === id}
                title={preview === id ? '收起消息' : '查看完整消息'}
                onClick={() => setPreview(preview === id ? undefined : id)}
              >
                <span>
                  <MessageSkills skills={skills} />
                  {imageCount ? `[${imageCount} 张图片] ` : ''}
                  {text}
                </span>
              </button>
              {preview === id && imageCount && (
                <MessageImages id={id} count={imageCount} queued />
              )}
              <button
                type="button"
                className="queue-withdraw"
                disabled={disabled}
                aria-label={`撤回第 ${index + 1} 条${followUp ? '后续' : '补充'}消息`}
                title="撤回消息"
                onClick={() => withdraw(id)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

export function MessageQueue({ items, ...props }: QueueProps) {
  return (
    <div className="message-queue">
      {(['steer', 'followUp'] as const).map((mode) => (
        <QueueGroup
          key={mode}
          mode={mode}
          items={items.filter((item) => item.mode === mode)}
          {...props}
        />
      ))}
    </div>
  );
}
