import { type Link, memoryLinkPair } from '@earendil-works/chord';
import { expect, test, vi } from 'vitest';
import { controller } from '../../src/main/ipc/controller';
import { ConversationRpc } from '../../src/main/services/conversation-rpc';
import { conversationClient } from '../../src/preload/conversation-rpc';
import type { ChatEvent, ChatUpdate, ToolRecord } from '../../src/shared/chat';

const base: ChatEvent = {
  projectId: crypto.randomUUID(),
  sessionId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  sequence: 1,
  partial: '',
};
const tool: ToolRecord = {
  id: 't1',
  role: 'tool',
  name: 'bash',
  path: 'ls',
  status: 'running',
  text: '运行中',
  preview: 'a',
};

test('Chord 副本只转发工具和重试的变化，断线重连后从最新状态接续，终态释放在途数据', async () => {
  const service = new ConversationRpc();
  const handle = vi.fn(async () => ({
    state: 'idle',
    messages: [],
    truncated: false,
  }));
  await service.start(controller(handle));
  let disconnect: () => void = () => {};
  let links = 0;
  const client = conversationClient((lost) => {
    links++;
    const [server, page] = memoryLinkPair();
    service.accept(server);
    disconnect = () => server.close();
    const link: Link = {
      send: (bytes) => page.send(bytes),
      close: () => page.close(),
      onMessage: (cb) => page.onMessage(cb),
      onClose: (cb) =>
        page.onClose(() => {
          cb();
          lost();
        }),
    };
    return link;
  });
  try {
    const other = { ...tool, id: 't2' };
    const records = [tool, other];
    const retry = {
      phase: 'waiting',
      attempt: 1,
      maxRetries: 3,
      retryAt: Date.now() + 2000,
      reason: 'service',
    } as const;
    service.publish({ ...base, records, retry });
    const frames: ChatUpdate[] = [];
    const off = client.reads.subscribe((frame) => frames.push(frame));
    const second = vi.fn();
    const unsubscribe = client.reads.subscribe(second);
    await vi.waitFor(() => expect(frames[0]).toMatchObject({ records, retry }));
    expect(links).toBe(1);
    unsubscribe();
    const changed = { ...tool, preview: 'ab' };
    const retrying = { phase: 'retrying', attempt: 1, maxRetries: 3 } as const;
    service.publish({
      ...base,
      sequence: 2,
      records: [changed, other],
      retry: retrying,
    });
    await vi.waitFor(() =>
      expect(frames[1]?.replacements).toEqual([[0, changed]]),
    );
    expect(frames[1]?.records).toBeUndefined();
    expect(frames[1]?.retry).toEqual(retrying);
    service.publish({ ...base, sequence: 3, partial: 'ok' });
    await vi.waitFor(() =>
      expect(frames[2]).toEqual({ ...base, sequence: 3, partial: 'ok' }),
    );
    expect(second).toHaveBeenCalledOnce();
    disconnect();
    service.publish({ ...base, sequence: 5, partial: 'new' });
    await vi.waitFor(
      () =>
        expect(frames.at(-1)).toMatchObject({
          sequence: 5,
          partial: 'new',
          retry: retrying,
          records: [changed, records[1]],
        }),
      { timeout: 3000 },
    );
    expect(links).toBe(2);
    service.publish({ ...base, sequence: 6, retry: null });
    await vi.waitFor(() => expect(frames.at(-1)?.retry).toBeNull());
    service.publish({ ...base, sequence: 7, partial: 'done' });
    await vi.waitFor(() =>
      expect(frames.at(-1)).toEqual({ ...base, sequence: 7, partial: 'done' }),
    );
    expect(handle).not.toHaveBeenCalled();
    off();
    service.finish(base.runId);
    await client.reads.history(base.projectId, base.sessionId);
    const late = vi.fn();
    const release = client.reads.subscribe(late);
    service.publish({ ...base, runId: crypto.randomUUID() });
    await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
    expect(late.mock.calls[0]?.[0].runId).not.toBe(base.runId);
    release();
  } finally {
    await client.close();
    await service.close();
  }
});
