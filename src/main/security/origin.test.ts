import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { expect, it } from 'vitest';
import { authorized } from './origin';

it('只允许目标窗口的顶层页面', () => {
  const url = 'file:///index.html';
  const frame = { url };
  const sender = { mainFrame: frame };
  const win = {
    isDestroyed: () => false,
    webContents: sender,
  } as unknown as BrowserWindow;
  const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  expect(authorized(event, win, url)).toBe(true);
  expect(authorized(event, win, 'file:///other')).toBe(false);
  expect(
    authorized(
      { ...event, senderFrame: { ...frame } } as IpcMainInvokeEvent,
      win,
      url,
    ),
  ).toBe(false);
  expect(authorized(event, undefined, url)).toBe(false);
});
it('生产环境忽略开发地址，开发只接受回环地址', async () => {
  const { entryUrl } = await import('./origin');
  const local = 'file:///app/index.html';
  expect(entryUrl(local, true, 'http://localhost:5173')).toBe(local);
  expect(entryUrl(local, false, 'http://localhost:5173')).toBe(
    'http://localhost:5173/',
  );
  expect(() => entryUrl(local, false, 'https://example.org')).toThrow();
  expect(entryUrl(local, false, undefined)).toBe(local);
});
