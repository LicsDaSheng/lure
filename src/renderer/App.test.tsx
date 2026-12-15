// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { App } from './App';

it('进程离线仍可切换主题，卸载释放监听', async () => {
  const off = vi.fn();
  window.lure = {
    settings: {
      get: async () => ({ theme: 'light' }),
      update: async (params) => params,
    },
    system: {
      health: async () => {
        throw Error();
      },
    },
    agent: { subscribe: () => off },
  };
  const view = render(<App />);
  await screen.findByText('连接中断');
  fireEvent.click(screen.getByRole('switch'));
  await waitFor(() =>
    expect(document.documentElement.dataset.theme).toBe('dark'),
  );
  view.unmount();
  expect(off).toHaveBeenCalledOnce();
});
it('断线提示可重试，保存失败不更改主题', async () => {
  let offline = () => {};
  window.lure = {
    settings: {
      get: async () => ({ theme: 'dark' }),
      update: async () => {
        throw Error();
      },
    },
    system: { health: async () => ({ agent: true, main: true }) },
    agent: {
      subscribe: (fn) => {
        offline = () => fn({ type: 'offline' });
        return () => {};
      },
    },
  };
  const view = render(<App />);
  await screen.findByText('离线验证成功');
  offline();
  fireEvent.click(await screen.findByText('重试'));
  await screen.findByText('离线验证成功');
  fireEvent.click(screen.getByRole('switch'));
  await screen.findByRole('alert');
  expect(document.documentElement.dataset.theme).toBe('dark');
  view.unmount();
});
