import { app, BrowserWindow, dialog, shell } from 'electron';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { downloadLatest, installerTarget, verified } from './github';
import { startUpdates } from './index';
import { replaceMacApp } from './mac';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getPath: () => 'userData',
      getVersion: () => '1.0.0',
      quit: vi.fn(),
      relaunch: vi.fn(),
    }),
    BrowserWindow: { getFocusedWindow: vi.fn() },
    dialog: { showMessageBox: vi.fn(), showErrorBox: vi.fn() },
    shell: { showItemInFolder: vi.fn() },
  };
});
vi.mock('./github', () => ({
  installerTarget: vi.fn(),
  downloadLatest: vi.fn(),
  verified: vi.fn(),
}));
vi.mock('./mac', () => ({ replaceMacApp: vi.fn() }));

const interval = 6 * 60 * 60_000;
const update = {
  version: '1.1.0',
  size: 1,
  sha256: 'hash',
  file: 'update.exe',
};
const win = { isDestroyed: () => false, hide: () => {} } as BrowserWindow;
const check = vi.mocked(downloadLatest);
const prompt = vi.mocked(dialog.showMessageBox);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  vi.mocked(installerTarget).mockReturnValue('windows-x64.exe');
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(win);
  check.mockResolvedValue(update);
  prompt.mockResolvedValue({ response: 1, checkboxChecked: false });
  vi.mocked(verified).mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test('开发、测试和不支持的平台不启动检查', () => {
  vi.stubEnv('NODE_ENV', 'test');
  expect(startUpdates()).toBeUndefined();
  vi.stubEnv('NODE_ENV', 'development');
  Object.defineProperty(app, 'isPackaged', { value: false });
  expect(startUpdates()).toBeUndefined();
  Object.defineProperty(app, 'isPackaged', { value: true });
  vi.mocked(installerTarget).mockReturnValue(undefined);
  expect(startUpdates()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

test('延迟启动，失败后按周期重试，下载中不重入，退出取消未完成的下载', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let finish: ((value: typeof update) => void) | undefined;
  check.mockRejectedValueOnce(Error('offline')).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const updates = startUpdates();
  expect(check).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(interval * 2);
  expect(check).toHaveBeenCalledTimes(2);
  updates?.stop();
  expect(check.mock.calls[1]?.[3].aborted).toBe(true);
  finish?.(update);
  await vi.advanceTimersByTimeAsync(interval);
  expect(check).toHaveBeenCalledTimes(2);
  expect(prompt).not.toHaveBeenCalled();
});

test('回到窗口才提醒，选择稍后不会在普通退出时安装', async () => {
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(null);
  prompt.mockResolvedValue({ response: 0, checkboxChecked: false });
  const updates = startUpdates();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(prompt).not.toHaveBeenCalled();
  app.emit('browser-window-focus', {}, win);
  await vi.advanceTimersByTimeAsync(0);
  expect(prompt).toHaveBeenCalledWith(
    win,
    expect.objectContaining({
      message: expect.stringContaining('1.1.0'),
      cancelId: 0,
    }),
  );
  expect(app.quit).not.toHaveBeenCalled();
  updates?.stop();
  await updates?.install();
  expect(app.relaunch).not.toHaveBeenCalled();
});

test('确认后先请求退出，完成清理才复核并交给 NSIS，且不会重复安装', async () => {
  const updates = startUpdates();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.relaunch).not.toHaveBeenCalled();
  updates?.stop();
  await updates?.install();
  await updates?.install();
  expect(verified).toHaveBeenCalledWith(update);
  expect(app.relaunch).toHaveBeenCalledExactlyOnceWith({
    execPath: update.file,
    args: ['--updated', '/S', '--force-run'],
  });
});

test('安装前校验失败不运行安装包', async () => {
  vi.mocked(verified).mockResolvedValue(false);
  const updates = startUpdates();
  await vi.advanceTimersByTimeAsync(30_000);
  updates?.stop();
  await updates?.install();
  expect(dialog.showErrorBox).toHaveBeenCalledOnce();
  expect(app.relaunch).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

test('macOS 成功替换应用后重新启动原路径', async () => {
  vi.mocked(installerTarget).mockReturnValue('macos-arm64.dmg');
  const updates = startUpdates();
  await vi.advanceTimersByTimeAsync(30_000);
  updates?.stop();
  await updates?.install();
  expect(replaceMacApp).toHaveBeenCalledBefore(vi.mocked(app.relaunch));
  expect(app.relaunch).toHaveBeenCalledExactlyOnceWith({
    execPath: process.execPath,
  });
});

test('macOS 无法替换时保留下载并引导手动安装', async () => {
  vi.mocked(installerTarget).mockReturnValue('macos-arm64.dmg');
  vi.mocked(replaceMacApp).mockRejectedValue(Error('read only'));
  const updates = startUpdates();
  await vi.advanceTimersByTimeAsync(30_000);
  updates?.stop();
  await updates?.install();
  expect(shell.showItemInFolder).toHaveBeenCalledWith(update.file);
  expect(app.relaunch).not.toHaveBeenCalled();
});
