// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ModelManagement } from './ModelManagement';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const models = {
    test: vi.fn().mockResolvedValue('ready'),
    save: vi.fn(),
    disconnect: vi.fn(),
  };
  vi.stubGlobal('lure', { models });
  render(
    <ModelManagement
      data={{
        login: { state: 'idle', manual: false },
        providers: [
          {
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
            ],
          },
        ],
      }}
      loadError={false}
      reload={vi.fn()}
    />,
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  return { models, click, fill };
}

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
