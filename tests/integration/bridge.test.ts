import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { controller } from '../../src/main/ipc/controller';
import { Projects, Settings } from '../../src/main/repositories';
import { Host } from '../../src/main/runtime/host';
import { service } from '../../src/main/services';
import { ProjectService } from '../../src/main/services/projects';
import type { Bridge } from '../../src/shared/ipc';
import { temp } from '../fixtures/temp';

it('受限桥接贯通设置，拒绝非法输入与错误响应，脱敏进程错误', async () => {
  const db = openApp(temp());
  const handle = controller(
    service(
      new Settings(db),
      new Host(() => {
        throw Error('私密错误');
      }, vi.fn()),
      undefined,
      new ProjectService(new Projects(db), async () => null),
    ),
  );
  const bus = Object.assign(new EventEmitter(), {
    invoke: vi.fn((_: string, input: unknown) => handle(true, input)),
  });
  const expose = vi.fn();
  vi.doMock('electron', () => ({
    ipcRenderer: bus,
    contextBridge: { exposeInMainWorld: expose },
  }));
  try {
    await import('../../src/preload/index');
    const api: Bridge = expose.mock.calls[0]?.[1];
    expect(await api.settings.get()).toEqual({
      theme: 'light',
      transcriptDetail: 1,
      agentKnowledge: true,
    });
    expect(await api.settings.update({ theme: 'dark' })).toEqual({
      theme: 'dark',
      transcriptDetail: 1,
      agentKnowledge: true,
    });
    expect(await api.settings.update({ transcriptDetail: 2 })).toEqual({
      theme: 'dark',
      transcriptDetail: 2,
      agentKnowledge: true,
    });
    expect(
      (await api.settings.update({ agentKnowledge: false })).agentKnowledge,
    ).toBe(false);
    await expect(
      api.settings.update({ agentKnowledge: 1 } as never),
    ).rejects.toThrow();
    for (const transcriptDetail of [0, 5, 1.5, '2']) {
      await expect(
        api.settings.update({ transcriptDetail } as never),
      ).rejects.toThrow();
    }
    await expect(api.system.health()).rejects.toThrow('unavailable');
    await expect(api.projects.gitStatus('/arbitrary/path')).rejects.toThrow();
    await expect(api.projects.gitStatus(crypto.randomUUID())).rejects.toThrow(
      'unavailable',
    );
    await expect(
      api.settings.update({ theme: 'red' } as never),
    ).rejects.toThrow();
    const off = api.agent.subscribe(vi.fn());
    off();
    expect(bus.listenerCount('lure:event')).toBe(0);
    db.close();
    await expect(api.settings.get()).rejects.toThrow('storage');
  } finally {
    vi.doUnmock('electron');
  }
});
