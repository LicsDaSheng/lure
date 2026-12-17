import { ChevronRight, ListChecks } from 'lucide-react';
import { memo, useMemo, useState, useSyncExternalStore } from 'react';
import { duration } from '../../../../plugins/tools/coding-words';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { cardFor } from '../../../../plugins/tools/web';
import type { ToolRecord } from '../../../shared/chat';
import type { Row } from './conversation-model';
import { MessageRow } from './MessageRow';
import { busyIcon, type Progress, thoughtIcon } from './progress';

function useActivitySummary(steps: Row[]) {
  const group = useMemo(() => {
    const slots = steps.flatMap((row) => (row.summary ? [row.summary] : []));
    let snapshot = slots.map((slot) => slot.read());
    return {
      subscribe(listener: () => void) {
        const off = slots.map((slot) => slot.subscribe(listener));
        return () => {
          for (const release of off) release();
        };
      },
      read() {
        if (slots.some((slot, i) => slot.read() !== snapshot[i]))
          snapshot = slots.map((slot) => slot.read());
        return snapshot;
      },
    };
  }, [steps]);
  return useSyncExternalStore(group.subscribe, group.read);
}

export const Activity = memo(
  function Activity({
    steps,
    progress,
    load,
  }: {
    steps: Row[];
    progress?: Progress;
    load?: LoadToolDetail;
  }) {
    const [open, setOpen] = useState(false);
    const calls = useActivitySummary(steps);
    const first = steps[0];
    if (!first) return null;
    const counts = new Map<string, number>();
    let failed = 0,
      unknown = 0,
      active = 0,
      ms = 0,
      timed = false;
    let current: ToolRecord | undefined;
    for (const step of calls) {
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
    const tools = Array.from(
      counts,
      ([name, count]) => cardFor(name).summary?.(count) ?? `${name} × ${count}`,
    ).join(' · ');
    const onlyThoughts = steps.every((step) => step.role === 'thought');
    const summary = tools || (onlyThoughts ? '思考过程' : '执行过程');
    const title = current && cardFor(current.name).describe(current);
    const live =
      current && title
        ? {
            icon: busyIcon,
            label: `${current.status === 'pending' ? '等待执行' : (cardFor(current.name).running?.(current) ?? current.text)} ${title.target || title.label}`,
          }
        : progress;
    return (
      <article className="work-activity" data-message-id={first.id}>
        <button
          className="work-activity-toggle"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {live?.icon ??
            (onlyThoughts ? (
              thoughtIcon
            ) : (
              <ListChecks size={16} aria-hidden="true" />
            ))}
          <span className="work-activity-label" title={summary}>
            {live?.label || summary}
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
                <MessageRow row={step} load={load} grouped />
              </li>
            ))}
          </ol>
        )}
      </article>
    );
  },
  (before, after) =>
    before.load === after.load &&
    before.progress === after.progress &&
    before.steps.length === after.steps.length &&
    before.steps.every((step, index) => step === after.steps[index]),
);
