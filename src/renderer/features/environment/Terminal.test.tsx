// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/ipc';
import Terminal from './Terminal';

const term = vi.hoisted(() => ({
  write: vi.fn((_b: Uint8Array, done: () => void) => done()),
  focus: vi.fn(),
  dispose: vi.fn(),
  input: vi.fn(),
  resize: vi.fn(),
  options: { disableStdin: false },
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 85;
    rows = 26;
    options = term.options;
    constructor(options: { disableStdin: boolean }) {
      this.options.disableStdin = options.disableStdin;
    }
    loadAddon() {}
    open() {}
    focus = term.focus;
    dispose = term.dispose;
    write = term.write;
    onData = term.input;
    onResize = term.resize;
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
const scope = {
  projectId: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
};
const handle = crypto.randomUUID();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  ),
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it('连接完成前不接受输入，连接后写入和调整尺寸只发送到该工作区，关闭面板仅分离', async () => {
  const ready = deferred<{ handle: string }>();
  const read = deferred<{ ended: boolean }>();
  let first = true;
  const run = vi.fn<Bridge['environment']>(async (r) => {
    if (r.action === 'terminal') return ready.promise;
    if (r.action === 'read') {
      if (!first) return read.promise;
      first = false;
      return { data: btoa('ok') };
    }
    return {};
  });
  vi.stubGlobal('lure', { environment: run });
  const ui = render(<Terminal scope={scope} />);
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith({
      ...scope,
      action: 'terminal',
      cols: 85,
      rows: 26,
    }),
  );
  expect(term.options.disableStdin).toBe(true);
  expect(term.focus).not.toHaveBeenCalled();
  await act(async () => ready.resolve({ handle }));
  await screen.findByText('关闭面板后终端继续运行');
  expect(term.options.disableStdin).toBe(false);
  expect(term.focus).toHaveBeenCalledOnce();
  expect(term.write.mock.calls[0]?.[0]).toEqual(Uint8Array.of(111, 107));
  term.input.mock.calls[0]?.[0]('测试');
  term.resize.mock.calls[0]?.[0]({ cols: 120, rows: 30 });
  expect(run).toHaveBeenCalledWith({
    ...scope,
    action: 'input',
    handle,
    data: '测试',
  });
  expect(run).toHaveBeenCalledWith({
    ...scope,
    action: 'resize',
    handle,
    cols: 120,
    rows: 30,
  });
  ui.unmount();
  read.resolve({ ended: true });
  expect(run).toHaveBeenLastCalledWith({ ...scope, action: 'detach', handle });
  expect(term.dispose).toHaveBeenCalledOnce();
});
it('已关闭的面板不会夺取焦点，迟到的已建立连接仍主动分离', async () => {
  const ready = deferred<{ handle: string }>();
  const run = vi.fn<Bridge['environment']>(async (r) =>
    r.action === 'terminal' ? ready.promise : {},
  );
  vi.stubGlobal('lure', { environment: run });
  const ui = render(<Terminal scope={scope} />);
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  ui.unmount();
  ready.resolve({ handle });
  await waitFor(() =>
    expect(run).toHaveBeenLastCalledWith({
      ...scope,
      action: 'detach',
      handle,
    }),
  );
  expect(term.focus).not.toHaveBeenCalled();
});
it('断线后不继续发送输入，只有用户点结束才终止终端', async () => {
  const run = vi.fn<Bridge['environment']>(async (r) =>
    r.action === 'terminal'
      ? { handle }
      : r.action === 'read'
        ? { ended: true }
        : {},
  );
  vi.stubGlobal('lure', { environment: run });
  render(<Terminal scope={scope} />);
  await screen.findByText(/终端已退出/);
  expect(term.options.disableStdin).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '结束终端' }));
  await screen.findByText('已结束');
  expect(run).toHaveBeenLastCalledWith({
    ...scope,
    action: 'terminate',
    handle,
  });
});
