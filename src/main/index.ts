import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  type BrowserWindow,
  ipcMain,
  session,
  utilityProcess,
} from 'electron';
import { channel, events } from '../shared/constants';
import { openApp } from './database';
import { controller } from './ipc/controller';
import { Settings } from './repositories';
import { Host } from './runtime/host';
import { authorized, entryUrl } from './security/origin';
import { service } from './services';
import { createWindow } from './windows';

function start() {
  const test = process.env.NODE_ENV === 'test' && process.env.LURE_TEST_ROOT;
  const root = test || join(homedir(), app.isPackaged ? '.lure' : '.lure-dev');
  const db = openApp(root);
  const url = entryUrl(
    pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href,
    app.isPackaged,
    process.env.ELECTRON_RENDERER_URL,
  );
  let win: BrowserWindow | undefined;
  let quitting = false;
  const host = new Host(
    () =>
      utilityProcess.fork(
        join(import.meta.dirname, 'agent.js'),
        [mkdtempSync(join(tmpdir(), 'lure-check-'))],
        { serviceName: 'Lure Agent', env: {} },
      ),
    (event) => {
      if (win && !win.isDestroyed()) win.webContents.send(events, event);
    },
  );
  const handle = controller(service(new Settings(db), host));
  ipcMain.handle(channel, (event, raw) =>
    handle(!quitting && authorized(event, win, url), raw),
  );
  session.defaultSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  function show() {
    if (quitting) return;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      return;
    }
    win = createWindow(url);
    win.once('closed', () => {
      win = undefined;
    });
  }
  app.on('activate', show);
  app.on('second-instance', show);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.once('before-quit', (event) => {
    event.preventDefault();
    quitting = true;
    ipcMain.removeHandler(channel);
    void host.close().finally(() => {
      db.close();
      app.quit();
    });
  });
  show();
}
if (!app.requestSingleInstanceLock()) app.quit();
else
  app
    .whenReady()
    .then(start)
    .catch(() => {
      console.error('启动失败，请检查数据目录和数据库版本');
      app.exit(1);
    });
