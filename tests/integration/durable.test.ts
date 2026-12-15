import { expect, it } from 'vitest';
import { probe } from '../../src/agent/runtime';
import { history } from '../../src/agent/sessions';
import { temp } from '../fixtures/temp';

it('真实 Durable 离线执行一次，关闭并只读重开', async () => {
  const dir = temp();
  const result = await probe(dir);
  expect(result).toEqual({ calls: 1, text: '离线验证成功' });
  expect(await history(dir)).toContain('离线验证成功');
});
it('缺失历史不创建空库', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = temp();
  await expect(history(dir)).rejects.toThrow();
  expect(readdirSync(dir)).toEqual([]);
});
