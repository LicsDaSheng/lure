import {
  createHost,
  isChordError,
  type Link,
  type Reference,
} from '@earendil-works/chord';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { copyJson } from '@earendil-works/chord/json';
import type { WatchHandle } from '@earendil-works/chord/watch';
import { toolChunk } from '../../plugins/tools/contract';
import {
  type ChatUpdate,
  chatEvent,
  chatImage,
  chatMessage,
  chatPage,
  chatSnapshot,
} from '../shared/chat';
import { ConversationReads } from '../shared/conversation-rpc';
import { type Bridge, response } from '../shared/ipc';

type Reads = Pick<
  Bridge['chat'],
  'history' | 'older' | 'toolDetail' | 'image' | 'subscribe'
>;
type Runs = Record<string, unknown>;
type Listener = Parameters<Reads['subscribe']>[0];

// Chord shares unchanged subtrees in its replica. Compare before Zod clones them.
function delta(value: unknown, previous: unknown): ChatUpdate {
  if (
    !value ||
    typeof value !== 'object' ||
    !previous ||
    typeof previous !== 'object'
  )
    return chatEvent.parse(value);
  const next = { ...value } as Record<string, unknown>;
  const before = previous as Record<string, unknown>;
  if (
    typeof before.sequence !== 'number' ||
    next.sequence !== before.sequence + 1
  )
    return chatEvent.parse(value);
  if (next.thought === before.thought) delete next.thought;
  if (next.retry === before.retry) delete next.retry;
  if (next.agents === before.agents) delete next.agents;
  if (next.queued === before.queued) delete next.queued;
  if (next.context === before.context) delete next.context;
  const records = next.records;
  const old = before.records;
  if (records === old) delete next.records;
  else if (
    Array.isArray(records) &&
    Array.isArray(old) &&
    records.length === old.length
  ) {
    const replacements: NonNullable<ChatUpdate['replacements']> = [];
    for (const [i, item] of records.entries()) {
      if (item === old[i]) continue;
      const message = chatMessage.parse(item);
      if (message.id !== old[i]?.id || message.role !== old[i]?.role)
        return chatEvent.parse(value);
      replacements.push([i, message]);
    }
    delete next.records;
    if (replacements.length) return { ...chatEvent.parse(next), replacements };
  }
  return chatEvent.parse(next);
}

// One reference per isolated preload, shared by all views. Reconnect only the read link;
// a dropped connection must never replay send, queue, stop or recovery commands.
export function conversationClient(open: (lost: () => void) => Link) {
  const host = createHost({
    onError: () => console.warn('对话数据连接异常'),
    readyTimeout: 10000,
  });
  const listeners = new Set<Listener>();
  let connection: Promise<Reference<typeof ConversationReads>> | undefined;
  let closed = false;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let watch: WatchHandle<Runs> | undefined;
  let generation = 0;
  function connect() {
    if (closed) return;
    const link = open(() => {
      if (!closed) reconnect = setTimeout(connect, 500);
    });
    host.connect(link, { principal: { kind: 'desktop' } }, ctx);
  }
  function reference() {
    if (!connection)
      connection = host.load([], ctx).then(async () => {
        if (closed) throw Error('unavailable');
        connect();
        return host.hold(ConversationReads, {}, ctx);
      });
    return connection;
  }
  async function follow(token: number) {
    const ref = await reference();
    const stream = await ref.active.watch(ctx);
    if (closed || token !== generation) {
      void stream.stop();
      return;
    }
    watch = stream;
    let last: Runs = {};
    const deliver = (runs: Runs) => {
      if (token !== generation) return;
      for (const [id, value] of Object.entries(runs)) {
        if (last[id] === value) continue;
        let frame: ChatUpdate;
        try {
          frame = delta(value, last[id]);
        } catch {
          last = {};
          return;
        }
        for (const listener of listeners) {
          try {
            listener(frame);
          } catch {
            console.warn('对话订阅回调失败');
          }
        }
      }
      last = runs;
    };
    deliver(stream.value);
    stream.start(async (call) => {
      if (call.kind === 'value') deliver(call.value);
    });
  }
  function unwrap(raw: unknown) {
    const reply = response.parse(raw);
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  }
  const reads: Reads = {
    async history(projectId, sessionId, waitFor) {
      const ref = await reference();
      const params = {
        projectId,
        ...(sessionId !== undefined && { sessionId }),
        ...(waitFor !== undefined && { waitFor }),
      };
      try {
        return chatSnapshot.parse(unwrap(await ref.history(params, ctx)));
      } catch (error) {
        // Waiting for an existing job is a read. Reattach once if its link dropped.
        if (!waitFor || closed || !isChordError(error, 'unavailable'))
          throw error;
        return chatSnapshot.parse(unwrap(await ref.history(params, ctx)));
      }
    },
    async older(projectId, sessionId, maxEntryId, agentId) {
      const ref = await reference();
      return chatPage.parse(
        unwrap(
          await ref.older(
            {
              projectId,
              sessionId,
              maxEntryId,
              ...(agentId !== undefined && { agentId }),
            },
            ctx,
          ),
        ),
      );
    },
    async image(projectId, sessionId, ref, agentId) {
      const remote = await reference();
      return chatImage.parse(
        unwrap(
          await remote.image(
            {
              projectId,
              sessionId,
              ...(agentId !== undefined && { agentId }),
              ref: copyJson(ref),
            },
            ctx,
          ),
        ),
      );
    },
    async toolDetail(projectId, sessionId, request, agentId) {
      const ref = await reference();
      return toolChunk.parse(
        unwrap(
          await ref.toolDetail(
            {
              projectId,
              sessionId,
              ...(agentId !== undefined && { agentId }),
              request: copyJson(request, { omitUndefinedProperties: true }),
            },
            ctx,
          ),
        ),
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1)
        void follow(++generation).catch(() => {
          if (!closed) console.warn('无法监听对话进度');
        });
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        generation++;
        void watch?.stop();
        watch = undefined;
      };
    },
  };
  return {
    reads,
    async close() {
      closed = true;
      generation++;
      clearTimeout(reconnect);
      listeners.clear();
      void watch?.stop();
      if (connection) (await connection.catch(() => undefined))?.release();
      await host.close(ctx);
    },
  };
}
