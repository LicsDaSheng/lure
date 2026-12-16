import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { controller } from '../../src/main/ipc/controller';
import { ModelRepository } from '../../src/main/models/repository';
import { ModelService } from '../../src/main/models/service';
import { Projects, Sessions, Settings } from '../../src/main/repositories';
import { Host } from '../../src/main/runtime/host';
import { service } from '../../src/main/services';
import { ChatService } from '../../src/main/services/chat';
import { chatEvents } from '../../src/shared/constants';
import type { Bridge } from '../../src/shared/ipc';
import { temp } from '../fixtures/temp';

test('贯通沙箱桥接、项目会话、子进程协议和 Durable；拒绝伪造凭据和重复提交', async () => {
  const root = temp();
  const db = openApp(root);
  const projects = new Projects(db);
  const id = crypto.randomUUID();
  projects.add(id, realpathSync(temp()), '测试');
  const sessions = new Sessions(db);
  const models = new ModelService(new ModelRepository(db), {
    vault: {
      seal: (text) => Buffer.from(text).reverse(),
      open: (bytes) => Buffer.from(bytes).reverse().toString(),
    },
    discover: async () => [],
    login: vi.fn(),
    codexList: vi.fn(),
    openBrowser: vi.fn(),
    notify: vi.fn(),
  });
  const providerId = models.save({
    kind: 'openai_compatible',
    name: '测试网关',
    baseUrl: 'https://fixture.invalid/v1',
    apiKey: 'fixture-key',
    modelIds: ['fixture'],
  });
  await models.refresh(providerId);
  const bus = new EventEmitter();
  const parent = new EventEmitter();
  const worker = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    postMessage: (data: unknown) =>
      queueMicrotask(() => parent.emit('message', { data })),
  });
  const port = Object.assign(parent, {
    postMessage: (reply: unknown) =>
      queueMicrotask(() => worker.emit('message', reply)),
  });
  const argv = process.argv;
  const host = new Host(() => worker, vi.fn());
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const chat = new ChatService(
    root,
    projects,
    sessions,
    models,
    host,
    (frame) => bus.emit(chatEvents, {}, frame),
    confirm,
  );
  const handle = controller(
    service(new Settings(db), host, models, undefined, chat),
  );
  const expose = vi.fn();
  vi.doMock('electron', () => ({
    ipcRenderer: Object.assign(bus, {
      invoke: (_: string, input: unknown) => handle(true, input),
    }),
    contextBridge: { exposeInMainWorld: expose },
  }));
  process.argv = [...argv.slice(0, 2), temp()];
  Object.defineProperty(process, 'parentPort', {
    value: port,
    configurable: true,
  });
  const request = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '正在输出' }, finish_reason: null }] })}\n\n`,
              ),
            );
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  );
  vi.stubGlobal('fetch', request);
  try {
    const ready = host.health();
    await import('../../src/agent/index');
    await ready;
    await import('../../src/preload/index');
    const api: Bridge = expose.mock.calls[0]?.[1];
    expect((await api.chat.levels()).levels.length).toBeGreaterThan(0);
    expect((await api.chat.history(id)).messages).toEqual([]);
    expect(sessions.list(id)).toHaveLength(0);
    const params = {
      projectId: id,
      providerId,
      modelId: 'fixture',
      thinking: 'off' as const,
      text: '第一问',
      runId: crypto.randomUUID(),
    };
    await expect(
      api.chat.send({ ...params, projectId: crypto.randomUUID() }),
    ).rejects.toThrow('invalid');
    expect(
      await handle(true, {
        op: 'chat.send',
        requestId: crypto.randomUUID(),
        params: { ...params, key: 'injected' },
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    models.setModelEnabled(providerId, 'fixture', false);
    await expect(api.chat.send(params)).rejects.toThrow('invalid');
    models.setModelEnabled(providerId, 'fixture', true);
    await expect(
      api.chat.send({ ...params, fileAccess: true }),
    ).rejects.toThrow('invalid');
    expect(await api.chat.fileAccess(id, true)).toBe(false);
    expect(await api.chat.fileAccess(id, true)).toBe(true);
    expect((await api.chat.history(id)).fileAccess).toBe(true);
    expect(await api.chat.fileAccess(id, false)).toBe(false);
    expect((await api.chat.history(id)).fileAccess).toBe(false);
    await expect(
      api.chat.send({ ...params, fileAccess: true }),
    ).rejects.toThrow('invalid');
    expect(confirm).toHaveBeenCalledTimes(2);
    const progress = vi.fn();
    const unsubscribe = api.chat.subscribe(progress);
    const pending = api.chat.send(params);
    await vi.waitFor(() =>
      expect(progress).toHaveBeenCalledWith({
        projectId: id,
        runId: params.runId,
        partial: '正在输出',
      }),
    );
    await expect(
      api.chat.send({ ...params, runId: crypto.randomUUID() }),
    ).rejects.toThrow('busy');
    await api.chat.stop(id, params.runId);
    expect((await pending).state).toBe('aborted');
    unsubscribe();
    expect(bus.listenerCount(chatEvents)).toBe(0);
    const reopened = await api.chat.history(id);
    expect(reopened.messages[0]?.text).toBe('第一问');
    expect(JSON.stringify(reopened)).not.toContain('fixture-key');
    expect(sessions.list(id)).toMatchObject([{ status: 'ready' }]);
    expect(request).toHaveBeenCalledOnce();
    const first = reopened.sessionId;
    expect(first).toBeTruthy();
    expect(await api.chat.list()).toEqual([
      { id: first, projectId: id, title: '第一问' },
    ]);
    const other = crypto.randomUUID();
    projects.add(other, realpathSync(temp()), '另一个项目');
    await expect(api.chat.history(other, first)).rejects.toThrow('invalid');
    await expect(
      api.chat.send({ ...params, projectId: other, sessionId: first }),
    ).rejects.toThrow('invalid');
    expect((await api.chat.history(id, null)).messages).toEqual([]);
    expect(sessions.list(id)).toHaveLength(1);
    request.mockImplementation(
      async () =>
        new Response(
          `data: ${JSON.stringify({ id: 'done', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '已完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );
    const fresh = await api.chat.send({
      ...params,
      runId: crypto.randomUUID(),
      sessionId: null,
      text: '第二个话题',
    });
    expect(fresh.sessionId).not.toBe(first);
    expect(JSON.stringify(fresh.messages)).not.toContain('第一问');
    expect(JSON.stringify(request.mock.calls.at(-1)?.[1]?.body)).not.toContain(
      '第一问',
    );
    expect((await api.chat.list()).map((s) => s.title)).toEqual([
      '第二个话题',
      '第一问',
    ]);
    expect((await api.chat.history(id, first)).messages).toEqual(
      reopened.messages,
    );
    const resumed = await api.chat.send({
      ...params,
      runId: crypto.randomUUID(),
      sessionId: first,
      text: '接着讨论',
    });
    expect(resumed.sessionId).toBe(first);
    expect(JSON.stringify(resumed.messages)).not.toContain('第二个话题');
    expect((await api.chat.list()).map((s) => s.id)).toEqual([
      first,
      fresh.sessionId,
    ]);
    expect(sessions.list(id)).toHaveLength(2);
  } finally {
    chat.close();
    models.close();
    worker.emit('exit');
    db.close();
    vi.unstubAllGlobals();
    vi.doUnmock('electron');
    process.argv = argv;
    Reflect.deleteProperty(process, 'parentPort');
  }
}, 12000);
