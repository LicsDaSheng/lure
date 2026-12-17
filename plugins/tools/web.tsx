import { ChevronRight, ListChecks, LoaderCircle } from 'lucide-react';
import { memo, useState } from 'react';
import type { ToolRecord } from '../../src/shared/chat';
import {
  type CardProps,
  cardFor,
  GenericDetail,
  InputBlock,
} from './coding-cards';
import { duration } from './coding-words';
import type { LoadToolDetail } from './contract';

export { type Card, type CardProps, registerToolCard } from './coding-cards';

import './coding-cards.css';
import './code-block.css';

export const ToolCard = memo(function ToolCard({ message, load }: CardProps) {
  const [open, setOpen] = useState(false);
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
      data-message-id={message.id}
      aria-label={`${label} ${message.path}`.trim()}
      data-status={status}
    >
      {hasDetail ? (
        <details onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>{line}</summary>
          {open && input && <InputBlock {...input} />}
          {open && Detail && (
            <Detail key={changes?.source} message={message} load={load} />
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

export const ToolActivity = memo(
  function ToolActivity({
    steps,
    load,
  }: {
    steps: ToolRecord[];
    load?: LoadToolDetail;
  }) {
    const [open, setOpen] = useState(false);
    const first = steps[0];
    if (!first) return null;
    if (steps.length === 1) return <ToolCard message={first} load={load} />;
    const counts = new Map<string, number>();
    let failed = 0,
      unknown = 0,
      active = 0,
      ms = 0,
      timed = false;
    let current: ToolRecord | undefined;
    for (const step of steps) {
      counts.set(step.name, (counts.get(step.name) ?? 0) + 1);
      if (step.status === 'failed') failed++;
      if (step.status === 'unconfirmed') unknown++;
      if (step.status === 'running' || step.status === 'pending') {
        active++;
        if (!current || step.status === 'running') current = step;
      }
      if (step.durationMs !== undefined) {
        timed = true;
        ms += step.durationMs;
      }
    }
    const summary = Array.from(
      counts,
      ([name, count]) => cardFor(name).summary?.(count) ?? `${name} × ${count}`,
    ).join(' · ');
    const title = current && cardFor(current.name).describe(current);
    const live =
      current &&
      title &&
      `${current.status === 'pending' ? '等待执行' : (cardFor(current.name).running?.(current) ?? current.text)} ${title.target || title.label}`;
    return (
      <article className="work-activity" data-message-id={first.id}>
        <button
          className="work-activity-toggle"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {live ? (
            <LoaderCircle size={15} className="work-spin" aria-hidden="true" />
          ) : (
            <ListChecks size={16} aria-hidden="true" />
          )}
          <span className="work-activity-label" title={summary}>
            {live || summary}
          </span>
          <span className="work-count">
            {active ? `${active} 进行中 · ` : ''}
            {steps.length} 步
          </span>
          {failed > 0 && <span className="work-failed">{failed} 失败</span>}
          {unknown > 0 && (
            <span className="work-unknown">{unknown} 未确认</span>
          )}
          {timed && (
            <span className="work-elapsed" title="各工具耗时之和，包含并行时间">
              累计 {duration(ms)}
            </span>
          )}
          <ChevronRight className="work-chevron" size={14} aria-hidden="true" />
        </button>
        {open && (
          <ol className="work-steps" aria-label="执行步骤">
            {steps.map((step) => (
              <li key={step.id}>
                <ToolCard message={step} load={load} />
              </li>
            ))}
          </ol>
        )}
      </article>
    );
  },
  (before, after) =>
    before.load === after.load &&
    before.steps.length === after.steps.length &&
    before.steps.every((step, index) => step === after.steps[index]),
);
