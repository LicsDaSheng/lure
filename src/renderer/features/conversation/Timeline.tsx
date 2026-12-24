import { memo, useMemo, useSyncExternalStore } from 'react';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import type { TranscriptDetail } from '../../../shared/ipc';
import { Activity } from './Activity';
import { AgentTasks, collectTasks, type TaskGroup } from './AgentTasks';
import type { ConversationModel, Layout, Row } from './conversation-model';
import { MessageRow } from './MessageRow';
import { finalAnswer } from './navigator-model';
import { progressFor, thinking } from './progress';

function rows(turn: Row[], detail: TranscriptDetail, group?: TaskGroup) {
  const answer = finalAnswer(turn);
  const items: (Row | Row[])[] = [];
  for (const message of turn) {
    if (group?.hidden.has(message)) continue;
    const content = message.content.read();
    if (
      message === group?.tasks[0]?.row ||
      (content.role === 'assistant' && content.sender)
    ) {
      items.push(message);
      continue;
    }
    const grouped =
      (message.role === 'tool' && detail < 4) ||
      (message.role === 'thought' && detail <= 2) ||
      (message.role === 'assistant' && detail === 1 && message !== answer);
    if (!grouped) items.push(message);
    else {
      const previous = items.at(-1);
      if (Array.isArray(previous)) previous.push(message);
      else items.push([message]);
    }
  }
  return items;
}

type Options = {
  loadDetail?: LoadToolDetail;
  detail: TranscriptDetail;
  modelId?: string;
};
const Turn = memo(function Turn({
  turn,
  index,
  detail,
  live,
  loadDetail,
  modelId,
  group,
}: Options & { turn: Row[]; index: number; live?: Layout; group?: TaskGroup }) {
  const items = useMemo(() => rows(turn, detail, group), [turn, detail, group]);
  return (
    <section
      className="chat-turn"
      data-turn-id={turn[0]?.id}
      aria-label={`第 ${index + 1} 轮对话`}
    >
      {items.map((item) =>
        Array.isArray(item) ? (
          <Activity
            key={item[0]?.id}
            steps={item}
            load={loadDetail}
            progress={
              live?.retry
                ? undefined
                : live?.thinking && item.at(-1)?.id === live.thinking
                  ? thinking
                  : live?.answering &&
                      detail === 1 &&
                      item.at(-1) === turn.at(-1)
                    ? progressFor(live)
                    : undefined
            }
          />
        ) : group && group.tasks[0]?.row === item ? (
          <AgentTasks key={item.id} group={group} id={item.id} />
        ) : (
          <MessageRow
            key={item.id}
            row={item}
            completed={!live && item === finalAnswer(turn)}
            load={loadDetail}
            streaming={live?.thinking === item.id}
            expanded={detail === 4}
            modelId={live?.answering === item.id ? modelId : undefined}
          />
        ),
      )}
      {!live &&
        turn.map(
          (item) =>
            item.role === 'tool' && (
              <MessageRow
                key={`result:${item.id}`}
                row={item}
                load={loadDetail}
                result
              />
            ),
        )}
    </section>
  );
});

export const Timeline = memo(function Timeline({
  model,
  detail = 1,
  loadDetail,
  modelId,
}: Partial<Options> & { model: ConversationModel }) {
  const layout = useSyncExternalStore(
    model.layout.subscribe,
    model.layout.read,
  );
  // At detail 1 a partial text may still turn out to be an intermediate note.
  const turns = useMemo(() => {
    if (detail !== 1 || !layout.answering) return layout.turns;
    const visible = layout.turns.slice();
    const last = visible.pop()?.slice(0, -1);
    if (last?.length) visible.push(last);
    return visible;
  }, [layout, detail]);
  const groups = useMemo(() => collectTasks(turns), [turns]);
  const tail = turns.at(-1)?.at(-1);
  const progress = progressFor(layout);
  const generating = detail === 1 && !!layout.answering;
  const generatingInActivity =
    generating && (tail?.role === 'thought' || tail?.role === 'tool');
  return (
    <div className="chat-timeline">
      {turns.map((turn, index) => (
        <Turn
          key={
            turn.find((item) => item.role === 'tool' || item.role === 'thought')
              ?.id ?? turn[0]?.id
          }
          turn={turn}
          group={groups.get(turn)}
          index={index}
          detail={detail}
          loadDetail={loadDetail}
          modelId={modelId}
          live={
            layout.running && index === turns.length - 1 ? layout : undefined
          }
        />
      ))}
      {layout.running &&
        !layout.retry &&
        (!layout.answering || generating) &&
        !generatingInActivity &&
        !layout.executing &&
        !layout.thinking && (
          <p className="chat-progress" role="status">
            {progress.icon}
            {progress.label}
          </p>
        )}
    </div>
  );
});
