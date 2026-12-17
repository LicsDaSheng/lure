import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
export function authorized(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  win: BrowserWindow | undefined,
  url: string,
) {
  return Boolean(
    win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.url === url,
  );
}
export function entryUrl(
  local: string,
  packaged: boolean,
  dev: string | undefined,
) {
  if (packaged || !dev) return local;
  const url = new URL(dev);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  )
    throw Error('禁止加载非本机开发页面');
  return url.href;
}
