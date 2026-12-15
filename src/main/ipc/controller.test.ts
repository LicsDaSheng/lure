import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { subscribe } from '../../shared/events';
import { controller } from './controller';

it('拒绝非授权窗口及非法主题，不执行用例', async () => {
  const service = vi.fn();
  const handle = controller(service);
  const req = {
    requestId: crypto.randomUUID(),
    op: 'settings.update',
    params: { theme: 'red' },
  };
  expect(await handle(false, req)).toMatchObject({ error: 'denied' });
  expect(await handle(true, req)).toMatchObject({ error: 'invalid' });
  expect(service).not.toHaveBeenCalled();
});
it('取消订阅只移除自身，不泄露原始事件', () => {
  const bus = new EventEmitter();
  const fn = vi.fn();
  const off = subscribe(bus, fn);
  const end = subscribe(bus, fn);
  off();
  off();
  const data = { type: 'offline' };
  bus.emit('lure:event', {}, { type: 'invalid' });
  bus.emit('lure:event', {}, data);
  expect(fn).toHaveBeenCalledExactlyOnceWith(data);
  end();
  expect(bus.listenerCount('lure:event')).toBe(0);
});
