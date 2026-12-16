import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  type BrowserWindow,
  dialog,
  ipcMain,
  session,
  utilityProcess,
} from 'electron';
import { channel, chatEvents, events, modelEvents } from '../shared/constants';
import { openApp } from './database';
import { controller } from './ipc/controller';
import { desktopModels } from './models/desktop';
import { Projects, Sessions, Settings } from './repositories';
import { Host } from './runtime/host';
import { authorized, entryUrl } from './security/origin';
import { service } from './services';
import { ChatService } from './services/chat';
import { ProjectService } from './services/projects';
import { ProxyService } from './services/proxy';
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
  const settings = new Settings(db);
  const host = new Host(
    () =>
      utilityProcess.fork(
        join(import.meta.dirname, 'agent.js'),
        [mkdtempSync(join(tmpdir(), 'lure-check-'))],
        {
          serviceName: 'Lure Agent',
          env: { LURE_PROXY_SETTINGS: JSON.stringify(settings.proxy()) },
        },
      ),
    (event) => {
      if (win && !win.isDestroyed()) win.webContents.send(events, event);
    },
  );
  const models = desktopModels(db, host, () => {
    if (win && !win.isDestroyed()) win.webContents.send(modelEvents);
  });
  const proxy = new ProxyService(settings, host, () =>
    models.refreshAfterProxyChange(),
  );
  const projects = new ProjectService(new Projects(db), async () => {
    const parent = win;
    if (!parent || parent.isDestroyed() || quitting) return null;
    const result = await dialog.showOpenDialog(parent, {
      title: '选择项目目录',
      buttonLabel: '添加项目',
      properties: ['openDirectory'],
    });
    return result.canceled || parent.isDestroyed() || quitting
      ? null
      : (result.filePaths[0] ?? null);
  });
  const chat = new ChatService(
    root,
    new Projects(db),
    new Sessions(db),
    models,
    host,
    (frame) => {
      if (win && !win.isDestroyed()) win.webContents.send(chatEvents, frame);
    },
    async (path) => {
      const parent = win;
      if (!parent || parent.isDestroyed() || quitting) return false;
      const result = await dialog.showMessageBox(parent, {
        type: 'question',
        buttons: ['取消', '允许读写'],
        defaultId: 0,
        cancelId: 0,
        message: '允许 Agent 读写此项目的文本文件？',
        detail: `${path}\n\n本次应用运行期间，Agent 可直接创建、覆盖和修改项目文件，不会逐次确认。读取的内容可能发送给所选模型服务商，并保存在会话历史中。可随时在输入框下方关闭后续读写。`,
      });
      return result.response === 1 && !parent.isDestroyed() && !quitting;
    },
  );
  const handle = controller(
    service(settings, host, models, projects, chat, proxy),
  );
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
      models.cancelLogin();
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
    proxy.close();
    chat.close();
    models.close();
    projects.close();
    void host.close().finally(() => {
      db.close();
      app.quit();
    });
  });
  show();
  void models.startup().catch(() => console.warn('启动时刷新模型目录失败'));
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
