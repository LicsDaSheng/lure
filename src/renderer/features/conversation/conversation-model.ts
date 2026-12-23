import type { ActiveRun, ChatSnapshot, ToolRecord } from '../../../shared/chat';
import type { Bridge } from '../../../shared/ipc';

export type ConversationSource = Pick<
  Bridge['chat'],
  'history' | 'older' | 'toolDetail' | 'image' | 'subscribe'
>;
type Message = ChatSnapshot['messages'][number];
type Notify = () => void;

// All cells in a frame are committed before the first subscriber runs.
export class Slice<T> {
  private listeners = new Set<Notify>();
  constructor(private value: T) {}
  read = () => this.value;
  subscribe = (notify: Notify) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  set(next: T, dirty: Set<Notify>) {
    if (next === this.value) return;
    this.value = next;
    for (const listener of this.listeners) dirty.add(listener);
  }
}

export type Row = {
  id: string;
  role: Message['role'];
  content: Slice<Message>;
  summary?: Slice<ToolRecord>;
};

function rowOf(message: Message): Row {
  return {
    id: message.id,
    role: message.role,
    content: new Slice(message),
    summary: message.role === 'tool' ? new Slice(message) : undefined,
  };
}

function updateRow(row: Row, message: Message, dirty: Set<Notify>) {
  const previous = row.content.read();
  if (previous === message) return;
  if (message.role === 'tool' && previous.role === 'tool') {
    // Output-only changes never wake a collapsed group. The summary uses no previews or diffs.
    if (
      previous.status !== message.status ||
      previous.durationMs !== message.durationMs ||
      previous.name !== message.name ||
      previous.path !== message.path ||
      previous.text !== message.text
    )
      row.summary?.set(message, dirty);
  } else if (previous.text === message.text) return;
  row.content.set(message, dirty);
}

function append(turns: Row[][], row: Row) {
  const last = turns.at(-1);
  if (!last || row.role === 'user') turns.push([row]);
  else last.push(row);
}

export type Layout = {
  turns: Row[][];
  thinking?: string;
  answering?: string;
  executing: boolean;
  running: boolean;
  stopping?: boolean;
  action?: ActiveRun['action'];
  retry?: ActiveRun['retry'];
};
const idle: Layout = { turns: [], executing: false, running: false };
const empty: Message[] = [];

/** One model per open session. Committed turns are shared across live frames and views. */
export class ConversationModel {
  readonly layout = new Slice<Layout>(idle);
  readonly queue = new Slice<ActiveRun['queued']>(undefined);
  readonly context = new Slice<ActiveRun['context']>(undefined);
  private history = empty;
  private committed: Row[][] = [];
  private committedById = new Map<string, Row>();
  private live = new Map<string, Row>();
  private current?: ActiveRun;
  get run() {
    return this.current;
  }

  row(id: string) {
    return this.live.get(id) ?? this.committedById.get(id);
  }

  private commit(messages: Message[], dirty: Set<Notify>) {
    const known = new Map(this.committed.map((turn) => [turn[0], turn]));
    const committed: Row[][] = [];
    const index = new Map<string, Row>();
    for (const message of messages) {
      const prior = this.row(message.id);
      const row = prior?.role === message.role ? prior : rowOf(message);
      updateRow(row, message, dirty);
      index.set(row.id, row);
      append(committed, row);
    }
    // Pagination can extend a truncated first turn. Only regroup changed turns.
    this.committed = committed.map((turn) => {
      const old = known.get(turn[0]);
      return old &&
        old.length === turn.length &&
        turn.every((row, i) => row === old[i])
        ? old
        : turn;
    });
    this.committedById = index;
    this.history = messages;
  }

  update(messages: Message[] = empty, run?: ActiveRun) {
    const dirty = new Set<Notify>();
    const previous = this.current;
    this.current = run;
    this.queue.set(run?.queued, dirty);
    this.context.set(run?.context, dirty);
    const changedHistory = this.history !== messages;
    let rebuild =
      changedHistory ||
      previous?.id !== run?.id ||
      previous?.text !== run?.text ||
      previous?.imageCount !== run?.imageCount ||
      previous?.action !== run?.action ||
      previous?.stopping !== run?.stopping ||
      previous?.mainIdle !== run?.mainIdle ||
      previous?.retry !== run?.retry ||
      !!previous?.partial !== !!run?.partial ||
      previous?.thought?.id !== run?.thought?.id ||
      previous?.thought?.streaming !== run?.thought?.streaming;
    if (changedHistory) this.commit(messages, dirty);
    if (previous?.records !== run?.records) {
      const before = previous?.records ?? empty;
      const next = run?.records ?? empty;
      if (before.length !== next.length) rebuild = true;
      for (const [index, message] of next.entries()) {
        const prior = before[index];
        if (prior === message) continue;
        const row = this.live.get(message.id);
        if (!row || row.role !== message.role || prior?.id !== message.id)
          rebuild = true;
        else updateRow(row, message, dirty);
      }
    }
    const executing =
      previous?.records === run?.records && !rebuild
        ? this.layout.read().executing
        : !run?.stopping &&
          !run?.action &&
          !!run?.records?.some(
            (m) =>
              m.role === 'tool' &&
              (m.status === 'running' || m.status === 'pending'),
          );
    const answering = run?.partial ? `answer:${run.id}` : undefined;
    const answer =
      run && answering
        ? { id: answering, role: 'assistant' as const, text: run.partial }
        : undefined;
    if (rebuild || this.layout.read().executing !== executing) {
      const turns = this.committed.slice();
      const next = new Map<string, Row>();
      const add = (message: Message) => {
        const existing =
          run?.action === 'resume' && message.role === 'tool'
            ? this.committedById.get(message.id)
            : undefined;
        const found = existing ?? this.live.get(message.id);
        const row = found?.role === message.role ? found : rowOf(message);
        updateRow(row, message, dirty);
        next.set(message.id, row);
        // 恢复的 CodeMode 卡在历史中已有位置，实时帧只更新同一行。
        if (existing) return;
        const tail = turns.at(-1);
        if (tail && tail === this.committed.at(-1) && message.role !== 'user')
          turns[turns.length - 1] = tail.slice();
        append(turns, row);
      };
      if (run) {
        if (!run.action && (run.text || run.imageCount))
          add({
            id: `user:${run.id}`,
            role: 'user',
            text: run.text,
            ...(run.imageCount && { imageCount: run.imageCount }),
          });
        for (const message of run.records ?? empty) add(message);
        if (run.thought && !next.has(run.thought.id)) add(run.thought);
        if (answer) add(answer);
      }
      // 新快照已由 commit 写回；只有沿用旧历史时才需要撤下恢复预览。
      if (!changedHistory && previous?.action === 'resume') {
        for (const id of this.live.keys()) {
          const row = this.committedById.get(id);
          if (!row || next.has(id)) continue;
          const original = this.history.find((m) => m.id === id);
          if (original) updateRow(row, original, dirty);
        }
      }
      this.live = next;
      this.layout.set(
        {
          turns,
          answering,
          executing,
          running: !!run && !run.mainIdle,
          stopping: run?.stopping,
          action: run?.action,
          retry: run?.stopping || run?.mainIdle ? undefined : run?.retry,
          thinking:
            !run?.stopping && run?.thought?.streaming
              ? run.thought.id
              : undefined,
        },
        dirty,
      );
    } else {
      if (answer && answer.text !== previous?.partial)
        this.live.get(answer.id)?.content.set(answer, dirty);
      if (run?.thought && run.thought.text !== previous?.thought?.text)
        this.live.get(run.thought.id)?.content.set(run.thought, dirty);
    }
    for (const notify of dirty) notify();
  }
}
