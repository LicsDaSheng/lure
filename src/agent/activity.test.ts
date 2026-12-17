import type { LiveState } from '@earendil-works/pi-durable';
import { expect, it, vi } from 'vitest';
import { RunActivity } from './activity';

it('思考、工具参数、运行输出和轮次变化都是活动，重复快照不是，只上报序号和时间', () => {
  const publish = vi.fn();
  const activity = new RunActivity(publish);
  const observe = (content: object[], turns = 0, tools?: object[]) =>
    activity.observe({
      run: { taskId: 1, turns },
      generation: { attempt: 1, message: { content } },
      tools,
    } as LiveState);
  observe([]);
  observe([{ type: 'thinking', thinking: '私有思考' }]);
  observe([{ type: 'thinking', thinking: '私有思考' }]);
  observe([{ type: 'toolCall', arguments: { path: 'a' } }]);
  observe([{ type: 'toolCall', arguments: { path: 'ab' } }]);
  observe([], 1, [{ status: 'running' }]);
  observe([], 1, [{ status: 'running', output: '部分输出' }]);
  observe([], 1, [{ status: 'done' }]);
  observe([], 2);
  expect(publish.mock.calls).toEqual(
    Array.from({ length: 8 }, (_, i) => [i + 1, 0]),
  );
});

it('并行命令上报最长剩余时间，输出不重启命令超时，未指定超时不豁免', () => {
  vi.useFakeTimers();
  try {
    const publish = vi.fn();
    const activity = new RunActivity(publish);
    const end = activity.shell(1200);
    vi.advanceTimersByTime(100_000);
    const short = activity.shell(700);
    activity.observe({});
    end();
    short();
    activity.shell(undefined);
    expect(publish.mock.calls.map(([, ms]) => ms)).toEqual([
      1_200_000, 1_100_000, 1_100_000, 700_000, 0, 0,
    ]);
  } finally {
    vi.useRealTimers();
  }
});
