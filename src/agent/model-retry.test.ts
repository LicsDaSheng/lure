import { expect, test } from 'vitest';
import { chatProgress } from '../shared/chat';
import { modelErrorOf, watchRetry } from './model-retry';

test.each([
  ['401: unauthorized', 'auth'],
  ['429: insufficient_quota', 'quota'],
  ['429: too many requests', 'rate_limit'],
  ['503: not available', 'service'],
  ['fetch failed', 'network'],
  ['Request timed out', 'timeout'],
  ['gateway: unrelated content 500', undefined],
])('模型错误只返回安全分类：%s', (message, reason) => {
  expect(modelErrorOf(message)).toBe(reason);
});

test('首次请求不提示；恢复任务的调度期限、次数和状态按变化发送，不透传网关错误', () => {
  const observe = watchRetry(true);
  const retry = { from: 1000, at: 1100, error: '503: private-secret' };
  expect(observe({ attempt: 1 }, false)).toBeUndefined();
  const waiting = observe({ attempt: 1, retry }, false);
  expect(chatProgress.parse({ partial: '', retry: waiting }).retry).toEqual({
    phase: 'waiting',
    attempt: 1,
    maxRetries: 1,
    retryAt: 1100,
    reason: 'service',
  });
  expect(observe({ attempt: 1, retry }, false)).toBeUndefined();
  expect(observe({ attempt: 2 }, false)).toEqual({
    phase: 'retrying',
    attempt: 1,
    maxRetries: 1,
  });
  expect(observe({ attempt: 2 }, true)).toBeNull();
  expect(observe(undefined, false)).toBeUndefined();
  expect(
    chatProgress.safeParse({
      partial: '',
      retry: { ...waiting, error: retry.error },
    }).success,
  ).toBe(false);
});
