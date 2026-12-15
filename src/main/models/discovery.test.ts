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
  for (const url of [
    'http://example.test',
    'https://user:pass@example.test',
    'https://example.test/v1?key=secret',
    'https://example.test/v1#fragment',
  ])
    expect(() => normalizeEndpoint(url)).toThrow('invalid');
  expect(normalizeEndpoint('http://127.0.0.1:9000/v1/')).toBe(
    'http://127.0.0.1:9000/v1',
  );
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
