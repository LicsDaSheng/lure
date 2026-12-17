import { expect, test, vi } from 'vitest';
import { readUsage } from './usage';

const signal = new AbortController().signal;

test('Codex 只取七天窗口，支持周限额作为主窗口，不回传账户数据', async () => {
  const short = {
    limit_window_seconds: 18000,
    used_percent: 5,
    reset_at: 1893456000,
  };
  const week = {
    limit_window_seconds: 604800,
    used_percent: 37,
    reset_at: 1894000000,
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        email: 'private@example.com',
        rate_limit: { primary_window: short, secondary_window: week },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        rate_limit: {
          primary_window: { ...week, used_percent: 100 },
          secondary_window: null,
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ rate_limit: { primary_window: short } }),
    );
  const run = () =>
    readUsage('openai_codex', 'access', 'account', signal, request);
  await expect(run()).resolves.toEqual({
    kind: 'openai_codex',
    remainingPercent: 63,
    resetsAt: 1894000000000,
  });
  expect(request).toHaveBeenCalledWith(
    'https://chatgpt.com/backend-api/wham/usage',
    expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({
        Authorization: 'Bearer access',
        'ChatGPT-Account-Id': 'account',
      }),
    }),
  );
  await expect(run()).resolves.toMatchObject({ remainingPercent: 0 });
  await expect(run()).rejects.toThrow('unavailable');
});

test('DeepSeek 保留各币种总余额的精度，余额耗尽和查询失败不同', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        is_available: false,
        balance_infos: [
          { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00' },
          { currency: 'USD', total_balance: '-0.001234' },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ balance_infos: [] }))
    .mockResolvedValueOnce(
      Response.json({
        balance_infos: [{ currency: 'CNY', total_balance: 'invalid' }],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const run = () => readUsage('deepseek', 'secret', undefined, signal, request);
  await expect(run()).resolves.toEqual({
    kind: 'deepseek',
    balances: [
      { currency: 'CNY', total: '0.00' },
      { currency: 'USD', total: '-0.001234' },
    ],
  });
  expect(request).toHaveBeenCalledWith(
    'https://api.deepseek.com/user/balance',
    expect.objectContaining({
      redirect: 'error',
      headers: { Authorization: 'Bearer secret', Accept: 'application/json' },
    }),
  );
  await expect(run()).rejects.toThrow();
  await expect(run()).rejects.toThrow();
  await expect(run()).rejects.toThrow('auth');
});
