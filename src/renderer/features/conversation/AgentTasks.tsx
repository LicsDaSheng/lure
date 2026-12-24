import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Clock3,
  CodeXml,
  Database,
  FlaskConical,
  LoaderCircle,
  Network,
  Square,
} from 'lucide-react';
import { createContext, useContext, useEffect, useState } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import type {
  AgentInfo,
  AgentSender,
} from '../../../../plugins/subagents/contract';
import {
  agentActivity,
  OpenAgent,
  status,
} from '../../../../plugins/subagents/web';
import { useExpansion } from '../../../../plugins/tools/expansion';
import type { ToolRecord } from '../../../shared/chat';
import type { Row } from './conversation-model';
import './agent-tasks.css';

export const TaskControls = createContext<{
  agents: ReadonlyMap<number, AgentInfo>;
  stop?: (id: number) => void;
}>({ agents: new Map() });

type Task = {
  row: Row;
  agent: NonNullable<ToolRecord['agent']>;
  delegation: NonNullable<ToolRecord['delegation']>;
  closed?: 'stopped' | 'unreported';
  report?: { text: string; sender: AgentSender };
};
export type TaskGroup = { tasks: Task[]; hidden: Set<Row>; parallel: boolean };

// 回报属于一次投递；运行状态和停止操作只作用于该成员当前的任务。
export function collectTasks(turns: Row[][]) {
  const groups = new Map<Row[], TaskGroup>();
  const deliveries = new Map<number, Task>();
  const running = new Map<number, Task>();
  function group(turn: Row[]) {
    let value = groups.get(turn);
    if (!value) {
      value = { tasks: [], hidden: new Set(), parallel: false };
      groups.set(turn, value);
    }
    return value;
  }
  for (const turn of turns) {
    for (const row of turn) {
      const item = row.content.read();
      if (item.role === 'assistant' && item.sender?.outcome) {
        const { sender } = item;
        if (!sender.deliveryId) continue;
        const task = deliveries.get(sender.deliveryId);
        if (
          !task ||
          task.agent.id !== sender.id ||
          task.report ||
          task.closed === 'stopped'
        )
          continue;
        task.report = { text: item.text, sender };
        if (running.get(sender.id) === task) running.delete(sender.id);
        group(turn).hidden.add(row);
        continue;
      }
      if (item.role !== 'tool' || item.status !== 'success' || !item.agent)
        continue;
      const { agent, delegation } = item;
      const current = running.get(agent.id);
      if (item.agentAction === 'stop' && current) {
        current.closed = 'stopped';
        running.delete(agent.id);
        continue;
      }
      if (!delegation || !agent.deliveryId) continue;
      const batch = group(turn);
      // 同轮向运行中的成员补充要求仍是同一个任务，不重复计数和展示停止按钮。
      if (current && batch.tasks.includes(current)) {
        deliveries.set(agent.deliveryId, current);
        continue;
      }
      if (current) current.closed = 'unreported';
      if (batch.tasks.length) batch.hidden.add(row);
      batch.parallel ||= batch.tasks.some(
        (task) => running.get(task.agent.id) === task,
      );
      const task = { row, agent, delegation };
      batch.tasks.push(task);
      deliveries.set(agent.deliveryId, task);
      running.set(agent.id, task);
    }
  }
  return groups;
}

const icons = {
  working: LoaderCircle,
  idle: CheckCircle2,
  stopped: CircleStop,
  failed: CircleAlert,
  interrupted: Clock3,
  pending: Clock3,
  unreported: Clock3,
};
function taskState(task: Task, current?: AgentInfo): keyof typeof icons {
  const outcome = task.report?.sender.outcome;
  if (outcome === 'answered') return 'idle';
  if (outcome) return outcome;
  if (task.closed) return task.closed;
  // 复用成员时，上一轮的空闲状态不是本轮的完成回执。
  if (!current || current.state === 'idle') return 'pending';
  return current.state;
}
const taskLabels = {
  ...status,
  idle: '已回报',
  pending: '已分派',
  unreported: '未回报',
};

function Elapsed({ start, end }: { start: number; end?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [end]);
  const seconds = Math.max(0, Math.floor(((end ?? now) - start) / 1000));
  return (
    <span className="task-elapsed">
      {seconds === 0
        ? '不足 1 秒'
        : seconds < 60
          ? `${seconds} 秒`
          : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}
    </span>
  );
}

export function reportPreview(text: string) {
  return text
    .trimStart()
    .slice(0, 240)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/^(?:#+|>|\*|-)\s+/, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ');
}
function TaskRow({
  task,
  current,
  pin,
}: {
  task: Task;
  current?: AgentInfo;
  pin: () => void;
}) {
  const open = useContext(OpenAgent);
  const { stop } = useContext(TaskControls);
  const { agent, delegation, report } = task;
  const [expanded, toggle] = useExpansion(`report:${task.row.id}`, false);
  const state = taskState(task, current);
  const Icon = icons[state];
  const TaskIcon = /测试|test/i.test(agent.name)
    ? FlaskConical
    : /缓存|数据库|cache|database/i.test(agent.name)
      ? Database
      : CodeXml;
  const working = state === 'working';
  const end = report?.sender.reportedAt;
  const label = taskLabels[state];
  const activity = working && current ? agentActivity(current) : '';
  const preview =
    report && state !== 'stopped'
      ? reportPreview(report.text) || delegation.task
      : [activity && activity !== label && activity, delegation.task]
          .filter(Boolean)
          .join(' · ');
  return (
    <li className="agent-task" data-state={state}>
      <div className="task-line">
        <button
          type="button"
          className="task-open"
          aria-label={agent.name}
          aria-description={`${label} · ${preview}`}
          title={`${agent.name} · ${delegation.task}`}
          disabled={!open || !current}
          onClick={() => open?.(agent.id)}
        >
          <span className="task-icon">
            <TaskIcon size={18} aria-hidden="true" />
          </span>
          <span className="task-body">
            <span className="task-title">
              <strong>{agent.name}</strong>
              {delegation.startedAt && (working || end) && (
                <Elapsed start={delegation.startedAt} end={end} />
              )}
            </span>
            <span className="task-preview">
              {expanded ? delegation.task : preview}
            </span>
          </span>
          <span className="task-label">
            <Icon
              size={15}
              aria-hidden="true"
              className={working ? 'work-spin' : undefined}
            />
            {label}
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        {working && (
          <button
            type="button"
            className="task-control"
            aria-label={`仅停止 ${agent.name}`}
            title={`仅停止 ${agent.name}`}
            disabled={!stop}
            onClick={() => stop?.(agent.id)}
          >
            <Square size={11} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        {report && state !== 'stopped' && (
          <button
            type="button"
            className="task-control"
            aria-label={`${expanded ? '收起' : '展开'} ${agent.name} 的报告`}
            title={expanded ? '收起报告' : '查看完整报告'}
            aria-expanded={expanded}
            onClick={() => {
              if (!expanded) pin();
              toggle(!expanded);
            }}
          >
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && report && (
        <Markdown className="task-report" text={report.text} />
      )}
    </li>
  );
}

export function AgentTasks({ group, id }: { group: TaskGroup; id: string }) {
  const { agents } = useContext(TaskControls);
  const rows = group.tasks.map((task) => ({
    task,
    current: agents.get(task.agent.id),
  }));
  const states = rows.map(({ task, current }) => taskState(task, current));
  const total = rows.length;
  const done = states.filter((state) => state === 'idle').length;
  const failed = states.filter((state) => state === 'failed').length;
  const interrupted = states.filter((state) => state === 'interrupted').length;
  const [expanded, setOpen] = useExpansion(
    `tasks:${id}`,
    total === 1 ||
      !rows.every(({ task }) => task.report?.sender.outcome === 'answered'),
  );
  return (
    <article className="agent-tasks" data-message-id={id}>
      <button
        type="button"
        className="task-heading"
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
      >
        <Network size={18} aria-hidden="true" />
        <strong>{group.parallel ? '并行任务' : '子代理任务'}</strong>
        {failed > 0 && <span className="task-failed">{failed} 失败</span>}
        {interrupted > 0 && (
          <span className="task-paused">{interrupted} 待恢复</span>
        )}
        <span className="task-track" aria-hidden="true">
          {rows.map(({ task }, i) => (
            <i key={task.row.id} data-state={states[i]} />
          ))}
        </span>
        <span>
          {done} / {total} 已完成
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {expanded && (
        <ul>
          {rows.map(({ task, current }) => (
            <TaskRow
              key={task.row.id}
              task={task}
              current={current}
              pin={() => setOpen(true)}
            />
          ))}
        </ul>
      )}
    </article>
  );
}
