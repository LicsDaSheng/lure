import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { Host } from './host';

class Worker extends EventEmitter {
  kill = vi.fn();
  postMessage = vi.fn();
}
afterEach(() => vi.useRealTimers());

async function runningHost() {
  vi.useFakeTimers();
  const worker = new Worker();
  const host = new Host(() => worker, vi.fn());
  worker.postMessage.mockImplementation((cmd) => {
    if (cmd.type === 'ping')
      worker.emit('message', { type: 'pong', requestId: cmd.requestId });
  });
  const ready = host.health();
  worker.emit('message', { type: 'ready' });
  await ready;
  worker.postMessage.mockClear();
  const run = (signal?: AbortSignal, resume = false) => {
    const requestId = crypto.randomUUID();
    const base = { requestId, dir: requestId };
    const progress = vi.fn();
    const done = host.chat(
      resume
        ? {
            ...base,
            type: 'chat-recover',
            action: 'resume',
            recoveryId: 'task:1',
          }
        : {
            ...base,
            type: 'chat-send',
            existing: false,
            project: { projectRoot: '/' },
            input: {
              modelId: 'fixture',
              provider: {
                kind: 'deepseek',
                id: crypto.randomUUID(),
                key: 'test',
                baseUrl: null,
              },
              text: 'test',
              thinking: 'off',
            },
          },
      signal,
      progress,
    );
    const emit = (frame: object) =>
      worker.emit('message', { ...frame, requestId });
    const finish = (state = 'idle') =>
      emit({
        type: 'chat-result',
        value: { state, messages: [], truncated: false },
      });
    return { requestId, done, emit, finish, progress };
  };
  const stops = () =>
    worker.postMessage.mock.calls
      .map(([cmd]) => cmd)
      .filter((cmd) => cmd.type === 'chat-stop');
  return { host, worker, run, stops };
}

it('每个任务独立计时，进展可跨越多次十分钟；重复活动、队列及心跳不续期', async () => {
  const { worker, run, stops } = await runningHost();
  const a = run(),
    b = run(undefined, true);
  const activity = { type: 'chat-activity', sequence: 1, toolWaitMs: 0 };
  const progress = { type: 'chat-progress', partial: '正在生成' };
  b.emit(activity);
  b.emit(progress);
  vi.advanceTimersByTime(15_000);
  expect(
    worker.postMessage.mock.calls.filter(([c]) => c.type === 'ping'),
  ).toHaveLength(1);
  vi.advanceTimersByTime(525_000);
  b.emit(activity);
  b.emit({ ...progress, queued: [{ id: '1', mode: 'steer', text: '排队' }] });
  a.emit(progress);
  vi.advanceTimersByTime(60_000);
  expect(stops()).toEqual([
    { type: 'chat-stop', requestId: b.requestId, reason: 'idle_timeout' },
  ]);
  b.finish('aborted');
  await expect(b.done).resolves.toMatchObject({
    state: 'aborted',
    stopReason: 'idle_timeout',
  });
  vi.advanceTimersByTime(480_000);
  a.emit(activity);
  vi.advanceTimersByTime(540_000);
  expect(stops()).toHaveLength(1);
  a.finish();
  await expect(a.done).resolves.toMatchObject({ state: 'idle' });
  expect(worker.kill).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('按原样转发重试增量，只有状态变化续期，停止后忽略迟到的重试', async () => {
  const { run, stops } = await runningHost();
  const task = run();
  const frame = { type: 'chat-progress', partial: '' };
  const retry = {
    phase: 'waiting',
    attempt: 1,
    maxRetries: 3,
    retryAt: Date.now() + 2000,
    reason: 'service',
  };
  task.emit({ ...frame, retry });
  task.emit({ ...frame, retry: null });
  vi.advanceTimersByTime(540_000);
  const next = { ...retry, attempt: 2, retryAt: Date.now() + 2000 };
  task.emit({ ...frame, retry: next });
  vi.advanceTimersByTime(60_000);
  expect(stops()).toEqual([]);
  task.emit(frame);
  task.emit({ ...frame, retry: { ...next } });
  vi.advanceTimersByTime(540_000);
  expect(stops()).toHaveLength(1);
  task.emit({ ...frame, retry: null });
  expect(task.progress.mock.calls).toStrictEqual([
    [{ partial: '', retry }],
    [{ partial: '', retry: null }],
    [{ partial: '', retry: next }],
    [{ partial: '' }],
    [{ partial: '', retry: next }],
  ]);
  task.finish('aborted');
  await expect(task.done).resolves.toMatchObject({
    stopReason: 'idle_timeout',
  });
});

it('显式长命令可静默执行，提前结束后按普通无进度期限处理', async () => {
  const { run, stops } = await runningHost();
  const a = run(undefined, true);
  a.emit({ type: 'chat-activity', sequence: 1, toolWaitMs: 3_600_000 });
  vi.advanceTimersByTime(900_000);
  expect(stops()).toEqual([]);
  a.emit({ type: 'chat-activity', sequence: 2, toolWaitMs: 0 });
  vi.advanceTimersByTime(600_000);
  expect(stops()).toHaveLength(1);
  a.finish('aborted');
  await expect(a.done).resolves.toMatchObject({ stopReason: 'idle_timeout' });
});

it('心跳无匹配回应 30 秒回收进程，活动帧不能掩盖失联', async () => {
  const { worker, run } = await runningHost();
  worker.postMessage.mockImplementation(() => {});
  const a = run(),
    b = run();
  vi.advanceTimersByTime(15_000);
  expect(worker.postMessage).toHaveBeenLastCalledWith({
    type: 'ping',
    requestId: expect.any(String),
  });
  worker.emit('message', { type: 'pong', requestId: crypto.randomUUID() });
  a.emit({ type: 'chat-progress', partial: '文本' });
  vi.advanceTimersByTime(14_999);
  expect(worker.kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await expect(a.done).rejects.toMatchObject({ reason: 'heartbeat_timeout' });
  await expect(b.done).rejects.toMatchObject({ reason: 'heartbeat_timeout' });
  expect(worker.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('手动停止等待确认，停止宽限期超时不误杀正常会话，异常退出单独报告', async () => {
  const { host, worker, run, stops } = await runningHost();
  const cancel = new AbortController();
  const a = run(cancel.signal),
    b = run(),
    c = run(cancel.signal);
  cancel.abort();
  a.finish('aborted');
  await expect(a.done).resolves.toMatchObject({ stopReason: 'manual' });
  expect(stops()).toEqual(
    [a, c].map(({ requestId }) => ({
      type: 'chat-stop',
      requestId,
      reason: 'manual',
    })),
  );
  c.emit({ type: 'chat-activity', sequence: 1, toolWaitMs: 600_000 });
  vi.advanceTimersByTime(15_000);
  await expect(c.done).rejects.toMatchObject({ reason: 'stop_timeout' });
  expect(worker.kill).not.toHaveBeenCalled();
  expect(host.isDraining(c.requestId)).toBe(true);
  await expect(
    host.chat({
      type: 'chat-history',
      dir: c.requestId,
      requestId: crypto.randomUUID(),
    }),
  ).rejects.toMatchObject({ reason: 'stop_timeout' });
  c.finish('aborted');
  expect(host.isDraining(c.requestId)).toBe(false);
  worker.emit('exit', 1);
  await expect(b.done).rejects.toMatchObject({ reason: 'worker_crashed' });
  expect(vi.getTimerCount()).toBe(0);
});

it('主进程长时间挂起后不误判心跳丢失，也不把暂停时间计入任务空闲', async () => {
  const { worker, run, stops } = await runningHost();
  const a = run();
  vi.advanceTimersByTime(590_000);
  const now = performance.now.bind(performance);
  const clock = vi
    .spyOn(performance, 'now')
    .mockImplementation(() => now() + 3_600_000);
  try {
    vi.advanceTimersByTime(1000);
    expect(worker.kill).not.toHaveBeenCalled();
    expect(stops()).toHaveLength(0);
    vi.advanceTimersByTime(10_000);
    expect(stops()).toHaveLength(1);
    a.finish('aborted');
    await expect(a.done).resolves.toMatchObject({ stopReason: 'idle_timeout' });
  } finally {
    clock.mockRestore();
  }
});

it('握手超时回收进程', async () => {
  const worker = new Worker();
  const host = new Host(() => worker, vi.fn(), 10);
  await expect(host.health()).rejects.toThrow();
  expect(worker.kill).toHaveBeenCalledOnce();
});
it('异常退出拒绝在途请求并通知，不自动重发', async () => {
  const worker = new Worker();
  const notify = vi.fn();
  const start = vi.fn(() => worker);
  const host = new Host(start, notify);
  const pending = host.health();
  worker.emit('message', { type: 'ready' });
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
  worker.emit('exit', 1);
  await expect(pending).rejects.toThrow();
  expect(start).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledWith({ type: 'offline' });
});
it('并发健康检查共享进程，忽略非匹配响应，退出清理', async () => {
  const worker = new Worker();
  const launch = vi.fn(() => worker);
  const notify = vi.fn();
  const host = new Host(launch, notify);
  worker.postMessage.mockImplementation((cmd) => {
    if (cmd.type === 'close') worker.emit('exit', 0);
    else worker.emit('message', { type: 'pong', requestId: cmd.requestId });
  });
  const a = host.health();
  const b = host.health();
  worker.emit('message', {});
  worker.emit('message', { type: 'ready' });
  await Promise.all([a, b, host.health()]);
  expect(launch).toHaveBeenCalledOnce();
  await host.close();
  expect(worker.kill).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  await expect(host.health()).rejects.toThrow();
});
it('关闭超时强制回收', async () => {
  vi.useFakeTimers();
  try {
    const worker = new Worker();
    const host = new Host(() => worker, vi.fn());
    const failed = expect(host.health()).rejects.toThrow();
    const closed = host.close();
    await vi.advanceTimersByTimeAsync(3001);
    await Promise.all([closed, failed]);
    expect(worker.kill).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it('发送失败时结束等待并隔离旧进程的事件', async () => {
  const worker = new Worker();
  worker.postMessage.mockImplementation(() => {
    throw Error();
  });
  const notify = vi.fn();
  const host = new Host(() => worker, notify);
  const pending = host.health();
  worker.emit('message', { type: 'ready' });
  await expect(pending).rejects.toThrow();
  worker.emit('message', { type: 'ready' });
  worker.emit('exit');
  expect(notify).toHaveBeenCalledOnce();
  await host.close();
});
it('Codex 回调、进度和密文前的凭据仅走对应 Agent 私有请求', async () => {
  const worker = new Worker();
  const host = new Host(() => worker, vi.fn());
  const signal = new AbortController();
  const progress = vi.fn();
  const requestId = crypto.randomUUID();
  worker.postMessage.mockImplementation((cmd) => {
    if (cmd.type === 'ping')
      worker.emit('message', { type: 'pong', requestId: cmd.requestId });
  });
  const login = host.codex(
    { type: 'codex-login', requestId },
    signal.signal,
    progress,
  );
  worker.emit('message', { type: 'ready' });
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'codex-login',
      requestId,
    }),
  );
  worker.emit('message', {
    type: 'codex-prompt',
    requestId: crypto.randomUUID(),
  });
  expect(progress).not.toHaveBeenCalled();
  worker.emit('message', { type: 'codex-prompt', requestId });
  expect(progress).toHaveBeenCalledOnce();
  host.submitCodex(
    requestId,
    'http://localhost:1455/auth/callback?code=example',
  );
  expect(worker.postMessage).toHaveBeenLastCalledWith({
    type: 'codex-manual',
    requestId,
    value: 'http://localhost:1455/auth/callback?code=example',
  });
  const rejected = expect(login).rejects.toThrow();
  signal.abort();
  await rejected;
  expect(worker.postMessage).toHaveBeenLastCalledWith({
    type: 'codex-cancel',
    requestId,
  });
  worker.emit('message', {
    type: 'codex-result',
    requestId,
    value: {
      type: 'oauth',
      access: 'example-access',
      refresh: 'example-refresh',
      expires: 10000,
    },
  });
  expect(() => host.submitCodex(requestId, 'late')).toThrow();
});

it('停止超过宽限期仍无响应时回收失联 Agent，拒绝所有在途任务，重连只通知一次', async () => {
  vi.useFakeTimers();
  try {
    const first = new Worker(),
      next = new Worker();
    const notify = vi.fn();
    const host = new Host(
      vi.fn().mockReturnValueOnce(first).mockReturnValue(next),
      notify,
      1000,
    );
    for (const worker of [first, next])
      worker.postMessage.mockImplementation((cmd) => {
        if (cmd.type === 'ping')
          worker.emit('message', { type: 'pong', requestId: cmd.requestId });
      });
    const ready = host.health();
    first.emit('message', { type: 'ready' });
    await ready;
    const cancel = new AbortController();
    const a = crypto.randomUUID();
    const result = Promise.allSettled([
      host.chat(
        { type: 'chat-history', dir: 'a', requestId: a },
        cancel.signal,
      ),
      host.chat({
        type: 'chat-history',
        dir: 'b',
        requestId: crypto.randomUUID(),
      }),
    ]);
    cancel.abort();
    expect(first.postMessage).toHaveBeenLastCalledWith({
      type: 'chat-stop',
      requestId: a,
    });
    await vi.advanceTimersByTimeAsync(1001);
    expect(first.kill).toHaveBeenCalledOnce();
    expect((await result).map((r) => r.status)).toEqual([
      'rejected',
      'rejected',
    ]);
    const connected = host.health();
    next.emit('message', { type: 'ready' });
    await connected;
    await host.health();
    expect(notify.mock.calls).toEqual([
      [{ type: 'offline' }],
      [{ type: 'online' }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it('环境请求独立取消；共享进程继续服务其他请求，断连拒绝未完成的请求', async () => {
  const { host, worker } = await runningHost();
  const cancel = new AbortController();
  const job = {
    action: 'verify' as const,
    target: { projectId: 'a', workspaceId: 'b', cwd: '/a' },
  };
  const first = host.environment(job, cancel.signal);
  const second = host.environment(job);
  cancel.abort();
  await expect(first).rejects.toThrow();
  expect(worker.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'environment-cancel' }),
  );
  worker.emit('message', {
    type: 'environment-result',
    requestId: worker.postMessage.mock.calls[1]?.[0].requestId,
    value: {},
  });
  await expect(second).resolves.toEqual({});
  const third = host.environment(job);
  worker.emit('exit');
  await expect(third).rejects.toThrow();
  expect(worker.kill).not.toHaveBeenCalled();
});
