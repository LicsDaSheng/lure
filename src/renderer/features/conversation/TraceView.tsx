import { ArrowLeft, ArrowRight } from 'lucide-react';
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
import { MessageSkills } from './MessageSkills';
import { RetryLine } from './ModelRetry';
import { progressFor } from './progress';
import { withSkillLabels } from './skill-labels';
import { type TraceControls, TracePanel } from './TracePanel';
import { type TraceEntry, traceEntries, traceLabels } from './trace-model';
import { useSlices } from './useSlices';

export type TraceProps = {
  model: ConversationModel;
  modelFailure?: string;
  loadDetail: LoadToolDetail;
  older?: { label: string; loading: boolean; load: () => void };
};

// Spread the projected fields so a streaming delta doesn't redraw every past row.
const TraceRow = memo(function TraceRow({
  selected,
  prefix,
  expanded,
  setOpen,
  select,
  ...entry
}: TraceEntry & {
  prefix: string;
  selected: boolean;
  select: (id: string) => void;
  expanded: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { kind, turn, call, durationMs, tool, result } = entry;
  const text = withSkillLabels(entry.text, entry.skills);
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
        <span className="trace-time">
          {durationMs !== undefined && duration(durationMs)}
        </span>
        <span className="trace-turn">
          {turn ? `第 ${turn} 轮` : call && <i />}
        </span>
        <span className="trace-label">
          <span>{traceLabels[kind]}</span>
        </span>
        <span className="trace-text">
          {entry.retries && (
            <span className="trace-retries">重试 {entry.retries} 次 · </span>
          )}
          {text}
          {entry.imageCount && ` · ${entry.imageCount} 张图片`}
        </span>
        {tool && result && (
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
        <button
          type="button"
          className="trace-detail-close"
          aria-label="关闭轨迹详情"
          title="返回轨迹列表 (Esc)"
          onClick={close}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          返回列表
        </button>
        <span className="trace-label">
          <span>{traceLabels[kind]}</span>
        </span>
        {tool && <code>{tool.name}</code>}
        {turn && <span>第 {turn} 轮</span>}
        {call && <span>调用 {call}</span>}
        {entry.retries && <span>自动重试 {entry.retries} 次</span>}
        {subcall && <span>子调用 {subcall}</span>}
        {!tool && durationMs !== undefined && (
          <span>{duration(durationMs)}</span>
        )}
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
        <MessageSkills skills={entry.skills} />
        {imageCount && <MessageImages id={entry.id} count={imageCount} />}
        {tool ? (
          <ToolCard message={tool} load={loadDetail} full />
        ) : entry.contextRef ? (
          <>
            <p>{entry.text}</p>
            <ContextDetail source={entry.contextRef} load={loadDetail} />
          </>
        ) : (
          entry.text && <pre>{entry.text}</pre>
        )}
      </div>
    </section>
  );
}

export function TraceView({
  model,
  modelFailure,
  loadDetail,
  older,
  openFile,
  locate,
  title,
  close,
}: TraceProps & TraceControls) {
  const id = useId();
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
  const detail = open
    ? entries.find((entry) => entry.id === selected)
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
    <TracePanel
      title={title}
      close={close}
      back={detail ? closeDetail : undefined}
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
        {entries.map((entry) => (
          <TraceRow
            key={entry.id}
            {...entry}
            selected={selected === entry.id}
            expanded={detail?.id === entry.id}
            prefix={id}
            select={select}
            setOpen={setOpen}
          />
        ))}
        {!entries.length && <p className="trace-empty">暂无轨迹记录</p>}
        {modelFailure && (
          <p className="trace-live" role="alert">
            {modelFailure}
          </p>
        )}
        {layout.retry ? (
          <RetryLine retry={layout.retry} />
        ) : (
          layout.running && (
            <p className="trace-live" role="status">
              {layout.executing
                ? '正在执行工具…'
                : layout.thinking
                  ? '正在思考…'
                  : progress.label}
            </p>
          )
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
    </TracePanel>
  );
}
