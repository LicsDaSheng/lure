import { expect, test, vi } from 'vitest';
import {
  discoverModels,
  normalizeEndpoint,
  validateCallback,
} from './discovery';

const signal = new AbortController().signal;

test('模型发现保留 API 路径并禁止把认证头带到重定向目标', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        data: [
          { id: 'model/a', name: '对话' },
          { id: 'image-gen', input_modalities: ['image'] },
        ],
      }),
    ),
  );
  await expect(
    discoverModels(
      'https://api.example/v1/',
      'test-secret',
      false,
      signal,
      request,
    ),
  ).resolves.toEqual([{ id: 'model/a', name: '对话' }]);
  expect(request).toHaveBeenCalledWith(
    'https://api.example/v1/models',
    expect.objectContaining({
      redirect: 'error',
      headers: {
        Authorization: 'Bearer test-secret',
        Accept: 'application/json',
      },
    }),
  );
});

test('远程 HTTP 只用于兼容网关，保留端口和路径且不跟随重定向', async () => {
  const baseUrl = 'http://203.0.113.10:9400/openai/v1';
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ data: [] }));
  await expect(
    discoverModels(baseUrl, 'test', false, signal, request),
  ).rejects.toThrow('invalid');
  expect(request).not.toHaveBeenCalled();
  await discoverModels(`${baseUrl}/`, 'test', true, signal, request);
  expect(request).toHaveBeenCalledWith(
    `${baseUrl}/models`,
    expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({ Authorization: 'Bearer test' }),
    }),
  );
});

test('本机 HTTP 无需确认，允许远程 HTTP 也不能绕过地址校验', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const url = `http://${host}:9000/v1`;
    expect(normalizeEndpoint(`${url}/`)).toBe(url);
  }
  expect(() => normalizeEndpoint('http://example.test')).toThrow('invalid');
  for (const url of [
    'not a URL',
    'file:///tmp/models',
    'ftp://example.test',
    'http://user:pass@example.test',
    'http://example.test/v1?key=secret',
    'http://example.test/v1#fragment',
    'https://user:pass@example.test',
    'https://example.test/v1?key=secret',
    'https://example.test/v1#fragment',
    'https://example.test/v1",',
    'https://example.test/v1%22,',
  ])
    expect(() => normalizeEndpoint(url, true)).toThrow('invalid');
});

test('无密钥兼容网关发现模型时不发送认证头', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ data: [] }));
  await discoverModels('http://gateway.example/v1', '', true, signal, request);
  expect(request).toHaveBeenCalledWith(
    'http://gateway.example/v1/models',
    expect.objectContaining({ headers: { Accept: 'application/json' } }),
  );
});

test('兼容网关从输入模态识别视觉能力，未声明时不根据名称或输出模态猜测', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      data: [
        { id: 'one', input_modalities: ['text', 'image'] },
        { id: 'two', input_modalities: ['text'] },
        { id: 'vision', output_modalities: ['image'] },
      ],
    }),
  );
  await expect(
    discoverModels('https://gateway.example', '', true, signal, request),
  ).resolves.toEqual([
    { id: 'one', name: 'one', reportedVision: true },
    { id: 'two', name: 'two', reportedVision: false },
    { id: 'vision', name: 'vision' },
  ]);
});

test('兼容网关可以没有模型列表，但不把认证或不完整目录当成空列表', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ data: [], has_more: true }));
  const run = () =>
    discoverModels('https://gateway.example', 'test', true, signal, request);
  await expect(run()).rejects.toThrow('manual');
  await expect(run()).rejects.toThrow('auth');
  await expect(run()).rejects.toThrow('unavailable');
});

test('手动回调只接受当前这次浏览器授权的完整本机回调', () => {
  const callback =
    'http://localhost:1455/auth/callback?code=example&state=current';
  expect(validateCallback(callback, 'current')).toBe(callback);
  expect(() => validateCallback(callback, 'previous')).toThrow('invalid');
  expect(() =>
    validateCallback(callback.replace('localhost', 'host.example'), 'current'),
  ).toThrow('invalid');
  expect(() => validateCallback('example', 'current')).toThrow('invalid');
});
