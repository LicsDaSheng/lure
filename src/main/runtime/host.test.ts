import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { Host } from './host';

class Worker extends EventEmitter {
  kill = vi.fn();
  postMessage = vi.fn();
}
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
