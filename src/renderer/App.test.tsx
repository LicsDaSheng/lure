// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bridge, Preferences } from '../shared/ipc';
import type { ModelSnapshot } from '../shared/models';
import { App } from './App';

afterEach(cleanup);

function settingsBridge(): Bridge['settings'] {
  let saved: Preferences = {
    theme: 'light',
    transcriptDetail: 1,
    agentKnowledge: true,
  };
  return {
    get: async () => saved,
    update: async (patch) => {
      saved = { ...saved, ...patch };
      return saved;
    },
  };
}

const proxyBridge: Bridge['proxy'] = {
  get: async () => ({
    enabled: false,
    httpProxy: '',
    httpsProxy: '',
    noProxy: 'localhost,127.0.0.1,::1',
  }),
  update: async (input) => input,
  test: vi.fn(),
};
const projectBridge: Bridge['projects'] = {
  list: async () => [],
  setStatus: vi.fn(),
  open: async () => null,
  gitStatus: async () => ({ state: 'not-repository' }),
  workspaces: async () => ({ branches: [], worktrees: [] }),
};
const chatBridge = (): Bridge['chat'] => ({
  list: async () => [],
  history: async () => ({ messages: [], state: 'idle', truncated: false }),
  older: vi.fn(),
  toolDetail: vi.fn(),
  image: vi.fn(),
  recover: vi.fn(),
  compact: vi.fn(),
  send: vi.fn(),
  queue: vi.fn(),
  levels: async () => ({ levels: [] }),
  stop: vi.fn(),
  subscribe: () => () => {},
});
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
  usage: vi.fn(),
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
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: projectBridge,
    models: modelBridge(),
    settings: settingsBridge(),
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
  fireEvent.click(screen.getByRole('switch', { name: '深色模式' }));
  await waitFor(() =>
    expect(document.documentElement.dataset.theme).toBe('dark'),
  );
  view.unmount();
  expect(off).toHaveBeenCalledOnce();
});
it('断线提示可重试，保存失败不更改主题', async () => {
  let offline = () => {};
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: projectBridge,
    models: modelBridge(),
    settings: {
      get: async () => ({
        theme: 'dark',
        transcriptDetail: 2,
        agentKnowledge: true,
      }),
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
  const workspace = await screen.findByRole('main');
  const projects = screen.getByRole('complementary', { name: '项目列表' });
  expect(within(projects).getByText('Lure')).toBeDefined();
  expect(
    within(projects)
      .getByRole('button', { name: '搜索' })
      .hasAttribute('disabled'),
  ).toBe(true);
  expect(screen.queryByText('项目列表')).toBeNull();
  await waitFor(() => expect(workspace.dataset.agentReady).toBe('true'));
  expect(screen.queryByText('Agent 运行环境')).toBeNull();
  expect(screen.queryByText('离线验证成功')).toBeNull();
  offline();
  fireEvent.click(await screen.findByText('重试'));
  await waitFor(() => expect(workspace.dataset.agentReady).toBe('true'));
  expect(screen.queryByText('重试')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  await screen.findByRole('heading', { name: '通用设置' });
  fireEvent.click(screen.getByRole('switch', { name: '深色模式' }));
  await screen.findByRole('alert');
  expect(document.documentElement.dataset.theme).toBe('dark');
  const detail = screen.getByLabelText('对话详细程度') as HTMLSelectElement;
  fireEvent.change(detail, { target: { value: '4' } });
  await waitFor(() => expect(detail.disabled).toBe(false));
  expect(detail.value).toBe('2');
  view.unmount();
});

it('无提供商直接进入模型设置；返回工作区后可从右侧菜单再进入', async () => {
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: projectBridge,
    models: modelBridge([]),
    settings: settingsBridge(),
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

it('在左侧新增并选择项目，项目栏底部提供设置入口', async () => {
  const open = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
    id: 'example',
    name: '示例项目',
    path: '/tmp/example',
  });
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: { ...projectBridge, open },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  const projects = await screen.findByRole('complementary', {
    name: '项目列表',
  });
  const add = within(projects).getByRole('button', { name: '新增项目' });
  await within(projects).findByText('还没有项目');
  const newChat = within(projects).getByRole('button', { name: '新聊天' });
  expect(newChat.hasAttribute('disabled')).toBe(true);
  fireEvent.click(add);
  await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
  expect(
    within(projects).queryByRole('button', { name: /示例项目/ }),
  ).toBeNull();
  fireEvent.click(add);
  await within(projects).findByRole('button', { name: /示例项目/ });
  await waitFor(() => expect(newChat.hasAttribute('disabled')).toBe(false));
  const conversation = screen.getByRole('region', { name: '对话区' });
  expect(
    within(conversation).getByRole('heading', { name: '示例项目' }),
  ).toBeDefined();
  fireEvent.click(within(projects).getByRole('button', { name: '设置' }));
  await screen.findByRole('heading', { name: '通用设置' });
});

it('归档需确认，失败不隐藏项目，成功后可从设置查看并恢复历史对话', async () => {
  const project = { id: crypto.randomUUID(), name: '示例项目', path: '/demo' };
  const session = {
    id: crypto.randomUUID(),
    projectId: project.id,
    title: '一段历史',
  };
  let archived = false;
  const setStatus = vi
    .fn<Bridge['projects']['setStatus']>(async (_, status) => {
      archived = status === 'archived';
    })
    .mockRejectedValueOnce(Error('busy'));
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: { ...chatBridge(), list: async () => (archived ? [] : [session]) },
    projects: {
      ...projectBridge,
      list: async (status = 'active') =>
        (status === 'archived') === archived ? [project] : [],
      setStatus,
    },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  await screen.findByRole('button', { name: session.title });
  click('归档项目');
  click('取消');
  expect(setStatus).not.toHaveBeenCalled();
  click('归档项目');
  click('确认归档');
  await screen.findByText(/请先停止该项目的任务/);
  expect(screen.getByRole('button', { name: project.name })).toBeDefined();
  click('确认归档');
  await screen.findByText('添加项目以开始');
  expect(setStatus).toHaveBeenCalledWith(project.id, 'archived');
  expect(screen.queryByText(session.title)).toBeNull();
  click('设置');
  click('已归档项目');
  await screen.findByText(project.path);
  expect(screen.getByText(project.name)).toBeDefined();
  click('恢复项目');
  await screen.findByText('暂无已归档项目');
  expect(setStatus).toHaveBeenCalledWith(project.id, 'active');
  click('返回工作区');
  await screen.findByRole('button', { name: session.title });
});

it('侧栏仅在生成期间显示带读屏名称的图标，不修改对话标题', async () => {
  const project = { id: crypto.randomUUID(), name: '项目甲', path: '/demo' };
  const id = crypto.randomUUID();
  const chat = chatBridge();
  const snapshot = {
    sessionId: id,
    state: 'idle' as const,
    messages: [],
    truncated: false,
  };
  let finish!: () => void;
  chat.list = async () => [{ id, title: '测试对话', projectId: project.id }];
  chat.history = async (_, __, waitFor) => {
    if (waitFor) {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return snapshot;
    }
    return {
      ...snapshot,
      active: {
        id: crypto.randomUUID(),
        text: '问题',
        partial: '',
        sequence: 1,
        stopping: false,
      },
    };
  };
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat,
    projects: { ...projectBridge, list: async () => [project] },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  const sidebar = within(
    await screen.findByRole('list', { name: '项目甲 的对话' }),
  );
  const icon = await sidebar.findByRole('img', { name: '生成中' });
  expect(icon.closest('button')?.textContent).toBe('测试对话');
  finish();
  await waitFor(() => expect(sidebar.queryByRole('img')).toBeNull());
  expect(sidebar.getByRole('button', { name: '测试对话' })).toBeDefined();
});

async function renderTwoProjects() {
  const projects = [
    { id: 'a', name: '项目甲', path: '/a' },
    { id: 'b', name: '项目乙', path: '/b' },
  ];
  const chat = chatBridge();
  chat.list = async () => [
    { id: 'first', title: '对话甲', projectId: 'a' },
    { id: 'second', title: '对话乙', projectId: 'b' },
  ];
  chat.history = vi.fn<Bridge['chat']['history']>(async (projectId, id) => ({
    sessionId: id ?? (projectId === 'a' ? 'first' : 'second'),
    state: 'idle',
    messages: [
      {
        id: 'thought',
        role: 'thought',
        text: projectId === 'a' ? '分析甲' : '分析乙',
      },
      {
        id: '1',
        role: 'assistant',
        text: projectId === 'a' ? '回答甲' : '回答乙',
      },
    ],
    truncated: false,
  }));
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat,
    projects: { ...projectBridge, list: async () => projects },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  await screen.findByText('回答甲');
  const sidebar = within(
    screen.getByRole('complementary', { name: '项目列表' }),
  );
  return {
    sidebar,
    history: chat.history,
    first: sidebar.getByRole('button', { name: '项目甲' }),
    second: sidebar.getByRole('button', { name: '项目乙' }),
  };
}

it('通用设置默认一档，调整后已有对话立即按新档位显示，不重载历史', async () => {
  const { history } = await renderTwoProjects();
  expect(screen.queryByText('分析甲')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  const detail = screen.getByLabelText('对话详细程度') as HTMLSelectElement;
  expect(detail.value).toBe('1');
  expect(detail.options).toHaveLength(4);
  fireEvent.change(detail, { target: { value: '4' } });
  await waitFor(() => expect(detail.value).toBe('4'));
  fireEvent.click(screen.getByRole('switch', { name: '深色模式' }));
  await waitFor(() => expect(detail.disabled).toBe(false));
  expect(detail.value).toBe('4');
  fireEvent.click(screen.getByRole('button', { name: '返回工作区' }));
  await screen.findByText('分析甲');
  expect(screen.getByText('回答甲')).toBeDefined();
  expect(history).toHaveBeenCalledOnce();
});

it('点击其他项目只切换列表，点击具体对话才切换右侧内容', async () => {
  const { sidebar, history, second } = await renderTwoProjects();
  fireEvent.click(second);
  expect(second.getAttribute('aria-expanded')).toBe('false');
  expect(sidebar.queryByRole('list', { name: '项目乙 的对话' })).toBeNull();
  expect(screen.getByText('回答甲')).toBeDefined();
  fireEvent.click(second);
  expect(second.getAttribute('aria-expanded')).toBe('true');
  expect(history).toHaveBeenCalledOnce();
  expect(
    sidebar.getByRole('button', { name: '对话甲', current: true }),
  ).toBeDefined();
  fireEvent.click(sidebar.getByRole('button', { name: '对话乙' }));
  await screen.findByText('回答乙');
  expect(history).toHaveBeenLastCalledWith('b', 'second');
  expect(
    sidebar.getByRole('button', { name: '对话乙', current: true }),
  ).toBeDefined();
});

it('点击或聚焦对话区只展开当前项目并高亮当前对话，不重载或抢走焦点', async () => {
  const { sidebar, history, first, second } = await renderTwoProjects();
  fireEvent.click(first);
  fireEvent.click(second);
  expect(first.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(screen.getByText('回答甲'));
  expect(
    sidebar.getByRole('button', { name: '对话甲', current: true }),
  ).toBeDefined();
  expect(second.getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(second);
  fireEvent.click(first);
  const input = screen.getByLabelText('消息');
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  expect(
    sidebar.getByRole('button', { name: '对话甲', current: true }),
  ).toBeDefined();
  expect(second.getAttribute('aria-expanded')).toBe('true');
  expect(history).toHaveBeenCalledOnce();
});

it('新建对话时自动展开当前项目', async () => {
  const { sidebar, first } = await renderTwoProjects();
  fireEvent.click(first);
  fireEvent.click(sidebar.getByRole('button', { name: '新聊天' }));
  await sidebar.findByRole('button', { name: '新对话', current: true });
  expect(first.getAttribute('aria-expanded')).toBe('true');
});

it('项目下新建对话不发送，切换历史保留各自的草稿', async () => {
  const project = { id: crypto.randomUUID(), name: '项目甲', path: '/demo' };
  const id = crypto.randomUUID();
  const chat = chatBridge();
  chat.list = async () => [{ id, title: '第一条消息', projectId: project.id }];
  chat.history = async () => ({
    sessionId: id,
    state: 'idle',
    messages: [{ id: '1', role: 'assistant', text: '历史回答' }],
    truncated: false,
  });
  window.lure = {
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat,
    projects: { ...projectBridge, list: async () => [project] },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
  await screen.findByText('历史回答');
  expect(screen.queryByRole('button', { name: /切换项目：/ })).toBeNull();
  expect(screen.getByRole('heading', { name: '第一条消息' })).toBeDefined();
  const sidebar = within(
    screen.getByRole('complementary', { name: '项目列表' }),
  );
  const input = () => screen.getByLabelText('消息') as HTMLTextAreaElement;
  fireEvent.change(input(), { target: { value: '历史草稿' } });
  fireEvent.click(sidebar.getByRole('button', { name: '新聊天' }));
  await screen.findByRole('button', { name: '切换项目：项目甲' });
  expect(screen.queryByText('历史回答')).toBeNull();
  expect(input().value).toBe('');
  expect(screen.queryByRole('button', { name: '项目读写' })).toBeNull();
  fireEvent.change(input(), { target: { value: '空白对话草稿' } });
  fireEvent.click(sidebar.getByRole('button', { name: '第一条消息' }));
  await screen.findByText('历史回答');
  expect(screen.queryByRole('button', { name: /切换项目：/ })).toBeNull();
  expect(screen.getByRole('heading', { name: '第一条消息' })).toBeDefined();
  expect(input().value).toBe('历史草稿');
  fireEvent.click(sidebar.getByRole('button', { name: '新对话' }));
  expect(input().value).toBe('空白对话草稿');
  expect(chat.send).not.toHaveBeenCalled();
});
