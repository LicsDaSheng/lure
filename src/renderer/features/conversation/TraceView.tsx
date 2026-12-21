import { ArrowRight, Clock3, Ellipsis, Rows2, Search, X } from 'lucide-react';
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { LoadButton } from '../../../../plugins/tools/code-block';
import { duration } from '../../../../plugins/tools/coding-words';
import type {
  ContextRef,
  LoadToolDetail,
} from '../../../../plugins/tools/contract';
import { usePagedContent } from '../../../../plugins/tools/use-tool-content';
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
  openFile?: (path: string) => void;
  locate?: (turn: string) => void;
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
  expanded,
  setOpen,
  select,
  ...entry
}: TraceEntry &
  Selection & {
    columns: typeof defaults;
    expanded: boolean;
    setOpen: (open: boolean) => void;
  }) {
  const { kind, turn, call, subcall, durationMs, text, tool, result } = entry;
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
        title={text.slice(0, 120)}
        aria-expanded={expanded}
        aria-controls={expanded ? `${prefix}-detail` : undefined}
        id={`${prefix}-${entry.id}`}
        onClick={() => {
          select(entry.id);
          setOpen(!expanded);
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
    </div>
  );
});

function ContextDetail({
  source: { entryId, messageIndex },
  load,
}: {
  source: ContextRef;
  load: LoadToolDetail;
}) {
  const loadPage = useCallback(
    (offset: number) =>
      load({ ref: { kind: 'context', entryId, messageIndex }, offset }),
    [load, entryId, messageIndex],
  );
  const data = usePagedContent(loadPage);
  return (
    <>
      {data.code && <pre>{data.code}</pre>}
      {data.more && (
        <div className="tool-code-actions">
          <LoadButton data={data} />
        </div>
      )}
    </>
  );
}

function TraceDetail({
  id,
  entry,
  loadDetail,
  close,
  inspect,
  jump,
}: {
  id: string;
  entry: TraceEntry;
  loadDetail: LoadToolDetail;
  close: () => void;
  inspect?: () => void;
  jump?: () => void;
}) {
  const { kind, turn, call, subcall, modelId, durationMs, tool, imageCount } =
    entry;
  useLayoutEffect(() => {
    document
      .getElementById(id)
      ?.querySelector('button')
      ?.focus({ preventScroll: true });
  }, [id]);
  return (
    <section
      className="trace-detail"
      id={id}
      data-kind={kind}
      aria-label="轨迹详情"
    >
      <header className="trace-detail-header">
        <span className="trace-label">
          <span>{traceLabels[kind]}</span>
        </span>
        {tool && <code>{tool.name}</code>}
        {turn && <span>第 {turn} 轮</span>}
        {call && <span>调用 {call}</span>}
        {subcall && <span>子调用 {subcall}</span>}
        {!tool && durationMs !== undefined && (
          <span>{duration(durationMs)}</span>
        )}
        <button
          type="button"
          className="trace-detail-close"
          aria-label="关闭轨迹详情"
          title="关闭轨迹详情 (Esc)"
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="trace-actions">
        {jump && (
          <button type="button" onClick={jump}>
            定位到对话
          </button>
        )}
        {inspect && (
          <button type="button" onClick={inspect}>
            打开文件
          </button>
        )}
      </div>
      <div className="trace-detail-content">
        {modelId && <p>{modelId}</p>}
        {imageCount && <MessageImages id={entry.id} count={imageCount} />}
        {tool ? (
          <ToolCard message={tool} load={loadDetail} full />
        ) : entry.contextRef ? (
          <>
            <p>{entry.text}</p>
            <ContextDetail source={entry.contextRef} load={loadDetail} />
          </>
        ) : (
          <pre>{entry.text}</pre>
        )}
      </div>
    </section>
  );
}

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

export function TraceView({
  model,
  loadDetail,
  older,
  openFile,
  locate,
}: TraceProps) {
  const id = useId();
  const [overview, showOverview] = useState(true);
  const [context, showContext] = useState(true);
  const [visible, setVisible] = useState(defaults);
  const [search, setSearch] = useState('');
  const [selected, select] = useState<string>();
  const [open, setOpen] = useState(false);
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
  // 概览只负责定位；打开详情后，定位和流式更新都跟随同一条记录。
  const detail = open
    ? filtered.find((entry) => entry.id === selected)
    : undefined;
  if (open && !detail) setOpen(false);
  function closeDetail() {
    setOpen(false);
    const row = document.getElementById(`${id}-${selected}`);
    row?.focus({ preventScroll: true });
    if (row && document.activeElement !== row)
      requestAnimationFrame(() => row.focus({ preventScroll: true }));
  }
  const path = detail?.tool?.path;
  const canInspect =
    !!path && ['read', 'edit', 'write'].includes(detail?.tool?.name ?? '');
  const turn =
    detail &&
    layout.turns.find((rows) =>
      rows.some(
        (row) => row.id === detail.id || detail.id.endsWith(`:${row.id}`),
      ),
    )?.[0]?.id;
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
      <fieldset
        className="trace-body"
        aria-label="轨迹浏览"
        onKeyDown={(event) => {
          if (
            detail &&
            event.key === 'Escape' &&
            !event.defaultPrevented &&
            event.target instanceof Element &&
            !event.target.closest('dialog')
          )
            closeDetail();
        }}
      >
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
              expanded={detail?.id === entry.id}
              prefix={id}
              select={select}
              setOpen={setOpen}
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
        {detail && (
          <TraceDetail
            key={detail.id}
            id={`${id}-detail`}
            entry={detail}
            loadDetail={loadDetail}
            close={closeDetail}
            inspect={canInspect && openFile ? () => openFile(path) : undefined}
            jump={turn && locate ? () => locate(turn) : undefined}
          />
        )}
      </fieldset>
    </div>
  );
}
