// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ThinkingCatalog } from '../../../shared/chat';
import type { ModelSnapshot } from '../../../shared/models';
import { ModelManagement } from './ModelManagement';
import type { Provider } from './ModelUI';

afterEach(() => {
  cleanup();
  localStorage.removeItem('lure.model-preferences.v1');
  vi.unstubAllGlobals();
});

const gateway: Provider = {
  id: crypto.randomUUID(),
  kind: 'openai_compatible',
  name: '原网关',
  baseUrl: 'https://gateway.example/v1',
  credential: 'saved',
  enabled: true,
  refresh: 'ready',
  models: [
    {
      id: 'local',
      name: 'local',
      enabled: true,
      manual: true,
      missing: false,
      source: null,
    },
    {
      id: 'remote',
      name: '云端模型',
      enabled: false,
      manual: false,
      missing: false,
      source: 'remote',
      reportedVision: true,
    },
  ],
};
const idle = { state: 'idle' as const, manual: false };
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }));
const dialog = () => within(screen.getByRole('dialog'));
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

function setup(
  providers: Provider[] = [gateway],
  levels: ThinkingCatalog['levels'] = [],
) {
  const models = {
    test: vi.fn().mockResolvedValue('ready'),
    discover: vi.fn().mockResolvedValue({
      state: 'ready',
      models: [
        { id: 'a', name: 'Alice' },
        { id: 'b', name: 'Bob' },
      ],
    }),
    save: vi.fn().mockResolvedValue(gateway.id),
    enable: vi.fn(),
    enableModel: vi.fn(),
    enableModels: vi.fn(),
    setManualModels: vi.fn(),
    setModelVision: vi.fn().mockResolvedValue(undefined),
    probe: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn(),
    login: vi.fn(),
    cancelLogin: vi.fn(),
  };
  vi.stubGlobal('lure', {
    models,
    chat: { levels: async () => ({ levels }) },
  });
  const leave = vi.fn();
  const ui = (data: ModelSnapshot) => (
    <ModelManagement
      data={data}
      loadError={false}
      reload={vi.fn()}
      leave={leave}
    />
  );
  const view = render(ui({ providers, login: idle }));
  return {
    models,
    leave,
    update: (data: ModelSnapshot) => view.rerender(ui(data)),
  };
}

// jsdom 不支持原生 popover 的展开，Electron 测试覆盖真实菜单操作。
const vision = (id: string) =>
  screen.getByLabelText<HTMLSelectElement>(`图片输入 ${id}`);

test('兼容网关图片输入由快照控制，手动与远程模型可独立覆盖、筛选并恢复自动', async () => {
  const { models, update } = setup();
  const snapshot = (local: boolean, remote?: boolean) =>
    update({
      login: idle,
      providers: [
        {
          ...gateway,
          models: gateway.models.map((m) => ({
            ...m,
            visionOverride: m.manual ? local : remote,
          })),
        },
      ],
    });
  click('管理 原网关');
  const local = vision('local');
  const catalog = vision('remote');
  expect(local.selectedOptions[0]?.text).toBe('自动（纯文本）');
  expect(catalog.selectedOptions[0]?.text).toBe('自动（支持）');
  expect(screen.getAllByText('视觉')).toHaveLength(1);
  fill('图片输入 local', 'true');
  expect(models.setModelVision).toHaveBeenCalledWith(gateway.id, 'local', true);
  expect(catalog.disabled).toBe(true);
  await waitFor(() => expect(local.disabled).toBe(false));
  snapshot(true);
  expect(local.selectedOptions[0]?.text).toBe('开启');
  expect(screen.getAllByText('视觉')).toHaveLength(2);
  fill('图片输入 remote', 'false');
  expect(models.setModelVision).toHaveBeenLastCalledWith(
    gateway.id,
    'remote',
    false,
  );
  await waitFor(() => expect(catalog.disabled).toBe(false));
  snapshot(true, false);
  expect(catalog.selectedOptions[0]?.text).toBe('关闭');
  click('支持视觉 1');
  expect(screen.queryByText('云端模型')).toBeNull();
  click('全部 2');
  fill('图片输入 remote', 'auto');
  expect(models.setModelVision).toHaveBeenLastCalledWith(
    gateway.id,
    'remote',
    null,
  );
  await waitFor(() => expect(vision('remote').disabled).toBe(false));
  snapshot(true);
  expect(vision('remote').selectedOptions[0]?.text).toBe('自动（支持）');
  expect(models.enableModel).not.toHaveBeenCalled();
});

test('修改图片输入失败时保留原选择并显示错误', async () => {
  const { models } = setup();
  click('管理 原网关');
  models.setModelVision.mockRejectedValueOnce(new Error('busy'));
  fill('图片输入 local', 'true');
  expect((await screen.findByRole('alert')).textContent).toMatch(/请稍候/);
  expect(vision('local').selectedOptions[0]?.text).toBe('自动（纯文本）');
  expect(vision('local').disabled).toBe(false);
});

test.each(['openai_codex', 'deepseek'] as const)(
  '%s 只按内置能力显示和筛选视觉模型，不能手动覆盖',
  async (kind) => {
    setup(
      [{ ...gateway, kind }],
      [{ kind, modelId: 'local', levels: ['off'], vision: true }],
    );
    click('管理 原网关');
    await screen.findByText('视觉');
    expect(screen.queryByLabelText(/^图片输入 /)).toBeNull();
    click('支持视觉 1');
    expect(screen.getByText('local')).toBeDefined();
    expect(screen.queryByText('云端模型')).toBeNull();
  },
);

test('网关地址结尾带有引号和逗号时提示检查，不发送请求', () => {
  const { models } = setup([]);
  click('OpenAI 兼容接口');
  fill(/Base URL/, 'https://gateway.example/v1%22,');
  fill(/API Key/, 'test-key');
  click('获取模型列表');
  expect(screen.getByRole('alert').textContent).toMatch(/结尾.*引号.*逗号/);
  expect(models.discover).not.toHaveBeenCalled();
});

test('首次只展示接入入口；未填名称和模型 ID 即可获取目录，仅保存勾选项并进入详情', async () => {
  const { models, leave, update } = setup([]);
  expect(screen.queryByText('使用 ChatGPT 登录')).toBeNull();
  click('OpenAI 兼容接口');
  fill(/Base URL/, 'https://gateway.example/v1');
  click('获取模型列表');
  await screen.findByText(/已获取 2 个模型/);
  expect(models.discover).toHaveBeenCalledWith({
    kind: 'openai_compatible',
    baseUrl: gateway.baseUrl,
    apiKey: '',
  });
  expect(models.save).not.toHaveBeenCalled();
  fill('名称', '原网关');
  click('保存并启用');
  expect(screen.getByRole('alert').textContent).toContain('勾选模型');
  fill('搜索模型', 'BOB');
  click('全选匹配项 (1)');
  fill('搜索模型', '');
  expect((screen.getByLabelText('a') as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText('b') as HTMLInputElement).checked).toBe(true);
  click('保存并启用');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.save).toHaveBeenCalledExactlyOnceWith({
    kind: 'openai_compatible',
    name: '原网关',
    baseUrl: gateway.baseUrl,
    apiKey: '',
    modelIds: [],
    enabledModelIds: ['b'],
  });
  update({ providers: [gateway], login: idle });
  expect(screen.getByRole('heading', { name: '原网关' })).toBeDefined();
  click('前往工作区');
  expect(leave).toHaveBeenCalledOnce();
  click('返回模型设置');
  expect(screen.queryByRole('heading', { name: '原网关' })).toBeNull();
  expect(screen.queryByText('云端模型')).toBeNull();
});

test('不支持目录时自动展开手动填写，按行校验、去重；取消不会直接丢失草稿', async () => {
  const { models } = setup();
  models.discover.mockResolvedValue({ state: 'manual' });
  click('添加提供商');
  click('OpenAI 兼容接口');
  fill('名称', '本地');
  fill(/Base URL/, 'http://localhost:8000/v1');
  click('获取模型列表');
  await screen.findByText(/未找到模型目录/);
  fill('模型 ID（每行一个）', 'abc\nbad model');
  click('保存并启用');
  expect(screen.getByRole('alert').textContent).toContain('第 2 行');
  click('取消');
  click('继续编辑');
  expect(
    (screen.getByLabelText(/模型 ID（每行一个）/) as HTMLTextAreaElement).value,
  ).toBe('abc\nbad model');
  fill('模型 ID（每行一个）', 'abc\n abc \nxyz');
  click('保存并启用');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.save).toHaveBeenCalledWith(
    expect.objectContaining({
      modelIds: ['abc', 'xyz'],
      enabledModelIds: ['abc', 'xyz'],
    }),
  );
});

test('编辑与新增分离，Esc 提醒后可以放弃；留空保留原密钥和远程偏好，显式切换才移除密钥', async () => {
  const { models } = setup();
  click('管理 原网关');
  click('编辑配置');
  fill('名称', '未保存');
  fireEvent(
    screen.getByRole('dialog'),
    new Event('cancel', { cancelable: true }),
  );
  click('放弃修改');
  expect(models.save).not.toHaveBeenCalled();
  click('编辑配置');
  expect(screen.getByPlaceholderText('已保存，留空保持不变')).toBeDefined();
  expect(screen.getByDisplayValue('原网关')).toBeDefined();
  click('保存修改');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.save).toHaveBeenCalledWith({
    id: gateway.id,
    name: gateway.name,
    kind: gateway.kind,
    baseUrl: gateway.baseUrl,
    apiKey: '',
    modelIds: ['local'],
  });
  click('编辑配置');
  fireEvent.click(screen.getByRole('checkbox', { name: /无密钥连接/ }));
  click('保存修改');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: gateway.id, apiKey: null }),
  );
});

test('新增网关不覆盖已有配置，远程 HTTP 先确认，换地址后清除密钥、目录和确认', async () => {
  const { models } = setup();
  click('添加提供商');
  click('OpenAI 兼容接口');
  expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('');
  fill('名称', '新网关');
  fill(/Base URL/, 'http://localhost:9400/v1');
  expect(screen.queryByRole('checkbox')).toBeNull();
  fill(/Base URL/, 'http://gateway.example/v1');
  fill(/API Key/, 'test-key');
  const confirm = () => screen.getByRole('checkbox', { name: /明文/ });
  click('获取模型列表');
  click('保存并启用');
  expect(models.discover).not.toHaveBeenCalled();
  expect(models.save).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  click('获取模型列表');
  await screen.findByText(/已获取 2 个模型/);
  expect(models.discover).toHaveBeenCalledWith(
    expect.objectContaining({ allowRemoteHttp: true, apiKey: 'test-key' }),
  );
  fireEvent.click(screen.getByLabelText('a'));
  const baseUrl = 'http://gateway.example:9400/openai/v1';
  fill(/Base URL/, baseUrl);
  expect(screen.queryByLabelText('a')).toBeNull();
  expect((screen.getByLabelText(/API Key/) as HTMLInputElement).value).toBe('');
  click('手动添加模型');
  fill('模型 ID（每行一个）', 'local');
  click('保存并启用');
  expect(models.save).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  click('保存并启用');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.save).toHaveBeenCalledWith({
    kind: 'openai_compatible',
    name: '新网关',
    baseUrl,
    allowRemoteHttp: true,
    apiKey: '',
    modelIds: ['local'],
    enabledModelIds: ['local'],
  });
});

test('已添加的官方服务跳转详情；DeepSeek 要求密钥，目录测试和推理测试独立', async () => {
  const { models, update } = setup();
  click('添加提供商');
  click('DeepSeek');
  expect(screen.getByLabelText('API Key').hasAttribute('required')).toBe(true);
  fill('API Key', 'token');
  click('测试连接');
  await screen.findByText(/尚未发送推理请求/);
  expect(models.test).toHaveBeenCalledWith({
    kind: 'deepseek',
    apiKey: 'token',
  });
  expect(models.probe).not.toHaveBeenCalled();
  click('取消');
  click('放弃修改');
  update({
    login: idle,
    providers: [{ ...gateway, kind: 'deepseek', name: 'DeepSeek' }],
  });
  click('添加提供商');
  click('查看 DeepSeek');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('heading', { name: 'DeepSeek' })).toBeDefined();
});

test('Codex 等待浏览器回调可取消，成功自动进入对应详情，再次打开不误判成功', async () => {
  const { models, update } = setup([]);
  click('OpenAI Codex');
  click('使用 ChatGPT 登录');
  update({ login: { state: 'browser', manual: true }, providers: [] });
  await screen.findByLabelText(/完整回调地址/);
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: '取消授权' }).hasAttribute('disabled'),
    ).toBe(false),
  );
  click('取消授权');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.cancelLogin).toHaveBeenCalledOnce();
  update({ login: idle, providers: [] });
  click('OpenAI Codex');
  click('使用 ChatGPT 登录');
  update({
    login: { state: 'connected', manual: false },
    providers: [
      { ...gateway, kind: 'openai_codex', name: 'OpenAI Codex', baseUrl: null },
    ],
  });
  await screen.findByRole('button', { name: '管理授权' });
  expect(screen.queryByRole('dialog')).toBeNull();
  click('管理授权');
  expect(dialog().getByRole('button', { name: '重新授权' })).toBeDefined();
});

test('概览和详情按对话可选性计数；断开需要确认，不删除配置', async () => {
  const { models, update } = setup();
  expect(screen.getByText('1 / 2 个模型可选')).toBeDefined();
  expect(screen.queryByText('云端模型')).toBeNull();
  click('管理 原网关');
  click('原网关 的更多操作');
  fireEvent.click(screen.getByText('断开连接'));
  expect(models.disconnect).not.toHaveBeenCalled();
  fireEvent.click(dialog().getByRole('button', { name: '断开连接' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.disconnect).toHaveBeenCalledWith(gateway.id, false);
  update({ providers: [{ ...gateway, credential: 'missing' }], login: idle });
  expect(screen.getByText('0 / 2 个模型可选')).toBeDefined();
  expect(screen.getByText(/已保留模型开关/)).toBeDefined();
  click('重新连接');
  expect(screen.queryByPlaceholderText('已保存，留空保持不变')).toBeNull();
});

test('按名称或 ID 搜索全部模型，批量操作只提交当前匹配项，手动添加不提交凭据', async () => {
  const { models } = setup();
  click('管理 原网关');
  fill('搜索模型', '云端');
  expect(screen.queryByText('local')).toBeNull();
  click('启用匹配项 (1)');
  await waitFor(() =>
    expect(models.enableModels).toHaveBeenCalledWith(
      gateway.id,
      ['remote'],
      true,
    ),
  );
  fill('搜索模型', 'LOCAL');
  expect(screen.queryByText('云端模型')).toBeNull();
  click('设为常用 local');
  click('常用 1');
  fill('搜索模型', '');
  expect(screen.queryByText('云端模型')).toBeNull();
  click('添加模型');
  fill('模型 ID（每行一个）', 'another');
  fireEvent.click(dialog().getByRole('button', { name: '添加模型' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(models.setManualModels).toHaveBeenCalledWith(gateway.id, [
    'local',
    'another',
  ]);
  expect(models.save).not.toHaveBeenCalled();
});
