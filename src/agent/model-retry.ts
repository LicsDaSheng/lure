import { isDeepStrictEqual } from 'node:util';
import type { LiveState } from '@earendil-works/pi-durable';
import type { ModelError, ModelRetry } from '../shared/chat';

// 调度和展示共用同一份策略；硬中断后显式恢复只允许再试一次。
export function retryPolicy(resuming: boolean) {
  return resuming
    ? { enabled: true, maxRetries: 1, baseDelayMs: 100 }
    : { enabled: true, maxRetries: 3, baseDelayMs: 2000 };
}

// 只用于提示，不参与调度。网关返回的正文和地址不得进入进度或历史快照。
export function modelErrorOf(error = ''): ModelError | undefined {
  const text = error.slice(0, 1024);
  const status = Number(/^\s*(?:HTTP\s+)?(\d{3})\b/i.exec(text)?.[1]);
  if (status === 401 || status === 403) return 'auth';
  if (
    status === 402 ||
    /insufficient[_ ](?:quota|balance)|exceeded your current quota|余额不足|额度不足/i.test(
      text,
    )
  )
    return 'quota';
  if (status === 429 || /rate[_ ]limit|too many requests/i.test(text))
    return 'rate_limit';
  if (status === 408 || status === 504 || /timed? ?out|ETIMEDOUT/i.test(text))
    return 'timeout';
  if (status >= 500 && status < 600) return 'service';
  if (
    /fetch failed|network error|connection error|ECONN(?:RESET|REFUSED)|ENOTFOUND|EAI_AGAIN/i.test(
      text,
    )
  )
    return 'network';
}

export function watchRetry(resuming: boolean) {
  const { maxRetries } = retryPolicy(resuming);
  let previous: ModelRetry | null = null;
  return (generation: LiveState['generation'], received: boolean) => {
    let next: ModelRetry | null = null;
    if (generation?.retry) {
      // 等待时 attempt 是刚失败的请求序号；下次请求开始后才递增（首请求为 1）。
      next = {
        phase: 'waiting',
        attempt: generation.attempt,
        maxRetries,
        retryAt: generation.retry.at,
        reason: modelErrorOf(generation.retry.error),
      };
    } else if (generation && generation.attempt > 1 && !received) {
      next = { phase: 'retrying', attempt: generation.attempt - 1, maxRetries };
    }
    if (isDeepStrictEqual(previous, next)) return;
    previous = next;
    return next;
  };
}
