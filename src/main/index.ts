import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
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
import {
  channel,
  events,
  fileEvents,
  libraryEvents,
  modelEvents,
} from '../shared/constants';
import { conversationChannel, portLink } from '../shared/conversation-rpc';
import { openApp } from './database';
import { controller } from './ipc/controller';
import { desktopModels } from './models/desktop';
import { Projects, Sessions, Settings } from './repositories';
import { Library } from './repositories/library';
import { Host } from './runtime/host';
import { authorized, entryUrl } from './security/origin';
import { service } from './services';
import { ChatService } from './services/chat';
import { ConversationRpc } from './services/conversation-rpc';
import { FileService } from './services/files';
import { ProjectService } from './services/projects';
import { ProxyService } from './services/proxy';
import { createWindow } from './windows';

async function start() {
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
  const library = new Library(db, () => {
    if (win && !win.isDestroyed()) win.webContents.send(libraryEvents);
  });
  const host = new Host(
    () =>
      utilityProcess.fork(
        join(import.meta.dirname, 'agent.js'),
        [mkdtempSync(join(tmpdir(), 'lure-check-'))],
        {
          serviceName: 'Lure Agent',
          env: {
            // 仅转发开发工具所需的环境，不把主进程的全部密钥传给 Agent。
            ...Object.fromEntries(
              [
                'PATH',
                'USER',
                'LOGNAME',
                'LANG',
                'LC_ALL',
                'TMPDIR',
                'SSH_AUTH_SOCK',
                'SystemRoot',
                'ComSpec',
                'USERPROFILE',
                'TEMP',
                'TMP',
                'PATHEXT',
                'APPDATA',
                'LOCALAPPDATA',
              ].flatMap((key) =>
                process.env[key] === undefined ? [] : [[key, process.env[key]]],
              ),
            ),
            // 从 Finder 启动时，macOS 的 PATH 可能不包含 Homebrew 目录。
            ...(process.platform === 'darwin'
              ? {
                  PATH: [
                    ...new Set([
                      '/opt/homebrew/bin',
                      '/usr/local/bin',
                      ...(
                        process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'
                      ).split(':'),
                    ]),
                  ].join(':'),
                }
              : {}),
            // 端到端测试的 Agent 不读取真实用户的 ~/.lure/SYSTEM.md。
            HOME: test || homedir(),
            ...(test && process.platform === 'win32'
              ? { USERPROFILE: test }
              : {}),
            SHELL: process.env.SHELL || userInfo().shell || '/bin/sh',
            LURE_PROXY_SETTINGS: JSON.stringify(settings.proxy()),
          },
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
  const reads = new ConversationRpc();
  const chat = new ChatService(
    root,
    new Projects(db),
    new Sessions(db),
    models,
    host,
    reads.publish,
    reads.finish,
    library,
  );
  const files = new FileService(chat.workspaces, (token) => {
    if (win && !win.isDestroyed() && !quitting)
      win.webContents.send(fileEvents, token);
  });
  const handle = controller(
    service(
      settings,
      host,
      models,
      projects,
      chat,
      proxy,
      library,
      async (text) => {
        if (!win || win.isDestroyed() || quitting) return false;
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: '导出 Markdown',
          defaultPath: '笔记.md',
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        });
        if (canceled || !filePath || quitting) return false;
        if (!/\.md$/i.test(filePath)) throw Error('仅支持 Markdown 文件');
        await writeFile(filePath, text, { mode: 0o600 });
        return true;
      },
      files,
    ),
  );
  await reads.start(handle);
  ipcMain.on(conversationChannel, (event) => {
    const [port] = event.ports;
    if (
      !port ||
      event.ports.length !== 1 ||
      quitting ||
      !authorized(event, win, url)
    ) {
      for (const p of event.ports) p.close();
      return;
    }
    const sender = event.sender;
    // The grant belongs to this document, not to whatever it navigates to next.
    const revoke = () => link.close();
    const link = portLink(
      port,
      (receive, close) => {
        port.on('message', (event) => receive(event.data));
        port.once('close', close);
      },
      () => {
        sender.removeListener('did-start-navigation', revoke);
        sender.removeListener('render-process-gone', revoke);
        sender.removeListener('destroyed', revoke);
      },
    );
    sender.once('did-start-navigation', revoke);
    sender.once('render-process-gone', revoke);
    sender.once('destroyed', revoke);
    reads.accept(link);
  });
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
    win.webContents.on(
      'did-start-navigation',
      (_e, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) void files.stop();
      },
    );
    win.webContents.on('render-process-gone', () => void files.stop());
    win.once('closed', () => {
      void files.stop();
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
    ipcMain.removeAllListeners(conversationChannel);
    proxy.close();
    chat.close();
    models.close();
    projects.close();
    void Promise.allSettled([
      host.close(),
      reads.close(),
      files.stop(),
    ]).finally(() => {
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
