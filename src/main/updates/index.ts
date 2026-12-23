import { once } from 'node:events';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, shell } from 'electron';
import {
  downloadLatest,
  installerTarget,
  type Update,
  verified,
} from './github';
import { replaceMacApp } from './mac';

const interval = 6 * 60 * 60_000;

export function startUpdates() {
  const target = installerTarget(process.platform, process.arch);
  if (!target || !app.isPackaged || process.env.NODE_ENV === 'test') return;
  const directory = join(app.getPath('userData'), 'updates');
  const controller = new AbortController();
  const { signal } = controller;
  let confirmed: Update | undefined;

  const check = async () => {
    try {
      const update = await downloadLatest(
        app.getVersion(),
        target,
        directory,
        signal,
      );
      if (!update || signal.aborted) return;
      // macOS 关闭最后一个窗口后仍可在后台运行，等用户回来再提示。
      const window: BrowserWindow =
        BrowserWindow.getFocusedWindow() ??
        (await once(app, 'browser-window-focus', { signal }))[1];
      if (signal.aborted || window.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(window, {
        type: 'info',
        title: 'Lure 更新',
        message: `Lure ${update.version} 已下载，是否重启更新？`,
        detail:
          '重启会停止正在运行的任务和终端，请先保存工作。选择稍后提醒不会在退出时安装。',
        buttons: ['稍后提醒', '重启并更新'],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      if (response !== 1 || signal.aborted || window.isDestroyed()) return;
      // 安装期间 IPC 已停止服务，不让用户继续在旧窗口编辑。
      window.hide();
      confirmed = update;
      app.quit();
    } catch {
      if (!signal.aborted) console.warn('检查或下载 Lure 更新失败，稍后重试');
    } finally {
      // 等本轮下载和交互结束再计时，慢网络不会触发并行下载或重复弹窗。
      if (!signal.aborted && !confirmed) timer = setTimeout(check, interval);
    }
  };

  let timer = setTimeout(check, 30_000);
  return {
    stop() {
      clearTimeout(timer);
      controller.abort();
    },
    // 只在主进程完成 Agent、数据库等清理后调用。
    async install() {
      const update = confirmed;
      confirmed = undefined;
      if (!update) return;
      if (!(await verified(update).catch(() => false))) {
        dialog.showErrorBox(
          '更新已取消',
          '安装包校验失败，请重新启动 Lure 后再试。',
        );
        return;
      }
      try {
        if (target === 'windows-x64.exe') {
          // Electron 等当前进程退出后再启动 NSIS，安装完成由 NSIS 重新打开 Lure。
          app.relaunch({
            execPath: update.file,
            args: ['--updated', '/S', '--force-run'],
          });
        } else {
          await replaceMacApp(update, process.execPath);
          app.relaunch({ execPath: process.execPath });
        }
      } catch {
        dialog.showErrorBox(
          '无法自动安装更新',
          '请使用已下载的安装包手动更新 Lure。',
        );
        shell.showItemInFolder(update.file);
      }
    },
  };
}
