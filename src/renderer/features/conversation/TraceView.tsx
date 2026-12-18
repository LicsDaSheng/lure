import { ArrowRight, Clock3, Ellipsis, Rows2, Search } from 'lucide-react';
import { memo, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { duration } from '../../../../plugins/tools/coding-words';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { ToolCard } from '../../../../plugins/tools/web';
import { MessageImages } from './ChatImages';
import type { ConversationModel } from './conversation-model';
import { progressFor } from './progress';
import {
  matchesTrace,
  type TraceEntry,
  traceEntries,
  traceLabels,
} from './trace-model';
import { useSlices } from './useSlices';

export type TraceProps = {
  model: ConversationModel;
  loadDetail: LoadToolDetail;
  older?: { label: string; loading: boolean; load: () => void };
};

const columns = [
  ['time', '时长', '显示模型和工具的实际耗时'],
  ['turn', '轮次', '显示用户输入轮次'],
  ['call', '调用', '显示每轮的模型调用序号'],
  ['subcall', '子调用', '显示同次模型调用内的工具序号'],
] as const;
const defaults = { time: false, turn: true, call: false, subcall: false };

type Selection = {
  prefix: string;
  selected: boolean;
  select: (id: string) => void;
};

// Spread the projected fields so a streaming delta doesn't redraw every past row.
const TraceRow = memo(function TraceRow({
  columns,
  selected,
  prefix,
  loadDetail,
  select,
  ...entry
}: TraceEntry &
  Selection & {
    columns: typeof defaults;
    loadDetail: LoadToolDetail;
  }) {
  const [open, toggle] = useState(false);
  const { kind, turn, call, subcall, durationMs, text, tool, result, modelId } =
    entry;
  return (
    <div
      className="trace-entry"
      data-kind={kind}
      data-status={tool?.status}
      data-selected={selected}
    >
      <button
        type="button"
        className="trace-row"
        aria-expanded={open}
        id={`${prefix}-${entry.id}`}
        onClick={() => {
          select(entry.id);
          toggle(!open);
        }}
      >
        {columns.time && (
          <span className="trace-time">
            {durationMs !== undefined && duration(durationMs)}
          </span>
        )}
        {columns.turn && (
          <span className="trace-turn">
            {turn ? `第 ${turn} 轮` : call && <i />}
          </span>
        )}
        {columns.call && (
          <span className="trace-index">{call && `调用 ${call}`}</span>
        )}
        {columns.subcall && (
          <span className="trace-index">{subcall && `子 ${subcall}`}</span>
        )}
        <span className="trace-label">
          <span>{traceLabels[kind]}</span>
        </span>
        <span className="trace-text">
          {text}
          {entry.imageCount && ` · ${entry.imageCount} 张图片`}
        </span>
        {tool && (
          <span className="trace-output">
            <ArrowRight size={12} aria-hidden="true" />
            <span>{result}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="trace-detail">
          {modelId && (
            <p>
              {modelId}
              {durationMs !== undefined && ` · ${duration(durationMs)}`}
            </p>
          )}
          {entry.imageCount && (
            <MessageImages id={entry.id} count={entry.imageCount} />
          )}
          {tool ? (
            <ToolCard message={tool} load={loadDetail} defaultOpen />
          ) : (
            <pre>{text}</pre>
          )}
        </div>
      )}
    </div>
  );
});

const Segment = memo(function Segment({
  prefix,
  selected,
  select,
  id,
  kind,
  text,
  durationMs,
  turn,
}: Selection &
  Pick<TraceEntry, 'id' | 'kind' | 'text' | 'durationMs' | 'turn'>) {
  const title = `${traceLabels[kind]} · ${text.slice(0, 80)}${durationMs !== undefined ? ` · ${duration(durationMs)}` : ''}`;
  return (
    <button
      type="button"
      aria-label={`定位${title}`}
      title={title}
      data-kind={kind}
      data-turn={turn}
      aria-pressed={selected}
      onClick={() => {
        select(id);
        const row = document.getElementById(`${prefix}-${id}`);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: 'center' });
      }}
    />
  );
});

export function TraceView({ model, loadDetail, older }: TraceProps) {
  const id = useId();
  const [overview, showOverview] = useState(true);
  const [context, showContext] = useState(true);
  const [visible, setVisible] = useState(defaults);
  const [search, setSearch] = useState('');
  const [selected, select] = useState<string>();
  const layout = useSyncExternalStore(
    model.layout.subscribe,
    model.layout.read,
  );
  const slots = useMemo(
    () => layout.turns.flatMap((turn) => turn.map((row) => row.content)),
    [layout],
  );
  const messages = useSlices(slots);
  const truncated = !!older;
  const entries = useMemo(
    () => traceEntries(messages, truncated),
    [messages, truncated],
  );
  const query = search.trim().toLowerCase();
  const filtered = entries.filter(
    (entry) =>
      (context || (entry.kind !== 'context' && entry.kind !== 'system')) &&
      matchesTrace(entry, query),
  );
  const progress = progressFor(layout);
  return (
    <div className="trace-view">
      <div className="trace-toolbar">
        {columns.map(([key, label, title]) => {
          const Icon = key === 'time' ? Clock3 : Rows2;
          return (
            <button
              type="button"
              key={key}
              title={title}
              aria-pressed={visible[key]}
              onClick={() => setVisible({ ...visible, [key]: !visible[key] })}
            >
              <Icon size={12} aria-hidden="true" />
              {label}
            </button>
          );
        })}
        <button
          type="button"
          aria-label="轨迹选项"
          popoverTarget={`${id}-options`}
        >
          <Ellipsis size={16} />
        </button>
        <div popover="auto" className="trace-options" id={`${id}-options`}>
          <label>
            <input
              type="checkbox"
              checked={overview}
              onChange={() => showOverview(!overview)}
            />
            显示轨迹概览
          </label>
          <label>
            <input
              type="checkbox"
              checked={context}
              onChange={() => showContext(!context)}
            />
            显示系统与上下文
          </label>
        </div>
        <label className="trace-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            placeholder="搜索"
            aria-label="搜索轨迹"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {query && (
            <span>
              {filtered.length}/{entries.length}
            </span>
          )}
        </label>
      </div>
      {overview && filtered.length > 0 && (
        <fieldset className="trace-overview" aria-label="轨迹概览">
          <div className="trace-tracks">
            <span>输入</span>
            <span>模型</span>
            <span>工具</span>
          </div>
          <div className="trace-segments">
            {filtered.map((entry) => (
              <Segment
                key={entry.id}
                id={entry.id}
                prefix={id}
                kind={entry.kind}
                text={entry.text}
                durationMs={entry.durationMs}
                turn={entry.turn}
                selected={selected === entry.id}
                select={select}
              />
            ))}
          </div>
        </fieldset>
      )}
      <section className="trace-list" aria-label="轨迹记录">
        {older && (
          <button
            className="trace-older"
            type="button"
            disabled={older.loading}
            onClick={older.load}
          >
            {older.label}
          </button>
        )}
        {filtered.map((entry) => (
          <TraceRow
            key={entry.id}
            {...entry}
            columns={visible}
            selected={selected === entry.id}
            prefix={id}
            loadDetail={loadDetail}
            select={select}
          />
        ))}
        {!filtered.length && (
          <p className="trace-empty">
            {query ? '没有匹配的记录' : '暂无轨迹记录'}
          </p>
        )}
        {layout.running && (
          <p className="trace-live" role="status">
            {layout.executing
              ? '正在执行工具…'
              : layout.thinking
                ? '正在思考…'
                : progress.label}
          </p>
        )}
      </section>
    </div>
  );
}
