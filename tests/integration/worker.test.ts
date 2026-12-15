import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { temp } from '../fixtures/temp';

it('只有离线写入并重开成功后才握手，拒绝非法指令', async () => {
  const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  const argv = process.argv;
  process.argv = [...argv.slice(0, 2), temp()];
  Object.defineProperty(process, 'parentPort', {
    value: port,
    configurable: true,
  });
  try {
    await import('../../src/agent/index');
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith({ type: 'ready' }),
    );
    port.emit('message', { data: { type: 'invalid' } });
    expect(port.postMessage).toHaveBeenCalledOnce();
    const requestId = crypto.randomUUID();
    port.emit('message', { data: { type: 'ping', requestId } });
    expect(port.postMessage).toHaveBeenLastCalledWith({
      type: 'pong',
      requestId,
    });
  } finally {
    process.argv = argv;
    Reflect.deleteProperty(process, 'parentPort');
  }
});
