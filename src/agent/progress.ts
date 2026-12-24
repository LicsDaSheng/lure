import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import type {
  Conversation,
  Harness,
  InboxState,
  LiveState,
} from '@earendil-works/pi-durable';
import type { ChatProgress } from '../shared/chat';
import type { RunActivity } from './activity';
import { liveContext } from './context';
import { watchRetry } from './model-retry';
import type { SessionRuntime } from './session-runtime';
import { visibleInput } from './skills/input';
import { projectEntries, projectionKey, thoughtOf } from './transcript';

export async function watchProgress(
  harness: Harness,
  root: Conversation,
  signal: AbortSignal,
  runtime: SessionRuntime,
  shown = new Set<string>(),
  activity?: RunActivity,
  resuming = false,
) {
  const retryDelta = watchRetry(resuming);
  const usage = await liveContext(harness, root);
  const watch = await root.watch(ctx, { min: 100, max: 200 });
  let previousPartial = '';
  let previousThought: ChatProgress['thought'];
  let previousRecords = '[]';
  let previousProjection = '';
  let previousQueue = '[]';
  let wasRunning = false;
  // 已在退避中的任务恢复时，watch 只通知后续变化，先展示当前的调度期限。
  const initial = watch.value.docs['pi.live'] as LiveState | undefined;
  if (resuming && initial?.generation?.retry && !signal.aborted) {
    const retry = retryDelta(initial.generation, false);
    runtime.mainProgress({ partial: '', retry }, false);
    wasRunning = true;
  }
  watch.start(async (call) => {
    if (call.kind !== 'value' || signal.aborted) return;
    const live = call.value.docs['pi.live'] as LiveState | undefined;
    if (!live) return;
    const running = !!(live.run || live.compactions?.length);
    if (!running && !wasRunning) return;
    const changed = running !== wasRunning;
    wasRunning = running;
    activity?.observe(live);
    const context = await usage(call.value.entries.at(-1)?.id ?? 0, live);
    if (signal.aborted) return;
    const answer = live.generation?.message;
    const partial =
      answer?.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('') ?? '';
    const visible = answer && thoughtOf(answer);
    const retry = retryDelta(live.generation, !!(partial || visible));
    const last = answer?.content.at(-1);
    const thought = visible && {
      ...visible,
      streaming: last?.type === 'thinking' && !last.redacted,
    };
    // 正文流式输出时不反复传输已经完成的思考文本。
    const thoughtChanged =
      thought?.id !== previousThought?.id ||
      thought?.text !== previousThought?.text ||
      thought?.streaming !== previousThought?.streaming;
    const inbox = call.value.docs['pi.inbox'] as InboxState | undefined;
    const queued = (inbox?.items ?? []).flatMap((item) =>
      item.mode !== 'write'
        ? [
            {
              id: String(item.id),
              mode: item.mode,
              ...visibleInput(item.content, item.entry),
            },
          ]
        : [],
    );
    const queueKey = JSON.stringify(queued);
    const queueChanged = queueKey !== previousQueue;
    const entries = call.value.entries;
    const start = entries.findLastIndex((entry) => entry.kind === 'lure.input');
    // Durable 已提交的记录不可变。仅正文变化时跳过 Diff 解析、统计及序列化。
    const current = entries.slice(start + 1);
    const projection = projectionKey(current, live);
    let records: ChatProgress['records'];
    if (projection !== previousProjection) {
      const next = projectEntries(current, live).messages.filter(
        (m) => !shown.has(m.id),
      );
      const key = JSON.stringify(next);
      if (key !== previousRecords) records = next;
      previousRecords = key;
      previousProjection = projection;
    }
    if (
      !changed &&
      !records &&
      !context &&
      !queueChanged &&
      !thoughtChanged &&
      retry === undefined &&
      partial === previousPartial
    )
      return;
    previousPartial = partial;
    previousThought = thought;
    previousQueue = queueKey;
    runtime.mainProgress(
      {
        partial,
        ...(retry !== undefined && { retry }),
        ...(thoughtChanged && { thought: thought ?? null }),
        ...(records && { records }),
        ...(context && { context }),
        ...(queueChanged && { queued }),
      },
      !running,
    );
  });
  return watch;
}
