// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AgentInfo } from '../../../../plugins/subagents/contract';
import {
  AgentBar,
  AgentPicker,
  agentActivity,
} from '../../../../plugins/subagents/web';

afterEach(cleanup);
const agent: AgentInfo = {
  id: 2,
  name: '审查员',
  modelId: 'first',
  state: 'working',
  tools: ['read'],
  archived: false,
  forked: false,
  through: 5,
  tokens: 60,
  cost: 0,
  activeTools: [{ name: 'read', callId: 'file', status: 'running' }],
};
const archived: AgentInfo = { ...agent, id: 3, state: 'idle', archived: true };
const button = (name: string) => screen.getByRole('button', { name });

// jsdom 不实现 popoverTarget，按触发器关联的 ID 模拟原生 toggle。
function expand(name: string) {
  const id = button(name).getAttribute('popovertarget');
  const panel = document.getElementById(id ?? '');
  if (panel?.getAttribute('popover') !== 'auto') throw Error('未关联弹层');
  const toggle = (newState: string) => {
    panel.style.display = newState === 'open' ? 'block' : 'none';
    fireEvent(panel, Object.assign(new Event('toggle'), { newState }));
  };
  panel.hidePopover = () => toggle('closed');
  toggle('open');
  return within(panel);
}

test('无历史不显示；单人直接打开；全部归档仍可查看历史', () => {
  const open = vi.fn();
  const bar = (agents: AgentInfo[]) => <AgentBar agents={agents} open={open} />;
  const { container, rerender } = render(bar([]));
  expect(container.firstChild).toBeNull();
  rerender(bar([agent, archived]));
  fireEvent.click(button('打开子代理 审查员 · 运行中'));
  expect(open).toHaveBeenCalledWith(2);
  const panel = expand('全部子代理');
  expect(panel.getByText('已归档 · 1')).toBeDefined();
  fireEvent.click(panel.getByRole('button', { name: /审查员.*#3/ }));
  expect(open).toHaveBeenLastCalledWith(3);
  rerender(bar([archived]));
  expect(screen.queryByLabelText('子代理列表')).toBeNull();
  fireEvent.click(expand('已归档的子代理').getByRole('button'));
  expect(open).toHaveBeenCalledTimes(3);
});

test('汇总不计已归档，状态变化不打乱打开的列表', () => {
  const failed: AgentInfo = { ...agent, id: 4, name: '缓存', state: 'failed' };
  const paused: AgentInfo = {
    ...agent,
    id: 5,
    name: '回归',
    state: 'interrupted',
  };
  const agents = [failed, agent, archived, paused];
  const { rerender } = render(<AgentBar agents={agents} open={vi.fn()} />);
  const bar = screen.getByLabelText('子代理列表');
  expect(bar.textContent).toContain('1 个子代理在后台运行');
  expect(bar.textContent).toContain('1 个失败');
  expect(bar.textContent).toContain('1 个待恢复');
  const panel = expand('全部子代理');
  const rows = panel.getAllByRole('button');
  expect(rows[0]?.textContent).toContain('缓存');
  expect(rows[1]?.textContent).toContain('正在读取文件');
  const done = agents.map((row) => ({ ...row, state: 'idle' as const }));
  rerender(<AgentBar agents={done} open={vi.fn()} />);
  expect(bar.textContent).toContain('3 个子代理已完成');
  expect(panel.getAllByRole('button')).toEqual(rows);
  expect(document.activeElement).toBe(rows[0]);
  expect(panel.queryByText(/正在读取文件/)).toBeNull();
});

test('两个切换器聚焦当前成员，方向键跨分组，Esc 不触发返回，选择按 ID', () => {
  const open = vi.fn();
  const back = vi.fn();
  const props = { agents: [agent, archived], current: archived, open };
  render(
    <form
      onKeyDown={(event) => {
        if (event.key === 'Escape') back();
      }}
    >
      <AgentPicker {...props} />
      <AgentPicker {...props} recipient />
    </form>,
  );
  expect(button('切换收件人').textContent).toContain('发给：审查员');
  for (const name of ['切换子代理', '切换收件人']) {
    const panel = expand(name);
    const current = panel.getByRole('button', { current: true });
    expect(document.activeElement).toBe(current);
    fireEvent.keyDown(current, { key: 'ArrowDown' });
    const next = panel.getByRole('button', { name: /审查员.*#2/ });
    expect(document.activeElement).toBe(next);
    fireEvent.keyDown(next, { key: 'Escape' });
    expect(panel.queryByRole('button')).toBeNull();
    expect(back).not.toHaveBeenCalled();
    fireEvent.click(expand(name).getByRole('button', { name: /审查员.*#2/ }));
  }
  expect(open.mock.calls).toEqual([[2], [2]]);
});

test('只描述已知阶段，运行中的工具优先，不直接暴露回复、思考或未知工具名', () => {
  const pending = {
    name: 'bash',
    callId: 'command',
    status: 'pending' as const,
  };
  const live = { ...agent, partial: '尚未定稿', thought: '推理内容' };
  expect(agentActivity({ ...live, activeTools: [pending] })).toBe(
    '等待执行命令',
  );
  expect(
    agentActivity({
      ...live,
      activeTools: [pending, ...(agent.activeTools ?? [])],
    }),
  ).toBe('正在读取文件');
  expect(
    agentActivity({ ...live, activeTools: [{ ...pending, name: 'unknown' }] }),
  ).toBe('等待调用工具');
  expect(agentActivity({ ...live, activeTools: [] })).toBe('正在回复');
  expect(agentActivity({ ...live, state: 'interrupted' })).toBe('待恢复');
});
