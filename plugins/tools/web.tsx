import { ChevronRight, LoaderCircle } from 'lucide-react';
import { memo } from 'react';
import {
  type CardProps,
  cardFor,
  GenericDetail,
  InputBlock,
} from './coding-cards';
import { duration } from './coding-words';
import { useExpansion } from './expansion';
import { FullToolContent } from './use-tool-content';

export {
  type Card,
  type CardProps,
  cardFor,
  registerToolCard,
} from './coding-cards';

import './coding-cards.css';

export const ToolCard = memo(function ToolCard({
  message,
  load,
  full = false,
  defaultOpen = full,
}: CardProps & { defaultOpen?: boolean; full?: boolean }) {
  const [open, setOpen] = useExpansion(`tool:${message.id}`, defaultOpen);
  const card = cardFor(message.name);
  const Detail =
    card.detail ?? (message.preview !== undefined ? GenericDetail : undefined);
  const { icon: Icon, label, target } = card.describe(message);
  const input = card.input?.(message);
  const hasDetail = (input || Detail) && (card.expandable?.(message) ?? true);
  const { changes, status } = message;
  const description = card.description?.(message);
  const text =
    (status === 'failed'
      ? card.failure?.(message)
      : status === 'running'
        ? card.running?.(message)
        : undefined) ?? message.text;
  const heading = (
    <span className="work-entry-heading">
      {hasDetail && (
        <ChevronRight className="work-chevron" size={14} aria-hidden="true" />
      )}
      {status === 'running' ? (
        <LoaderCircle size={14} className="work-spin" aria-hidden="true" />
      ) : (
        <Icon size={14} aria-hidden="true" />
      )}
      <span className="work-target" title={message.path}>
        {label}
        {target && (
          <>
            {' '}
            <code>{target}</code>
          </>
        )}
      </span>
      <span className="work-status">
        {changes && (
          <span className="work-stat">
            {changes.source === 'proposed' && '计划 '}
            <span data-diff="add">+{changes.additions}</span>{' '}
            <span data-diff="remove">-{changes.deletions}</span>
          </span>
        )}
        <span className="work-state" title={text}>
          {text}
        </span>
        {message.durationMs !== undefined && (
          <span className="work-duration">
            {' '}
            · {duration(message.durationMs)}
          </span>
        )}
      </span>
    </span>
  );
  const line = (
    <>
      {heading}
      {description && (
        <span className="work-description" title={description}>
          {description}
        </span>
      )}
    </>
  );
  return (
    <article
      className="work-entry"
      data-full={full || undefined}
      data-message-id={message.id}
      aria-label={`${label} ${message.path}`.trim()}
      data-status={status}
    >
      {hasDetail ? (
        <details
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>{line}</summary>
          {open && (
            <FullToolContent value={full}>
              {input && <InputBlock {...input} />}
              {Detail && (
                <Detail key={changes?.source} message={message} load={load} />
              )}
            </FullToolContent>
          )}
        </details>
      ) : (
        line
      )}
    </article>
  );
});

export const ToolResult = memo(function ToolResult({
  message,
  load,
}: CardProps) {
  const { result: Result, hasResult } = cardFor(message.name);
  if (!Result || !(hasResult?.(message) ?? message.status === 'success'))
    return null;
  return <Result message={message} load={load} />;
});
