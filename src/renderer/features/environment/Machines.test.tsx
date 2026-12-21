// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/ipc';
import { Machines } from './Machines';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('先核对指纹，再用一次性令牌信任；后续添加目录只传机器 ID', async () => {
  const token = crypto.randomUUID(),
    id = crypto.randomUUID();
  const accept = vi.fn();
  const machine = {
    id,
    name: 'GPU',
    host: 'gpu',
    home: '/home/scott',
    revision: 1,
    platform: 'posix' as const,
  };
  const run = vi.fn<Bridge['environment']>(async (request) => {
    switch (request.action) {
      case 'list':
        return { machines: [] };
      case 'scan':
        return { fingerprints: ['SHA256:test'], token };
      case 'trust':
        return { machine };
      case 'open':
        return { project: { id, path: '/repo', name: 'repo' } };
      default:
        throw Error('不应调用');
    }
  });
  vi.stubGlobal('lure', { environment: run });
  render(<Machines close={vi.fn()} select={accept} />);
  fireEvent.change(await screen.findByLabelText('主机或 SSH 别名'), {
    target: { value: 'gpu' },
  });
  fireEvent.click(screen.getByRole('button', { name: '检查主机指纹' }));
  await screen.findByText('SHA256:test');
  expect(run).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '信任并连接' }));
  await screen.findByLabelText('远程目录');
  expect(run).toHaveBeenLastCalledWith({ action: 'trust', token });
  fireEvent.change(screen.getByLabelText('远程目录'), {
    target: { value: '/repo' },
  });
  fireEvent.click(screen.getByRole('button', { name: '添加远程项目' }));
  await vi.waitFor(() =>
    expect(accept).toHaveBeenCalledWith({ id, name: 'repo', path: '/repo' }),
  );
  expect(run).toHaveBeenLastCalledWith({
    action: 'open',
    machineId: id,
    folder: '/repo',
  });
});

it('验证已有机器后切换到新增，编辑目标必须重新取得指纹；断线时不自动接受', async () => {
  const machine = {
    id: crypto.randomUUID(),
    name: '构建机',
    host: 'build',
    user: 'dev',
    port: 2200,
    platform: 'posix' as const,
    home: '/home/dev',
    revision: 1,
  };
  const run = vi.fn<Bridge['environment']>(async (r) => {
    if (r.action === 'list') return { machines: [machine] };
    if (r.action === 'scan')
      return { token: crypto.randomUUID(), fingerprints: ['SHA256:示例'] };
    if (r.action === 'test' || r.action === 'remove') return {};
    throw Error('连接失败');
  });
  const select = vi.fn();
  vi.stubGlobal('lure', { environment: run });
  render(<Machines close={vi.fn()} select={select} />);
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  await screen.findByText(/dev@build:2200/);
  click('测试连接');
  await screen.findByText('连接正常');
  expect(run).toHaveBeenLastCalledWith({
    action: 'test',
    machineId: machine.id,
  });
  click('添加机器');
  for (const [label, value] of [
    ['主机或 SSH 别名', 'next'],
    ['显示名称', '测试'],
    ['用户名', 'alice'],
    ['端口', '2222'],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click('检查主机指纹');
  await screen.findByText('SHA256:示例');
  expect(run).toHaveBeenLastCalledWith({
    action: 'scan',
    host: 'next',
    name: '测试',
    user: 'alice',
    port: 2222,
  });
  click('返回修改');
  expect(screen.queryByText('SHA256:示例')).toBeNull();
  click('检查主机指纹');
  await screen.findByText('SHA256:示例');
  click('信任并连接');
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: '信任并连接' })).toBeNull();
  expect(select).not.toHaveBeenCalled();
  click('构建机');
  click('移除机器');
  await screen.findByLabelText('主机或 SSH 别名');
  expect(run).toHaveBeenLastCalledWith({
    action: 'remove',
    machineId: machine.id,
  });
});
