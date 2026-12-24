import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { conversationChannel } from '../../src/shared/conversation-rpc';
import { temp } from '../fixtures/temp';

it('窗口重开、禁止导航、退出时先关闭子进程再退出应用', async () => {
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    getVersion: () => '1.2.3',
    whenReady: () => Promise.resolve(),
    quit: vi.fn(),
    exit: vi.fn(),
  });
  const windows: WindowStub[] = [];
  class WindowStub extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      mainFrame: { url: '' },
      send: vi.fn(),
    });
    isDestroyed = () => false;
    isMinimized = () => true;
    restore = vi.fn();
    focus = vi.fn();
    show = vi.fn();
    loadURL = (url: string) => {
      this.webContents.mainFrame.url = url;
    };
    constructor() {
      super();
      windows.push(this);
    }
  }
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: vi.fn(),
    removeHandler: vi.fn(),
  });
  const worker = Object.assign(new EventEmitter(), {
    postMessage: vi.fn((cmd) => {
      if (cmd.type === 'close') worker.emit('exit', 0);
      else worker.emit('message', { type: 'pong', requestId: cmd.requestId });
    }),
  });
  const utilityProcess = { fork: vi.fn(() => worker) };
  vi.stubEnv('LURE_TEST_ROOT', temp());
  const updates = { stop: vi.fn(), install: vi.fn() };
  vi.doMock('../../src/main/updates', () => ({ startUpdates: () => updates }));
  vi.doMock('electron', () => ({
    app,
    ipcMain,
    utilityProcess,
    BrowserWindow: WindowStub,
    session: {
      defaultSession: {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
      },
    },
  }));
  try {
    await import('../../src/main/index');
    await vi.waitFor(() => expect(windows).toHaveLength(1));
    const win = windows.at(0);
    if (!win) throw Error();
    win.emit('ready-to-show');
    expect(win.show).toHaveBeenCalledOnce();
    app.emit('second-instance');
    expect(win.focus).toHaveBeenCalledOnce();
    const preventDefault = vi.fn();
    win.webContents.emit('will-navigate', { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(win.webContents.setWindowOpenHandler.mock.calls[0]?.[0]()).toEqual({
      action: 'deny',
    });
    const handle = ipcMain.handle.mock.calls[0]?.[1];
    const event = {
      sender: win.webContents,
      senderFrame: win.webContents.mainFrame,
    };
    const denied = { close: vi.fn() };
    ipcMain.emit(conversationChannel, {
      ...event,
      senderFrame: { ...event.senderFrame },
      ports: [denied],
    });
    expect(denied.close).toHaveBeenCalledOnce();
    const port = Object.assign(new EventEmitter(), {
      close: vi.fn(),
      postMessage: vi.fn(),
      start: vi.fn(),
    });
    ipcMain.emit(conversationChannel, { ...event, ports: [port] });
    expect(port.start).toHaveBeenCalledOnce();
    win.webContents.emit('did-start-navigation');
    expect(port.close).toHaveBeenCalledOnce();
    const pending = handle(event, {
      requestId: crypto.randomUUID(),
      op: 'system.health',
    });
    worker.emit('message', { type: 'ready' });
    expect(await pending).toMatchObject({ value: { agent: true } });
    win.emit('closed');
    app.emit('activate');
    expect(windows).toHaveLength(2);
    const preventQuit = vi.fn();
    app.emit('before-quit', { preventDefault: preventQuit });
    app.emit('before-quit', { preventDefault: preventQuit });
    expect(preventQuit).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce());
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'close' });
    expect(updates.stop).toHaveBeenCalledOnce();
    expect(updates.install).toHaveBeenCalledOnce();
    expect(updates.install).toHaveBeenCalledAfter(worker.postMessage);
    expect(updates.install).toHaveBeenCalledBefore(app.quit);
    expect(ipcMain.removeHandler).toHaveBeenCalledOnce();
    expect(ipcMain.listenerCount(conversationChannel)).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock('../../src/main/updates');
    vi.doUnmock('electron');
  }
});
