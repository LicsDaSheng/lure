// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ProviderKind, ProviderModel } from '../../../shared/models';
import { ModelManagement } from './ModelManagement';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const manual: ProviderModel = {
  id: 'local',
  name: 'local',
  enabled: true,
  manual: true,
  missing: false,
  source: null,
};
const remote: ProviderModel = {
  ...manual,
  id: 'remote',
  name: '远程模型',
  manual: false,
  source: 'remote',
  reportedVision: true,
};

function setup(kind: ProviderKind = 'openai_compatible') {
  const id = crypto.randomUUID();
  const models = {
    test: vi.fn().mockResolvedValue('ready'),
    save: vi.fn(),
    disconnect: vi.fn(),
    enableModel: vi.fn(),
    setModelVision: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal('lure', { models });
  const view = (entries: ProviderModel[]) => (
    <ModelManagement
      data={{
        login: { state: 'idle', manual: false },
        providers: [
          {
            id,
            kind,
            name: '原网关',
            baseUrl: 'https://gateway.example/v1',
            credential: 'saved',
            enabled: true,
            refresh: 'ready',
            models: entries,
          },
        ],
      }}
      loadError={false}
      reload={vi.fn()}
    />
  );
  const { rerender } = render(view([manual]));
  const update = (...entries: ProviderModel[]) => rerender(view(entries));
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  return { id, models, click, fill, update };
}

function vision(id: string) {
  return screen.getByRole<HTMLSelectElement>('combobox', {
    name: `图片输入 ${id}`,
  });
}

test('兼容网关的图片输入随快照更新，手动与远程模型分别覆盖或恢复自动', async () => {
  const { id, models, fill, update } = setup();
  update(manual, remote);
  const local = vision('local');
  const catalog = vision('remote');
  expect(local.selectedOptions[0]?.text).toBe('自动（纯文本）');
  expect(catalog.selectedOptions[0]?.text).toBe('自动（支持）');

  fill('图片输入 local', 'true');
  expect(models.setModelVision).toHaveBeenCalledWith(id, 'local', true);
  expect(catalog.disabled).toBe(true);
  await waitFor(() => expect(local.disabled).toBe(false));
  const enabled = { ...manual, visionOverride: true };
  update(enabled, remote);
  expect(local.selectedOptions[0]?.text).toBe('开启');

  fill('图片输入 remote', 'false');
  expect(models.setModelVision).toHaveBeenLastCalledWith(id, 'remote', false);
  await waitFor(() => expect(catalog.disabled).toBe(false));
  update(enabled, { ...remote, visionOverride: false });
  expect(catalog.selectedOptions[0]?.text).toBe('关闭');

  fill('图片输入 remote', 'auto');
  expect(models.setModelVision).toHaveBeenLastCalledWith(id, 'remote', null);
  await waitFor(() => expect(catalog.disabled).toBe(false));
  update(enabled, remote);
  expect(catalog.selectedOptions[0]?.text).toBe('自动（支持）');
  expect(models.enableModel).not.toHaveBeenCalled();
});

test('修改图片输入失败时保留原选择并显示错误', async () => {
  const { models, fill, update } = setup();
  update({ ...remote, reportedVision: false });
  models.setModelVision.mockRejectedValueOnce(new Error('busy'));
  fill('图片输入 remote', 'true');
  expect((await screen.findByRole('alert')).textContent).toMatch(/请稍候/);
  expect(vision('remote').selectedOptions[0]?.text).toBe('自动（纯文本）');
  expect(vision('remote').disabled).toBe(false);
});

test.each(['openai_codex', 'deepseek'] as const)(
  '%s 官方模型不显示图片输入选择器',
  (kind) => {
    const { update } = setup(kind);
    update({ ...remote, source: 'sdk' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(
      screen.getByRole('button', { name: '停用模型 remote' }),
    ).toBeDefined();
  },
);

test('网关地址结尾带有引号和逗号时提示检查，不发送请求', () => {
  const { models, click, fill } = setup();
  click('编辑配置');
  fill('Base URL', 'https://gateway.example/v1%22,');
  fill('API Key', 'test-key');
  click('测试连接');
  expect(screen.getByRole('alert').textContent).toMatch(/结尾.*引号.*逗号/);
  expect(models.test).not.toHaveBeenCalled();
});

test('断开连接后关闭对应的编辑表单，不再提示沿用原密钥', async () => {
  const { click } = setup();
  click('编辑配置');
  expect(screen.getByPlaceholderText('已保存，留空保持不变')).toBeDefined();
  click('断开连接');
  click('确认');
  await waitFor(() => expect(screen.queryByLabelText('Base URL')).toBeNull());
});

test('已有网关可显式移除密钥，DeepSeek 仍要求 API Key', async () => {
  const { models, click } = setup();
  click('DeepSeek');
  expect(screen.getByLabelText('API Key').hasAttribute('required')).toBe(true);
  click('编辑配置');
  expect(screen.getByPlaceholderText('已保存，留空保持不变')).toBeDefined();
  fireEvent.click(screen.getByRole('checkbox', { name: /无密钥连接/ }));
  click('保存配置');
  await waitFor(() => expect(screen.queryByLabelText('Base URL')).toBeNull());
  expect(models.save).toHaveBeenCalledWith(
    expect.objectContaining({ id: expect.any(String), apiKey: null }),
  );
});

test('新增兼容网关不覆盖已有配置；有无密钥都需要确认远程 HTTP 地址', async () => {
  const { models, click, fill } = setup();
  click('编辑配置');
  click('新增 OpenAI 兼容网关');
  expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('');
  fill('名称', '新网关');
  fill('模型 ID（每行一个）', 'local');
  fill('Base URL', 'http://localhost:9400/v1');
  expect(screen.queryByRole('checkbox')).toBeNull();
  fill('Base URL', 'http://gateway.example/v1');
  fill('API Key', 'test-key');
  const confirm = () => screen.getByRole('checkbox', { name: /明文/ });
  click('测试连接');
  click('保存配置');
  expect(models.test).not.toHaveBeenCalled();
  expect(models.save).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  click('测试连接');
  await screen.findByText(/模型目录可访问/);
  expect(models.test).toHaveBeenCalledWith(
    expect.objectContaining({ allowRemoteHttp: true }),
  );
  const baseUrl = 'http://gateway.example:9400/openai/v1';
  fill('Base URL', baseUrl);
  expect(screen.queryByText(/模型目录可访问/)).toBeNull();
  expect((screen.getByLabelText('API Key') as HTMLInputElement).value).toBe('');
  click('保存配置');
  expect(models.save).not.toHaveBeenCalled();
  fireEvent.click(confirm());
  click('保存配置');
  await waitFor(() => expect(screen.queryByLabelText('Base URL')).toBeNull());
  expect(models.save).toHaveBeenCalledWith({
    kind: 'openai_compatible',
    name: '新网关',
    baseUrl,
    allowRemoteHttp: true,
    apiKey: '',
    modelIds: ['local'],
  });
});
