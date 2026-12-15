// @vitest-environment jsdom
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Bridge } from '../shared/ipc';
import type { ModelSnapshot } from '../shared/models';
import { App } from './App';

const disconnected: ModelSnapshot['providers'] = [
  {
    id: '19762640-f4c0-4ed3-8343-d7af04e82158',
    kind: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    enabled: true,
    credential: 'missing',
    refresh: 'idle',
    models: [],
  },
];
const modelBridge = (providers = disconnected): Bridge['models'] => ({
  get: async () => ({ providers, login: { state: 'idle', manual: false } }),
  save: vi.fn(),
  test: async () => 'ready',
  refresh: vi.fn(),
  enable: vi.fn(),
  enableModel: vi.fn(),
  disconnect: vi.fn(),
  login: vi.fn(),
  cancelLogin: vi.fn(),
  submitCallback: vi.fn(),
  subscribe: () => () => {},
});

it('进程离线仍可切换主题，卸载释放监听', async () => {
  const off = vi.fn();
  window.lure = {
    models: modelBridge(),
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
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  await screen.findByRole('heading', { name: '通用设置' });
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
    models: modelBridge(),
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
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  await screen.findByRole('heading', { name: '通用设置' });
  fireEvent.click(screen.getByRole('switch'));
  await screen.findByRole('alert');
  expect(document.documentElement.dataset.theme).toBe('dark');
  view.unmount();
});

it('无提供商直接进入模型设置；返回工作区后可从右侧菜单再进入', async () => {
  window.lure = {
    models: modelBridge([]),
    settings: {
      get: async () => ({ theme: 'light' }),
      update: async (params) => params,
    },
    system: { health: async () => ({ agent: true, main: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  await screen.findByRole('heading', { name: '模型设置' });
  expect(screen.queryByRole('heading', { name: 'Agent 运行环境' })).toBeNull();
  const active = within(
    screen.getByRole('navigation', { name: '设置菜单' }),
  ).getByRole('button', { name: '模型设置' });
  expect(active.getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('button', { name: '稍后配置' }));
  expect(screen.queryByRole('heading', { name: '模型设置' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  fireEvent.click(
    within(screen.getByRole('navigation', { name: '设置菜单' })).getByRole(
      'button',
      { name: '模型设置' },
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI 兼容模式' }));
  fireEvent.change(screen.getByLabelText('名称'), {
    target: { value: '私有网关' },
  });
  fireEvent.change(screen.getByLabelText('Base URL'), {
    target: { value: 'https://example.com/v1' },
  });
  fireEvent.change(screen.getByLabelText('API Key'), {
    target: { value: 'test-key' },
  });
  fireEvent.change(screen.getByLabelText('模型 ID（每行一个）'), {
    target: { value: 'sample' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() =>
    expect(window.lure.models.save).toHaveBeenCalledWith({
      kind: 'openai_compatible',
      name: '私有网关',
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-key',
      modelIds: ['sample'],
    }),
  );
});
