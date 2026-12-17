import {
  createHost,
  defineFacet,
  isChordError,
  type Link,
} from '@earendil-works/chord';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { copyJson, type JsonValue } from '@earendil-works/chord/json';
import type { ChatEvent } from '../../shared/chat';
import { ConversationReads, Desktop } from '../../shared/conversation-rpc';
import type { controller } from '../ipc/controller';

const json = (value: unknown) =>
  copyJson(value, { omitUndefinedProperties: true });
type Runs = Record<string, Record<string, JsonValue>>;

/** The authorized desktop's in-flight runs only. Chord may fold several writes into one
 * watch frame, so publish cumulative values, never a stream of lossy events. */
export class ConversationRpc {
  private active: Runs = {};
  private listeners = new Set<(runs: Runs) => void>();
  private host = createHost({
    address: Desktop(),
    principal: { kind: 'desktop' },
    onError: () => console.warn('对话数据服务异常'),
  });

  publish = (frame: ChatEvent) => {
    const next = { ...this.active[frame.runId] };
    for (const [key, value] of Object.entries(frame)) {
      if (value !== undefined) next[key] = json(value);
    }
    this.active = { ...this.active, [frame.runId]: next };
    for (const listener of this.listeners) listener(this.active);
  };
  finish = (runId: string) => {
    if (!this.active[runId]) return;
    const { [runId]: _, ...rest } = this.active;
    this.active = rest;
    for (const listener of this.listeners) listener(rest);
  };

  async start(handle: ReturnType<typeof controller>) {
    const read = async (
      op: 'chat.history' | 'chat.older' | 'chat.toolDetail' | 'chat.image',
      params: unknown,
    ) =>
      json(await handle(true, { requestId: crypto.randomUUID(), op, params }));
    const facet = defineFacet((host) => {
      host.serve(ConversationReads, (_, _principal, self) => {
        const runs = self.writable(this.active);
        const publish = (value: Runs) => {
          // The native close hook can run after Chord seals a disconnected attempt.
          // A read-side disconnect must not break the task delivering this frame.
          try {
            runs.set(value);
          } catch (error) {
            if (isChordError(error, 'released')) this.listeners.delete(publish);
            else console.warn('无法同步对话进度');
          }
        };
        self.open(
          async () => {
            this.listeners.add(publish);
            publish(this.active);
          },
          () => {
            this.listeners.delete(publish);
          },
        );
        return {
          active: self.derive([runs], ([value]) => value),
          history: (params) => read('chat.history', params),
          older: (params) => read('chat.older', params),
          toolDetail: (params) => read('chat.toolDetail', params),
          image: (params) => read('chat.image', params),
        };
      });
    });
    const report = await this.host.load(
      [{ name: 'lure-conversations', facet }],
      ctx,
    );
    if (report.failed.length) throw Error('无法启动对话数据服务');
  }
  accept(link: Link) {
    this.host.accept(link, { principal: { kind: 'window' } }, ctx);
  }
  close() {
    return this.host.close(ctx);
  }
}
