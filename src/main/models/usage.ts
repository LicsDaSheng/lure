import { z } from 'zod';
import { type ModelUsage, modelUsage } from '../../shared/models';
import { deepSeekUrl, ModelFailure, requestJson } from './discovery';

const weeklyWindow = z
  .object({
    limit_window_seconds: z.literal(7 * 24 * 60 * 60),
    used_percent: z.number().min(0).max(100),
    reset_at: z.int().positive().nullish(),
    reset_after_seconds: z.int().nonnegative().optional(),
  })
  .optional()
  .catch(undefined);
const codexUsage = z.object({
  rate_limit: z.object({
    primary_window: weeklyWindow,
    secondary_window: weeklyWindow,
  }),
});
const deepSeekBalance = z.object({
  balance_infos: z.array(
    z.object({ currency: z.string(), total_balance: z.string() }),
  ),
});

export async function readUsage(
  kind: ModelUsage['kind'],
  key: string,
  accountId: string | undefined,
  signal: AbortSignal,
  request = fetch,
): Promise<ModelUsage> {
  if (kind === 'deepseek') {
    const body = await requestJson(`${deepSeekUrl}/user/balance`, key, signal, {
      request,
    });
    const { balance_infos } = deepSeekBalance.parse(body);
    return modelUsage.parse({
      kind,
      balances: balance_infos.map(({ currency, total_balance }) => ({
        currency,
        total: total_balance,
      })),
    });
  }
  const body = await requestJson(
    'https://chatgpt.com/backend-api/wham/usage',
    key,
    signal,
    { accountId, request },
  );
  // 只有周限额的订阅可能把周窗口放在 primary，不能把五小时窗口当成周额度。
  const { rate_limit } = codexUsage.parse(body);
  const week = rate_limit.secondary_window ?? rate_limit.primary_window;
  if (!week) throw new ModelFailure('unavailable');
  const reset =
    week.reset_at ??
    (week.reset_after_seconds !== undefined
      ? Math.floor(Date.now() / 1000) + week.reset_after_seconds
      : undefined);
  if (!reset) throw new ModelFailure('unavailable');
  return modelUsage.parse({
    kind,
    remainingPercent: 100 - week.used_percent,
    resetsAt: reset * 1000,
  });
}
