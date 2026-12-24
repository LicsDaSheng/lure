import { mkdtempSync } from 'node:fs';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  type BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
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
import { developmentRoot } from './data-root';
import { DatabaseVersionError, openApp } from './database';
import { controller } from './ipc/controller';
import { desktopModels } from './models/desktop';
import { Machines, Projects, Sessions, Settings } from './repositories';
import { Library } from './repositories/library';
import { Host } from './runtime/host';
import { authorized, entryUrl } from './security/origin';
import { service } from './services';
import { ChatService } from './services/chat';
import { ConversationRpc } from './services/conversation-rpc';
import { EnvironmentService } from './services/environment';
import { FileService } from './services/files';
import { ProjectService } from './services/projects';
import { ProxyService } from './services/proxy';
import { startUpdates } from './updates';
import { createWindow } from './windows';

async function start() {
  const test = process.env.NODE_ENV === 'test' && process.env.LURE_TEST_ROOT;
  const root =
    test ||
    (app.isPackaged
      ? join(homedir(), '.lure')
      : developmentRoot(homedir(), app.getAppPath()));
  if (!test && !app.isPackaged) console.info('开发版数据目录：', root);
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
        [
          mkdtempSync(join(tmpdir(), 'lure-check-')),
          root,
          ...(app.isPackaged ? [join(process.resourcesPath, 'pi-env')] : []),
        ],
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
                'LURE_LOCAL_PI_ENV',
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
  const environments = new EnvironmentService(
    new Machines(db),
    new Projects(db),
    new Sessions(db),
    chat.workspaces,
    host.environment,
    async (where, argv) => {
      if (!win || win.isDestroyed() || quitting) return false;
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '配置项目 MCP 服务',
        message: '允许在该项目和工作树中运行以下命令？',
        detail: `${where}\n${JSON.stringify(argv)}\n每次发送或恢复任务时启动。仅允许运行你信任的程序。`,
        buttons: ['取消', '允许'],
        defaultId: 0,
        cancelId: 0,
      });
      return !quitting && answer.response === 1;
    },
    {
      home: test || homedir(),
      open: async () => {
        const config = join(test || homedir(), '.lure');
        const folder = join(config, 'skills');
        for (const path of [config, folder]) {
          await mkdir(path, { recursive: true, mode: 0o700 });
          if (!(await lstat(path)).isDirectory()) throw Error('技能目录不可用');
        }
        if (await shell.openPath(folder)) throw Error('无法打开技能目录');
      },
    },
  );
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
      environments,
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
  const updates = startUpdates();
  function beforeQuit(event: Electron.Event) {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    updates?.stop();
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
    ]).finally(async () => {
      try {
        db.close();
        await updates?.install();
      } finally {
        app.removeListener('before-quit', beforeQuit);
        app.quit();
      }
    });
  }
  app.on('before-quit', beforeQuit);
  show();
  void models.startup().catch(() => console.warn('启动时刷新模型目录失败'));
}
if (!app.requestSingleInstanceLock()) app.quit();
else
  app
    .whenReady()
    .then(start)
    .catch((error) => {
      console.error(
        error instanceof DatabaseVersionError
          ? `启动失败：${error.message}`
          : '启动失败，请检查数据目录和数据库版本',
      );
      app.exit(1);
    });
