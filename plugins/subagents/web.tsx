import { ChevronRight, GitFork, Network } from 'lucide-react';
import { createContext, useContext } from 'react';
import type { AgentInfo } from './contract';
import './subagents.css';

export const OpenAgent = createContext<((id: number) => void) | undefined>(
  undefined,
);
export const status = {
  idle: '已完成',
  working: '运行中',
  interrupted: '待恢复',
  failed: '失败',
  stopped: '已停止',
};
export function AgentLink({
  agent,
  card = false,
}: {
  agent: { id: number; name: string; outcome?: string };
  card?: boolean;
}) {
  const open = useContext(OpenAgent);
  const name = agent.id === 1 ? '主代理' : agent.name;
  return (
    <button
      type="button"
      className="agent-link"
      disabled={!open}
      onClick={() => open?.(agent.id)}
    >
      <Network size={14} aria-hidden="true" />
      {card ? '子代理 · ' : ''}
      {name}
      {agent.outcome === 'failed'
        ? ' · 失败'
        : agent.outcome === 'stopped'
          ? ' · 已停止'
          : ''}
      <ChevronRight size={13} aria-hidden="true" />
    </button>
  );
}
export function AgentBar({
  agents,
  open,
}: {
  agents: AgentInfo[];
  open: (id: number) => void;
}) {
  const active = agents
    .filter((row) => !row.archived)
    .sort(
      (a, b) =>
        Number(b.state === 'working') - Number(a.state === 'working') ||
        b.through - a.through,
    );
  if (!active.length) return null;
  return (
    <fieldset className="agent-bar" aria-label="子代理列表">
      {active.map((row) => (
        <button
          type="button"
          key={row.id}
          className="agent-pill"
          data-state={row.state}
          aria-label={`打开子代理 ${row.name} · ${status[row.state]}`}
          title={`${row.name} · ${row.modelId} · ${row.tokens} tokens`}
          onClick={() => open(row.id)}
        >
          {row.forked && <GitFork size={12} aria-hidden="true" />}
          <strong>{row.name}</strong>
          <span>{row.activeTools?.[0]?.name ?? status[row.state]}</span>
        </button>
      ))}
    </fieldset>
  );
}
