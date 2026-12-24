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

afterEach(() => {
  cleanup();
  localStorage.removeItem('lure.sidebar.v1');
  localStorage.removeItem('lure.tools');
});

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
const fileBridge = (): Bridge['files'] => ({
  pathForFile: vi.fn(),
  list: async () => ({ entries: [], truncated: false }),
  search: vi.fn(),
  read: vi.fn(),
  watch: () => () => {},
});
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
  manage: vi.fn(),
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
  discover: vi.fn(),
  probe: vi.fn(),
  enableModels: vi.fn(),
  setManualModels: vi.fn(),
  test: async () => 'ready',
  refresh: vi.fn(),
  enable: vi.fn(),
  enableModel: vi.fn(),
  setModelVision: vi.fn(),
  disconnect: vi.fn(),
  login: vi.fn(),
  cancelLogin: vi.fn(),
  submitCallback: vi.fn(),
  subscribe: () => () => {},
});

it('进程离线仍显示应用版本、可切换主题，卸载释放监听', async () => {
  const off = vi.fn();
  window.lure = {
    files: fileBridge(),
    environment: vi.fn(),
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: projectBridge,
    models: modelBridge(),
    settings: settingsBridge(),
    system: {
      version: '1.2.3',
      health: async () => {
        throw Error();
      },
    },
    agent: { subscribe: () => off },
  };
  const view = render(<App />);
  await screen.findByText('连接中断');
  expect(within(screen.getByText('Lure')).getByText('v1.2.3')).toBeDefined();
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
    files: fileBridge(),
    environment: vi.fn(),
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

it('无提供商直接进入模型设置；返回工作区后可从左侧菜单再进入', async () => {
  window.lure = {
    files: fileBridge(),
    environment: vi.fn(),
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
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI 兼容接口' }));
  fireEvent.change(screen.getByLabelText('名称'), {
    target: { value: '私有网关' },
  });
  fireEvent.change(screen.getByLabelText(/Base URL/), {
    target: { value: 'https://example.com/v1' },
  });
  fireEvent.change(screen.getByLabelText(/API Key/), {
    target: { value: 'test-key' },
  });
  fireEvent.click(screen.getByRole('button', { name: '手动添加模型' }));
  fireEvent.change(screen.getByLabelText('模型 ID（每行一个）'), {
    target: { value: 'sample' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存并启用' }));
  await waitFor(() =>
    expect(window.lure.models.save).toHaveBeenCalledWith({
      kind: 'openai_compatible',
      name: '私有网关',
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-key',
      modelIds: ['sample'],
      enabledModelIds: ['sample'],
    }),
  );
});

function renderProjectList(projects: Partial<Bridge['projects']>) {
  window.lure = {
    files: fileBridge(),
    environment: vi.fn(),
    library: { run: vi.fn(), distill: vi.fn() },
    proxy: proxyBridge,
    chat: chatBridge(),
    projects: { ...projectBridge, ...projects },
    models: modelBridge(),
    settings: settingsBridge(),
    system: { health: async () => ({ main: true, agent: true }) },
    agent: { subscribe: () => () => {} },
  };
  render(<App />);
}

it('同名同路径的本地和 SSH 项目在侧栏、项目选择和对话状态中使用不同图标', async () => {
  const local = { id: 'local', name: 'demo', path: '/demo' };
  const remote = {
    ...local,
    id: 'remote',
    machine: { id: crypto.randomUUID(), name: 'gpu-box' },
  };
  renderProjectList({ list: async () => [local, remote] });
  const sidebar = within(
    await screen.findByRole('complementary', { name: '项目列表' }),
  );
  const folder = await sidebar.findByRole('button', { name: 'demo' });
  const server = sidebar.getByRole('button', { name: 'demo · gpu-box' });
  const status = () => screen.getByRole('region', { name: '项目与 Git 状态' });
  expect(folder.querySelector('.lucide-folder-open')).not.toBeNull();
  expect(status().querySelector('.lucide-folder')).not.toBeNull();
  expect(server.querySelector('.lucide-server')).not.toBeNull();
  expect(server.title).toBe('SSH · gpu-box · /demo');

  fireEvent.click(server);
  await sidebar.findByRole('button', { name: '空白对话', current: true });
  expect(folder.querySelector('.lucide-folder')).not.toBeNull();
  expect(server.querySelector('.lucide-server')).not.toBeNull();
  expect(status().querySelector('.lucide-server')).not.toBeNull();
  const picker = within(screen.getByLabelText('选择项目'));
  expect(
    picker.getByTitle('/demo').querySelector('.lucide-folder'),
  ).not.toBeNull();
  expect(
    picker.getByTitle(server.title).querySelector('.lucide-server'),
  ).not.toBeNull();
});

it('在左侧新增并选择项目，项目栏底部提供设置入口', async () => {
  const open = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
    id: 'example',
    name: '示例项目',
    path: '/tmp/example',
  });
  renderProjectList({ open });
  const projects = await screen.findByRole('complementary', {
    name: '项目列表',
  });
  const add = within(projects).getByRole('button', { name: '新增项目' });
  await within(projects).findByText('还没有项目');
  const newChat = within(projects).getByRole('button', { name: '新对话' });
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
    files: fileBridge(),
    environment: vi.fn(),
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

it('侧栏区分生成和未读状态，查看完成的对话后不再提示', async () => {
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
    files: fileBridge(),
    environment: vi.fn(),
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
  await sidebar.findByRole('img', { name: '已完成，未查看' });
  act(() => screen.getByLabelText('消息').focus());
  fireEvent.focus(window);
  await waitFor(() => expect(sidebar.queryByRole('img')).toBeNull());
  expect(sidebar.getByRole('button', { name: '测试对话' })).toBeDefined();
});

async function renderTwoProjects(
  extra: Awaited<ReturnType<Bridge['chat']['list']>> = [],
) {
  const projects = [
    { id: 'a', name: '项目甲', path: '/a' },
    { id: 'b', name: '项目乙', path: '/b' },
  ];
  const chat = chatBridge();
  chat.list = async () => [
    ...extra,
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
    files: fileBridge(),
    environment: vi.fn(),
    library: { run: async () => ({ items: [], total: 0 }), distill: vi.fn() },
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

it('搜索设置只筛选导航，回车打开结果，清空搜索不影响右侧草稿', async () => {
  const { sidebar } = await renderTwoProjects();
  fireEvent.click(sidebar.getByRole('button', { name: '设置' }));
  const menu = within(screen.getByRole('navigation', { name: '设置菜单' }));
  const search = menu.getByRole('searchbox', { name: '搜索设置' });
  const query = (value: string) =>
    fireEvent.change(search, { target: { value } });
  query('  deepseek ');
  expect(menu.queryByRole('button', { name: '通用设置' })).toBeNull();
  expect(screen.getByRole('heading', { name: '通用设置' })).toBeDefined();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(
    menu.getByRole('button', { name: '模型设置', current: 'page' }),
  ).toBeDefined();
  expect(menu.getByRole('button', { name: '通用设置' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '添加提供商' }));
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI 兼容接口' }));
  fireEvent.change(screen.getByLabelText('名称'), {
    target: { value: '草稿' },
  });
  query('无此项');
  expect(menu.getByText('未找到相关设置')).toBeDefined();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(menu.getByRole('button', { name: '已归档项目' })).toBeDefined();
  expect(screen.getByDisplayValue('草稿')).toBeDefined();
});

it('搜索技能进入独立 Skills 设置，首次打开和切换对话后都使用当前项目与会话', async () => {
  await renderTwoProjects();
  const environment = vi.fn<Bridge['environment']>(async ({ action }) => {
    const global = { user: true, project: false, roam: false };
    return action === 'skillSettings'
      ? { skillSettings: { global, effective: global, overrides: {} } }
      : { skillListing: { status: 'ready', skills: [], skipped: [] } };
  });
  window.lure.environment = environment;
  const check = async (projectId: string, sessionId: string) => {
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const search = screen.getByRole('searchbox', { name: '搜索设置' });
    fireEvent.change(search, { target: { value: '技能' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    screen.getByRole('button', { name: 'Skills', current: 'page' });
    await screen.findByRole('heading', { name: '当前工作区技能' });
    expect(environment).toHaveBeenCalledWith({
      action: 'skills',
      projectId,
      sessionId,
    });
  };
  await check('a', 'first');
  fireEvent.click(screen.getByRole('button', { name: '返回工作区' }));
  await screen.findByText('回答甲');
  fireEvent.click(screen.getByRole('button', { name: '项目乙' }));
  fireEvent.click(screen.getByRole('button', { name: '对话乙' }));
  await screen.findByText('回答乙');
  await check('b', 'second');
});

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

it('侧栏精简列表保留选中和运行中的对话，搜索含折叠项且不切换会话', async () => {
  const now = Date.now();
  const { sidebar, history, first } = await renderTwoProjects([
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `s${i}`,
      projectId: 'a',
      title: `修复 ${i}`,
      updated: now - i * 60000,
    })),
    {
      id: 'job',
      projectId: 'a',
      title: '运行测试',
      activity: 'running',
      retrying: true,
    },
    { id: 'other', projectId: 'b', title: 'Deploy', activity: 'recovery' },
  ]);
  const click = (name: string) =>
    fireEvent.click(sidebar.getByRole('button', { name }));
  expect(sidebar.getByText('对话甲')).toBeDefined();
  expect(sidebar.getByText('运行测试')).toBeDefined();
  expect(sidebar.getByText('5分')).toBeDefined();
  expect(sidebar.queryByText('修复 7')).toBeNull();
  click('展开其余 2 个对话');
  expect(sidebar.getByText('修复 7')).toBeDefined();
  click('收起对话');
  fireEvent.click(first);
  expect(sidebar.getByTitle('1 个任务运行中')).toBeDefined();
  click('搜索');
  const search = sidebar.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'deploy' } });
  expect(sidebar.getByRole('img', { name: '等待恢复' })).toBeDefined();
  expect(sidebar.queryByText('项目甲')).toBeNull();
  fireEvent.change(search, { target: { value: '修复 7' } });
  expect(sidebar.getByText('修复 7')).toBeDefined();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(
    sidebar
      .getByRole('button', { name: '项目甲' })
      .getAttribute('aria-expanded'),
  ).toBe('false');
  expect(
    sidebar
      .getByRole('button', { name: '项目乙' })
      .getAttribute('aria-expanded'),
  ).toBe('false');
  click('排序与筛选');
  fireEvent.click(sidebar.getByLabelText('仅运行中'));
  expect(sidebar.getByText('运行测试')).toBeDefined();
  expect(sidebar.getByRole('img', { name: '模型重试中' })).toBeDefined();
  expect(sidebar.queryByText('修复 0')).toBeNull();
  expect(sidebar.queryByText('项目乙')).toBeNull();
  expect(history).toHaveBeenCalledOnce();
});

it('侧栏展开、项目排序和宽度在进入设置再返回时保留', async () => {
  const { sidebar, second } = await renderTwoProjects([
    {
      id: 'recent',
      projectId: 'b',
      title: '最近对话',
      updated: Date.now(),
      activity: 'failed',
    },
  ]);
  fireEvent.click(second);
  expect(sidebar.getByRole('img', { name: '执行失败' })).toBeDefined();
  fireEvent.click(sidebar.getByRole('button', { name: '排序与筛选' }));
  fireEvent.change(sidebar.getByRole('combobox', { name: '项目排序' }), {
    target: { value: 'recent' },
  });
  fireEvent.keyDown(sidebar.getByRole('button', { name: '调整侧栏宽度' }), {
    key: 'ArrowRight',
  });
  fireEvent.click(sidebar.getByRole('button', { name: '设置' }));
  fireEvent.click(await screen.findByRole('button', { name: '返回工作区' }));
  const row = await screen.findByRole('button', { name: '项目乙' });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(
    screen.getByRole('main').style.getPropertyValue('--sidebar-width'),
  ).toBe('290px');
  expect(screen.getAllByRole('button', { name: /^项目[甲乙]$/ })[0]).toBe(row);
});

it('新建对话时自动展开当前项目', async () => {
  const { sidebar, first } = await renderTwoProjects();
  fireEvent.click(first);
  fireEvent.click(sidebar.getByRole('button', { name: '新对话' }));
  await sidebar.findByRole('button', { name: '空白对话', current: true });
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
    files: fileBridge(),
    environment: vi.fn(),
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
  fireEvent.click(sidebar.getByRole('button', { name: '新对话' }));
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
  fireEvent.click(sidebar.getByRole('button', { name: '空白对话' }));
  expect(input().value).toBe('空白对话草稿');
  expect(chat.send).not.toHaveBeenCalled();
});

it('右栏打开时对话可继续编辑，切换面板后记住宽度并可收起', async () => {
  await renderTwoProjects();
  const input = screen.getByLabelText('消息');
  fireEvent.change(input, { target: { value: '草稿' } });
  expect(
    screen.queryByRole('complementary', { name: '工作区工具' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '展开右侧栏' }));
  const aside = screen.getByRole('complementary', { name: '工作区工具' });
  const tools = within(aside);
  const files = tools.getByRole('tab', { name: '文件', selected: true });
  const notes = tools.getByRole('tab', { name: '笔记' });
  expect(tools.getAllByRole('tab')).toEqual([files, notes]);
  fireEvent.keyDown(files, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(notes);
  fireEvent.keyDown(notes, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(files);
  fireEvent.keyDown(files, { key: 'End' });
  expect(tools.getByRole('tabpanel', { name: '项目笔记' })).toBeDefined();
  expect(screen.getByRole('log')).toBeDefined();
  fireEvent.keyDown(tools.getByRole('button', { name: '调整右侧栏宽度' }), {
    key: 'ArrowLeft',
  });
  fireEvent.click(tools.getByRole('button', { name: '收起右侧栏' }));
  fireEvent.click(screen.getByRole('button', { name: '展开右侧栏' }));
  expect(
    tools.getByRole('tab', { name: '笔记', selected: true }),
  ).toBeDefined();
  expect(JSON.parse(localStorage.getItem('lure.tools') ?? '{}').width).toBe(
    330,
  );
  expect((screen.getByLabelText('消息') as HTMLTextAreaElement).value).toBe(
    '草稿',
  );
});

it('旧轨迹偏好回退为收起的文件面板，保留宽度并继续显示对话', async () => {
  localStorage.setItem(
    'lure.tools',
    JSON.stringify({ panel: 'trace', open: true, width: 420 }),
  );
  await renderTwoProjects();
  expect(screen.getByRole('log')).toBeDefined();
  expect(
    screen.queryByRole('complementary', { name: '工作区工具' }),
  ).toBeNull();
  expect(JSON.parse(localStorage.getItem('lure.tools') ?? '{}')).toEqual({
    panel: 'files',
    open: false,
    width: 420,
  });
});

it('对话按项目开标签；关闭只移除标签并回到最近使用的对话', async () => {
  const { sidebar } = await renderTwoProjects([
    { id: 'next', projectId: 'a', title: '接续', updated: 3 },
  ]);
  const tabs = within(screen.getByRole('tablist', { name: '已打开的标签' }));
  expect(
    tabs.getByRole('tab', { name: '对话甲', selected: true }),
  ).toBeDefined();
  fireEvent.change(screen.getByLabelText('消息'), {
    target: { value: '保留文字' },
  });
  fireEvent.click(sidebar.getByRole('button', { name: '接续' }));
  await waitFor(() =>
    expect(
      tabs.getByRole('tab', { name: '接续', selected: true }),
    ).toBeDefined(),
  );
  fireEvent.click(tabs.getByRole('tab', { name: '对话甲' }));
  await waitFor(() =>
    expect((screen.getByLabelText('消息') as HTMLTextAreaElement).value).toBe(
      '保留文字',
    ),
  );
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  await waitFor(() =>
    expect(
      tabs.getByRole('tab', { name: '接续', selected: true }),
    ).toBeDefined(),
  );
  expect(tabs.queryByRole('tab', { name: '对话甲' })).toBeNull();
  expect(sidebar.getByRole('button', { name: '对话甲' })).toBeDefined();
});
